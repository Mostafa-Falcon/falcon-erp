-- =============================================================
-- 202612110000_28_purchase_update_rpc.sql
-- RPC ذرية لتعديل فاتورة المشتريات وكل آثارها المالية/المخزنية.
-- لم تُطبّق على السحابة — للمراجعة ثم التنفيذ في SQL Editor.
-- =============================================================

-- 1) إصدار المستند
alter table public.purchase_invoices
  add column if not exists revision integer not null default 1;

-- 2) سجل العمليات (Idempotency على مستوى العملية التجارية)
create table if not exists public.operation_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  operation_id uuid not null,
  op_type text not null,
  entity_table text not null,
  entity_id uuid not null,
  actor_user_id uuid,
  result_json jsonb not null,
  created_at timestamptz not null default now(),
  unique (org_id, operation_id)
);
create index if not exists operation_log_entity_idx
  on public.operation_log (org_id, entity_table, entity_id);

-- 3) الدالة الذرية
create or replace function public.falcon_update_purchase_invoice(
  p_invoice_id uuid,
  p_org_id uuid,
  p_expected_revision integer,
  p_operation_id uuid,
  p_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := public.current_org_id();
  v_old public.purchase_invoices%rowtype;
  v_cached jsonb;
  v_items jsonb;
  v_item jsonb;
  v_new_subtotal numeric := 0;
  v_new_tax numeric := 0;
  v_new_discount numeric := 0;
  v_new_total numeric;
  v_new_paid numeric;
  v_new_remaining numeric;
  v_line_total numeric;
  v_tax_amt numeric;
  v_batches numeric;
  v_pid uuid;
  v_qty numeric;
  v_cost numeric;
  v_stock record;
  v_old_line record;
  v_old_voucher record;
  v_old_journal record;
  v_result jsonb;
  v_stop numeric;
begin
  -- A. الهوية والمؤسسة
  if v_org is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ORG');
  end if;
  if p_org_id is distinct from v_org then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  end if;

  -- B. Idempotency أولًا
  select result_json into v_cached
    from public.operation_log
   where org_id = v_org and operation_id = p_operation_id;
  if found then
    return v_cached || jsonb_build_object('idempotent_replay', true);
  end if;

  -- C. قفل الفاتورة والتحقق
  select * into v_old
    from public.purchase_invoices
   where id = p_invoice_id and org_id = v_org
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;
  if v_old.is_deleted or v_old.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'INVOICE_CANCELLED');
  end if;
  if exists (
    select 1 from public.purchase_returns
     where original_invoice_id = p_invoice_id and is_deleted = false
  ) then
    return jsonb_build_object('ok', false, 'code', 'HAS_LINKED_RETURNS');
  end if;
  if v_old.revision is distinct from p_expected_revision then
    return jsonb_build_object('ok', false, 'code', 'REVISION_CONFLICT',
      'expected_revision', p_expected_revision, 'actual_revision', v_old.revision);
  end if;

  v_items := coalesce(p_payload -> 'items', '[]'::jsonb);
  if jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_ITEMS');
  end if;

  -- D. عكس الأثر القديم: مخزون
  for v_old_line in
    select ol.* from public.purchase_invoice_items ol where ol.invoice_id = p_invoice_id
  loop
    select * into v_stock
      from public.stock_levels
     where product_id = v_old_line.product_id
       and warehouse_id = v_old.warehouse_id
     for update;
    if found then
      update public.stock_levels
         set quantity = round(quantity - coalesce(v_old_line.base_quantity, 0), 4),
             available_quantity = round(
               greatest(0, quantity - coalesce(v_old_line.base_quantity, 0)
                        - coalesce(reserved_quantity, 0)), 4),
             updated_at = now()
       where id = v_stock.id;
    end if;
    insert into public.inventory_transactions (
      id, org_id, warehouse_id, product_id, transaction_type, reference_type,
      reference_id, quantity, unit_id, unit_conversion_factor, base_quantity,
      unit_cost, total_cost, created_at, created_by, notes
    ) values (
      gen_random_uuid(), v_org, v_old.warehouse_id, v_old_line.product_id,
      'purchase_return', 'purchase_invoice', p_invoice_id,
      -coalesce(v_old_line.quantity, 0), v_old_line.unit_id,
      coalesce(v_old_line.conversion_factor, 1), -coalesce(v_old_line.base_quantity, 0),
      coalesce(v_old_line.unit_cost, 0), coalesce(v_old_line.total, 0),
      now(), null, 'عكس أثر فاتورة قبل التعديل الذرّي'
    );
  end loop;

  -- E. عكس السندات والخزينة والوردية
  for v_old_voucher in
    select * from public.financial_vouchers
     where org_id = v_org and reference_no = v_old.system_invoice_number
       and is_reversed = false
  loop
    update public.financial_vouchers
       set is_reversed = true, reversal_reason = 'عكس عند تعديل الفاتورة', updated_at = now()
     where id = v_old_voucher.id;
    if v_old_voucher.treasury_id is not null then
      update public.treasuries
         set current_balance = round(current_balance + coalesce(v_old_voucher.amount, 0), 2),
             updated_at = now()
       where id = v_old_voucher.treasury_id and org_id = v_org;
    end if;
    if v_old_voucher.shift_id is not null then
      update public.cashier_shifts
         set expected_closing_balance = round(expected_closing_balance + coalesce(v_old_voucher.amount, 0), 2)
       where id = v_old_voucher.shift_id and org_id = v_org and status = 'open';
    end if;
  end loop;

  -- F. عكس ذمة المورد
  if coalesce(v_old.remaining_amount, 0) > 0 then
    update public.contacts
       set current_balance = round(current_balance + v_old.remaining_amount, 2)
     where id = v_old.supplier_id and org_id = v_org;
    insert into public.contact_transactions (
      id, org_id, contact_id, reference_type, reference_id, debit, credit, notes, created_at
    ) values (
      gen_random_uuid(), v_org, v_old.supplier_id, 'purchase_invoice', p_invoice_id,
      v_old.remaining_amount, 0, 'عكس ذمة قبل التعديل الذرّي', now()
    );
  end if;

  -- G. عكس القيد المحاسبي
  for v_old_journal in
    select * from public.journal_entries
     where reference_type = 'purchase_invoice' and reference_id = p_invoice_id
       and is_reversed = false
  loop
    update public.journal_entries set is_reversed = true, updated_at = now()
     where id = v_old_journal.id;
    insert into public.journal_entries (
      id, org_id, branch_id, entry_no, entry_date, type, description,
      reference_type, reference_id, total_amount, is_reversed, created_by, created_at
    ) values (
      gen_random_uuid(), v_org, v_old_journal.branch_id,
      'ENTR-REV-' || substring(gen_random_uuid()::text, 1, 8),
      now(), 'reversal', 'عكس قيد قبل التعديل الذرّي', 'journal_entry',
      v_old_journal.id, coalesce(v_old_journal.total_amount, 0), false, null, now()
    );
  end loop;

  -- H. استبدال البنود وإعادة حساب المجاميع سيرفريًا
  delete from public.purchase_invoice_items where invoice_id = p_invoice_id;
  for v_item in select * from jsonb_array_elements(v_items)
  loop
    v_pid := nullif(v_item ->> 'product_id', '')::uuid;
    v_qty := coalesce((v_item ->> 'quantity')::numeric, 0);
    v_cost := coalesce((v_item ->> 'unit_cost')::numeric, 0);
    v_line_total := round(v_qty * v_cost, 2);
    v_tax_amt := round(v_line_total * coalesce((v_item ->> 'tax_rate')::numeric, 0) / 100, 2);
    v_new_subtotal := v_new_subtotal + v_line_total;
    v_new_tax := v_new_tax + v_tax_amt;
    insert into public.purchase_invoice_items (
      id, invoice_id, product_id, batch_number, expiry_date, unit_id,
      conversion_factor, quantity, base_quantity, unit_cost, sale_price,
      tax_rate, tax_amount, total
    ) values (
      coalesce(nullif(v_item ->> 'id', '')::uuid, gen_random_uuid()),
      p_invoice_id, v_pid, nullif(v_item ->> 'batch_number', ''),
      nullif(v_item ->> 'expiry_date', '')::date, nullif(v_item ->> 'unit_id', '')::uuid,
      coalesce((v_item ->> 'conversion_factor')::numeric, 1),
      v_qty, v_qty * coalesce((v_item ->> 'conversion_factor')::numeric, 1),
      v_cost, coalesce((v_item ->> 'sale_price')::numeric, 0),
      coalesce((v_item ->> 'tax_rate')::numeric, 0), v_tax_amt, v_line_total + v_tax_amt
    );
  end loop;

  v_new_discount := coalesce((p_payload ->> 'discount_amount')::numeric, 0);
  v_new_total := round(v_new_subtotal - v_new_discount + v_new_tax, 2);
  if p_payload ->> 'payment_type' = 'cash' then
    v_new_paid := v_new_total;
  else
    v_new_paid := least(coalesce((p_payload ->> 'paid_amount')::numeric, 0), v_new_total);
  end if;
  v_new_remaining := round(v_new_total - v_new_paid, 2);

  update public.purchase_invoices
     set supplier_id = nullif(p_payload ->> 'supplier_id', '')::uuid,
         warehouse_id = nullif(p_payload ->> 'warehouse_id', '')::uuid,
         treasury_id = nullif(p_payload ->> 'treasury_id', '')::uuid,
         invoice_number = coalesce(p_payload ->> 'invoice_number', v_old.invoice_number),
         invoice_date = coalesce((p_payload ->> 'invoice_date')::timestamptz, v_old.invoice_date),
         subtotal = v_new_subtotal, discount_amount = v_new_discount,
         tax_amount = v_new_tax, total = v_new_total,
         paid_amount = v_new_paid, remaining_amount = v_new_remaining,
         payment_type = coalesce(p_payload ->> 'payment_type', v_old.payment_type),
         notes = p_payload ->> 'notes', revision = v_old.revision + 1,
         updated_at = now()
   where id = p_invoice_id;

  -- I. تطبيق الأثر الجديد: مخزون
  for v_item in select * from jsonb_array_elements(v_items)
  loop
    v_pid := nullif(v_item ->> 'product_id', '')::uuid;
    v_qty := coalesce((v_item ->> 'quantity')::numeric, 0);
    v_cost := coalesce((v_item ->> 'unit_cost')::numeric, 0);
    v_batches := v_qty * coalesce((v_item ->> 'conversion_factor')::numeric, 1);
    select * into v_stock
      from public.stock_levels
     where product_id = v_pid and warehouse_id = nullif(p_payload ->> 'warehouse_id', '')::uuid
     for update;
    if found then
      update public.stock_levels
         set quantity = round(quantity + v_batches, 4),
             available_quantity = round(quantity + v_batches - coalesce(reserved_quantity, 0), 4),
             updated_at = now()
       where id = v_stock.id;
    else
      insert into public.stock_levels (
        id, org_id, warehouse_id, product_id, quantity, reserved_quantity, available_quantity, updated_at
      ) values (
        nullif(p_payload ->> 'warehouse_id', '')::uuid || '_' || v_pid::text,
        v_org, nullif(p_payload ->> 'warehouse_id', '')::uuid, v_pid,
        v_batches, 0, v_batches, now()
      );
    end if;
    insert into public.inventory_transactions (
      id, org_id, warehouse_id, product_id, transaction_type, reference_type,
      reference_id, quantity, unit_id, unit_conversion_factor, base_quantity,
      unit_cost, total_cost, created_at, created_by, notes
    ) values (
      gen_random_uuid(), v_org, nullif(p_payload ->> 'warehouse_id', '')::uuid, v_pid,
      'purchase', 'purchase_invoice', p_invoice_id, v_qty,
      nullif(v_item ->> 'unit_id', '')::uuid, coalesce((v_item ->> 'conversion_factor')::numeric, 1),
      v_batches, v_cost, round(v_qty * v_cost, 2), now(), null, 'توريد بعد التعديل الذرّي'
    );
  end loop;

  -- J. الخزينة والسند والوردية
  if v_new_paid > 0 and nullif(p_payload ->> 'treasury_id', '') is not null then
    update public.treasuries
       set current_balance = round(current_balance - v_new_paid, 2), updated_at = now()
     where id = nullif(p_payload ->> 'treasury_id', '')::uuid and org_id = v_org;
    insert into public.financial_vouchers (
      id, org_id, voucher_no, type, treasury_id, contact_id, shift_id,
      amount, description, reference_no, created_by, created_at
    ) values (
      gen_random_uuid(), v_org,
      'PV-RPC-' || substring(gen_random_uuid()::text, 1, 8),
      'payment', nullif(p_payload ->> 'treasury_id', '')::uuid,
      nullif(p_payload ->> 'supplier_id', '')::uuid,
      nullif(p_payload ->> 'shift_id', '')::uuid,
      v_new_paid, 'سداد فاتورة مشتريات بعد تعديل ذرّي',
      (p_payload ->> 'invoice_number'), null, now()
    );
  end if;

  -- K. ذمة المورد الجديدة
  if v_new_remaining > 0 then
    update public.contacts
       set current_balance = round(current_balance - v_new_remaining, 2)
     where id = nullif(p_payload ->> 'supplier_id', '')::uuid and org_id = v_org;
    insert into public.contact_transactions (
      id, org_id, contact_id, reference_type, reference_id, debit, credit, notes, created_at
    ) values (
      gen_random_uuid(), v_org, nullif(p_payload ->> 'supplier_id', '')::uuid,
      'purchase_invoice', p_invoice_id, 0, v_new_remaining, 'ذمة بعد التعديل الذرّي', now()
    );
  end if;

  -- L. القيد المحاسبي الجديد (statement واحد متوازن)
  insert into public.journal_entries (
    id, org_id, branch_id, entry_no, entry_date, type, description,
    reference_type, reference_id, total_amount, is_reversed, created_by, created_at
  ) values (
    gen_random_uuid(), v_org, v_old.branch_id,
    'ENTR-' || substring(gen_random_uuid()::text, 1, 8),
    now(), 'purchases', 'تعديل فاتورة مشتريات ذرّي',
    'purchase_invoice', p_invoice_id, v_new_total, false, null, now()
  );
  v_stop := (select id from public.journal_entries
              where reference_type = 'purchase_invoice' and reference_id = p_invoice_id
                and is_reversed = false order by created_at desc limit 1);

  insert into public.journal_entry_lines (id, entry_id, account_id, debit, credit, description)
  select gen_random_uuid(), v_stop, a.id, x.d, x.c, x.n
    from public.accounts a
    join (
      select * from (values
        ('1140', v_new_total, 0, 'مشتريات بعد التعديل'),
        ('2110', 0, v_new_remaining, 'ذمة مورد'),
        ('1110', 0, v_new_paid, 'سداد نقدي')
      ) as t(code, d, c, n)
    ) x on x.code = a.code
   where a.org_id = v_org and (x.d <> 0 or x.c <> 0);

  update public.accounts a
     set current_balance = round(a.current_balance + d.delta, 2), updated_at = now()
    from (
      select account_id, sum(debit - credit) as delta
        from public.journal_entry_lines where entry_id = v_stop
       group by account_id
    ) d
   where a.id = d.account_id and d.delta <> 0;

  -- M. تسجيل العملية
  v_result := jsonb_build_object(
    'ok', true, 'code', 'OK', 'operation_id', p_operation_id,
    'invoice_id', p_invoice_id, 'revision', v_old.revision + 1,
    'total', v_new_total, 'paid', v_new_paid, 'remaining', v_new_remaining
  );
  insert into public.operation_log (
    id, org_id, operation_id, op_type, entity_table, entity_id, actor_user_id, result_json
  ) values (
    gen_random_uuid(), v_org, p_operation_id, 'UPDATE_PURCHASE_INVOICE',
    'purchase_invoices', p_invoice_id, null, v_result
  );
  return v_result;
exception when others then
  return jsonb_build_object('ok', false, 'code', 'SQL_ERROR', 'message', sqlerrm);
end;
$$;

grant execute on function public.falcon_update_purchase_invoice(uuid, uuid, integer, uuid, jsonb)
  to authenticated;
