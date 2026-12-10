-- =====================================================================
-- migration_27_reviewed.sql — للمراجعة فقط (DO NOT APPLY WITHOUT REVIEW)
-- =====================================================================
-- الفروق عن مسودة 202612100000_27_revoke_anon_rpc.sql:
--   1. تغطية كل الدوال المفقودة (falcon_adjust_batch/treasury/contact/account,
--      falcon_doc_seq_seed, falcon_claim_organization, falcon_enable_rls,
--      fn_employee_leave_remaining, ودوال triggers).
--   2. قصر الدوال الإدارية والخطيرة (logixa_update_organization_subscription,
--      falcon_claim_organization, falcon_enable_rls, falcon_repair_*,
--      falcon_normalize_*) على service_role فقط وليس authenticated!
--   3. إغلاق ثغرة fallback في falcon_adjust_stock و falcon_adjust_shift
--      عندما يكون current_org_id() IS NULL.
--   4. تحصين search_path = '' في الدوال الأقدم ذات SECURITY DEFINER.
--   5. تنبيه حرج: القسم (B) الذي يسحب anon عن دوال التشغيل اليومي
--      (POS / Stock / Sync) يجب ألا يُفعّل قبل ضمان حصول كاشير PIN
--      على جلسة authenticated JWT فعلية! القسم (A) آمن للتطبيق فورًا.
-- =====================================================================

-- =====================================================================
-- القسم (A): إغلاق الثغرات الإدارية والـ Escalation فورًا (آمن للتشغيل)
-- =====================================================================

-- A1. سحب صلاحية التنفيذ من PUBLIC, anon, authenticated عن الدوال الإدارية/الصيانة
do $$
declare
  fn text;
begin
  for fn in
    select unnest(array[
      'public.logixa_update_organization_subscription(uuid, text, timestamptz)',
      'public.falcon_claim_organization(uuid)',
      'public.falcon_enable_rls(text)',
      'public.falcon_doc_seq_seed(uuid, text)',
      'public.falcon_repair_missing_journal_lines(uuid)',
      'public.falcon_normalize_journal_totals(uuid)',
      'public.falcon_backfill_sales_journal(uuid)',
      'public.falcon_backfill_purchase_journal(uuid)',
      'public.falcon_backfill_sales_return_journal(uuid)',
      'public.update_timestamp_column()',
      'public.check_stock_transfer_items()',
      'public.enforce_balanced_journal()',
      'public.falcon_validate_journal_balance_statement()',
      'public.enforce_employee_department_org()',
      'public.sync_auth_user_status_to_public()'
    ])
  loop
    begin
      execute format('revoke execute on function %s from public, anon, authenticated', fn);
    exception when undefined_function then
      raise notice 'function not found, skipped: %', fn;
    end;
  end loop;
end $$;

grant execute on function public.logixa_update_organization_subscription(uuid, text, timestamptz) to service_role;
grant execute on function public.falcon_enable_rls(text) to service_role;
grant execute on function public.falcon_repair_missing_journal_lines(uuid) to service_role;
grant execute on function public.falcon_normalize_journal_totals(uuid) to service_role;
grant execute on function public.falcon_backfill_sales_journal(uuid) to service_role;
grant execute on function public.falcon_backfill_purchase_journal(uuid) to service_role;
grant execute on function public.falcon_backfill_sales_return_journal(uuid) to service_role;

-- A2. إزالة fallback الخطير (v_org is null -> warehouse.org_id) من falcon_adjust_stock
create or replace function public.falcon_adjust_stock(
  p_warehouse_id uuid,
  p_product_id uuid,
  p_delta_quantity numeric default 0,
  p_delta_reserved numeric default 0,
  p_allow_negative boolean default false
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_org uuid := public.current_org_id();
  v_id text := p_warehouse_id::text || '_' || p_product_id::text;
  v_row public.stock_levels%rowtype;
  v_qty numeric;
  v_res numeric;
  v_av numeric;
begin
  if v_org is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ORG');
  end if;

  if not exists (
    select 1 from public.warehouses where id = p_warehouse_id and org_id = v_org
  ) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  end if;

  insert into public.stock_levels (
    id, org_id, warehouse_id, product_id, quantity, reserved_quantity, available_quantity, updated_at
  ) values (
    v_id, v_org, p_warehouse_id, p_product_id, 0, 0, 0, now()
  )
  on conflict (id) do nothing;

  select * into v_row
    from public.stock_levels
   where id = v_id and org_id = v_org
   for update;

  v_qty := round(coalesce(v_row.quantity, 0) + p_delta_quantity, 4);
  v_res := round(coalesce(v_row.reserved_quantity, 0) + p_delta_reserved, 4);
  v_av  := round(v_qty - v_res, 4);

  if not p_allow_negative and (v_qty < 0 or v_av < 0) then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_STOCK',
      'quantity', coalesce(v_row.quantity, 0),
      'available_quantity', coalesce(v_row.available_quantity, 0)
    );
  end if;

  update public.stock_levels
     set quantity = v_qty,
         reserved_quantity = v_res,
         available_quantity = v_av,
         updated_at = now()
   where id = v_id and org_id = v_org;

  return jsonb_build_object(
    'ok', true,
    'quantity', v_qty,
    'reserved_quantity', v_res,
    'available_quantity', v_av
  );
end;
$$;

-- A3. إزالة فرع else غير المحمي في falcon_adjust_shift
create or replace function public.falcon_adjust_shift(
  p_shift_id uuid,
  p_delta_total_sales_cash numeric default 0,
  p_delta_total_sales_card numeric default 0,
  p_delta_total_sales_credit numeric default 0,
  p_delta_expected_closing_balance numeric default 0
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_org uuid := public.current_org_id();
  v_row public.cashier_shifts%rowtype;
  v_cash numeric;
begin
  if p_shift_id is null then
    return jsonb_build_object('ok', false, 'code', 'SHIFT_ID_REQUIRED');
  end if;
  if v_org is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ORG');
  end if;

  select * into v_row
    from public.cashier_shifts
   where id = p_shift_id and org_id = v_org
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'SHIFT_NOT_FOUND');
  end if;

  v_cash := round(coalesce(v_row.total_sales_cash, 0) + p_delta_total_sales_cash, 2);

  update public.cashier_shifts
     set total_sales_cash = v_cash,
         total_sales_card = round(coalesce(total_sales_card, 0) + p_delta_total_sales_card, 2),
         total_sales_credit = round(coalesce(total_sales_credit, 0) + p_delta_total_sales_credit, 2),
         expected_closing_balance = round(
           coalesce(v_row.opening_balance, 0)
           + case when p_delta_expected_closing_balance <> 0
                then p_delta_expected_closing_balance
                else v_cash end
         , 2)
   where id = p_shift_id and org_id = v_org;

  return jsonb_build_object('ok', true, 'total_sales_cash', v_cash);
end;
$$;

-- A4. تحصين search_path = '' وفحص المؤسسة في الدوال الأقدم
alter function public.falcon_doc_seq_seed(uuid, text) set search_path = '';
alter function public.falcon_next_document_number(uuid, text, text, integer) set search_path = '';
alter function public.falcon_ensure_chart_accounts(uuid) set search_path = '';
alter function public.falcon_account_id(uuid, text) set search_path = '';
alter function public.falcon_register_organization(uuid, text, text, text) set search_path = '';
alter function public.fn_employee_leave_remaining(uuid, integer) set search_path = '';

-- الإبقاء على تسجيل الدخول والتسجيل المبدئي متاحين لـ anon
revoke execute on function public.falcon_authenticate_device(text, text) from public;
grant execute on function public.falcon_authenticate_device(text, text) to anon, authenticated, service_role;

revoke execute on function public.falcon_register_organization(uuid, text, text, text) from public;
grant execute on function public.falcon_register_organization(uuid, text, text, text) to anon, authenticated, service_role;

-- =====================================================================
-- القسم (B): سحب anon عن دوال التشغيل والمزامنة
-- تحذير: لا تنفّذ هذا القسم قبل ضمان حصول كاشير PIN على JWT (authenticated)!
-- =====================================================================
do $$
declare
  fn text;
begin
  for fn in
    select unnest(array[
      'public.falcon_adjust_stock(uuid, uuid, numeric, numeric, boolean)',
      'public.falcon_adjust_batch(uuid, numeric, boolean)',
      'public.falcon_adjust_treasury(uuid, numeric)',
      'public.falcon_adjust_contact(uuid, numeric)',
      'public.falcon_adjust_account(uuid, numeric)',
      'public.falcon_adjust_shift(uuid, numeric, numeric, numeric, numeric)',
      'public.falcon_next_document_number(uuid, text, text, integer)',
      'public.falcon_ensure_chart_accounts(uuid)',
      'public.falcon_account_id(uuid, text)',
      'public.falcon_create_sales_invoice(uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, text, numeric, numeric, numeric, numeric, numeric, text, jsonb)',
      'public.falcon_sync_journal_entry(uuid, jsonb, jsonb)',
      'public.falcon_reassign_offline_document_numbers(uuid)',
      'public.falcon_reconcile_stock_ledger(uuid)',
      'public.falcon_backfill_missing_sales_journals(uuid)',
      'public.falcon_backfill_missing_purchase_journals(uuid)',
      'public.falcon_backfill_missing_sales_return_journals(uuid)',
      'public.falcon_backfill_shift_totals(uuid)',
      'public.fn_employee_leave_remaining(uuid, integer)'
    ])
  loop
    begin
      execute format('revoke execute on function %s from public, anon', fn);
      execute format('grant execute on function %s to authenticated, service_role', fn);
    exception when undefined_function then
      raise notice 'function not found, skipped: %', fn;
    end;
  end loop;
end $$;
