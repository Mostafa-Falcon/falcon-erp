-- Falcon ERP Migration 34
-- Precise unit conversion for packaging levels and fractional base stock.
-- Apply to Staging first. Do not run on production until historical stock,
-- accounting and two-device sync acceptance tests pass.

-- 1) Increase precision for fractional base quantities and conversion ratios.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('stock_levels','quantity','numeric(20,8)'),
      ('stock_levels','reserved_quantity','numeric(20,8)'),
      ('stock_levels','available_quantity','numeric(20,8)'),
      ('inventory_transactions','unit_conversion_factor','numeric(20,10)'),
      ('inventory_transactions','base_quantity','numeric(20,8)'),
      ('inventory_transactions','balance_after','numeric(20,8)'),
      ('inventory_transactions','prev_quantity','numeric(20,8)'),
      ('inventory_transactions','new_quantity','numeric(20,8)'),
      ('inventory_transactions','level_quantity','numeric(20,8)'),
      ('product_batches','initial_quantity','numeric(20,8)'),
      ('product_batches','current_quantity','numeric(20,8)'),
      ('product_batches','level_quantity','numeric(20,8)'),
      ('product_units','available_quantity','numeric(20,8)'),
      ('sales_invoice_items','conversion_factor','numeric(20,10)'),
      ('sales_invoice_items','base_quantity','numeric(20,8)'),
      ('purchase_invoice_items','conversion_factor','numeric(20,10)'),
      ('purchase_invoice_items','base_quantity','numeric(20,8)'),
      ('stock_transfer_items','conversion_factor','numeric(20,10)'),
      ('stock_transfer_items','base_quantity','numeric(20,8)'),
      ('stocktake_items','expected_quantity','numeric(20,8)'),
      ('stocktake_items','actual_quantity','numeric(20,8)'),
      ('stocktake_items','difference_quantity','numeric(20,8)'),
      ('quotation_items','conversion_factor','numeric(20,10)'),
      ('purchase_order_items','conversion_factor','numeric(20,10)'),
      ('maintenance_ticket_items','conversion_factor','numeric(20,10)'),
      ('products','min_stock_alert','numeric(20,8)'),
      ('products','max_stock_limit','numeric(20,8)')
    ) AS cols(table_name, column_name, target_type)
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = r.table_name
         AND column_name = r.column_name
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ALTER COLUMN %I TYPE %s USING %I::%s',
        r.table_name, r.column_name, r.target_type, r.column_name, r.target_type
      );
    END IF;
  END LOOP;
END $$;

-- 2) Preserve historical sales-line conversion semantics.
-- 1 = legacy rows; 2 = base-units-per-entered-unit (new canonical semantics).
ALTER TABLE public.sales_invoice_items
  ADD COLUMN IF NOT EXISTS conversion_version smallint NOT NULL DEFAULT 1;
ALTER TABLE public.purchase_invoice_items
  ADD COLUMN IF NOT EXISTS conversion_version smallint NOT NULL DEFAULT 1;

-- 3) A canonical server-side conversion validator.
-- ProductUnit factors are per-level pack sizes (e.g. carton->box, box->piece).
-- Document conversion factors are the reciprocal cumulative pack size.
CREATE OR REPLACE FUNCTION public.falcon_unit_to_base_factor(
  p_product_id uuid,
  p_unit_id uuid
) RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_base_unit_id uuid;
  v_base_name text;
  v_selected_name text;
  v_pack_size numeric := 1;
  v_level record;
  v_found boolean := false;
BEGIN
  SELECT p.base_unit_id
    INTO v_base_unit_id
    FROM public.products p
   WHERE p.id = p_product_id AND p.org_id = public.current_org_id();

  IF NOT FOUND OR p_unit_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_unit_id = v_base_unit_id THEN
    RETURN 1;
  END IF;

  FOR v_level IN
    SELECT pu.unit_id, pu.conversion_factor
      FROM public.product_units pu
     WHERE pu.product_id = p_product_id AND pu.org_id = public.current_org_id()
     ORDER BY pu.level_order NULLS LAST, pu.created_at, pu.id
  LOOP
    IF v_level.conversion_factor IS NULL OR v_level.conversion_factor < 1 THEN
      RETURN NULL;
    END IF;

    v_pack_size := v_pack_size * v_level.conversion_factor;
    IF v_level.unit_id = p_unit_id THEN
      v_found := true;
      EXIT;
    END IF;
  END LOOP;

  IF v_found AND v_pack_size > 0 THEN
    RETURN round(1 / v_pack_size, 10);
  END IF;

  -- The POS supports the kg <-> gram pair as virtual units for weighed goods.
  SELECT lower(u.name) INTO v_base_name
    FROM public.units u
   WHERE u.id = v_base_unit_id AND u.org_id = public.current_org_id();

  SELECT lower(u.name) INTO v_selected_name
    FROM public.units u
   WHERE u.id = p_unit_id AND u.org_id = public.current_org_id();

  IF v_base_name IS NULL OR v_selected_name IS NULL THEN
    RETURN NULL;
  END IF;

  IF (v_base_name LIKE '%كيلو%' OR v_base_name IN ('kg','kilo','kilogram','kilograms','كجم','كغ'))
     AND (v_selected_name LIKE '%جرام%' OR v_selected_name IN ('g','gm','gram','grams','جم','غ','غرام')) THEN
    RETURN 0.001;
  END IF;

  IF (v_base_name LIKE '%جرام%' OR v_base_name IN ('g','gm','gram','grams','جم','غ','غرام'))
     AND (v_selected_name LIKE '%كيلو%' OR v_selected_name IN ('kg','kilo','kilogram','kilograms','كجم','كغ')) THEN
    RETURN 1000;
  END IF;

  RETURN NULL;
END;
$$;

GRANT EXECUTE ON FUNCTION public.falcon_unit_to_base_factor(uuid, uuid) TO authenticated, anon;

-- 4) Replace the online-first sales RPC with 8-decimal stock precision,
--    server-verified unit conversion, and versioned sales lines.
create or replace function public.falcon_create_sales_invoice(
  p_invoice_id uuid,
  p_org_id uuid,
  p_branch_id uuid,
  p_warehouse_id uuid,
  p_shift_id uuid,
  p_customer_id uuid,
  p_treasury_id uuid,
  p_user_id uuid,
  p_invoice_date timestamptz,
  p_payment_type text,
  p_cash_amount numeric default 0,
  p_card_amount numeric default 0,
  p_discount_amount numeric default 0,
  p_discount_percent numeric default 0,
  p_shipping_fee numeric default 0,
  p_notes text default null,
  p_items jsonb default '[]'::jsonb
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_org uuid := public.current_org_id();
  v_allow_negative boolean := false;
  v_allow_setting text;

  v_number jsonb;
  v_invoice_number text;

  v_item jsonb;
  v_product_id uuid;
  v_batch_id uuid;
  v_unit_id uuid;
  v_qty numeric;
  v_factor numeric;
  v_expected_factor numeric;
  v_base numeric;
  v_price numeric;
  v_cost numeric;
  v_line_discount numeric;
  v_tax_rate numeric;

  v_stock_row public.stock_levels%rowtype;
  v_stock_id text;
  v_stock_old_old numeric;
  v_stock_new numeric;
  v_stock_av numeric;

  v_batch_row public.product_batches%rowtype;
  v_batch_qty numeric;
  v_batch_new numeric;

  v_prev_level numeric;
  v_level numeric;

  v_txn_id uuid;
  v_txn_total numeric;
  v_txn_new numeric;
  v_txn_prev numeric;

  v_product_name text;
  v_unit_name text;
  v_batch_number text;
  v_expiry date;
  v_is_tracked boolean;

  v_invoice_payload jsonb;

  v_subtotal numeric := 0;
  v_total_item_discount numeric := 0;
  v_total_tax numeric := 0;
  v_cogs numeric := 0;

  v_overall_discount numeric;
  v_shipping numeric;
  v_goods_net numeric;
  v_final_total numeric;
  v_cash numeric := 0;
  v_card numeric := 0;
  v_total_paid numeric;
  v_remaining numeric;

  v_treasury_row public.treasuries%rowtype;
  v_cash_account uuid;
  v_bank_account uuid;
  v_receivables uuid;
  v_sales uuid;
  v_accrued uuid;
  v_cogs_account uuid;
  v_inventory uuid;
  v_other_revenue uuid;
  v_credit_amount numeric;
  v_net_revenue numeric;
  v_tax_for_journal numeric;
  v_shipping_for_journal numeric;
  v_debit_total numeric;
  v_credit_total numeric;

  v_contact_row public.contacts%rowtype;

  v_shift_row public.cashier_shifts%rowtype;

  v_journal_id uuid := gen_random_uuid();
  v_entry_no jsonb;

  stock_updates jsonb := '[]'::jsonb;
  batch_updates jsonb := '[]'::jsonb;
  txn_rows jsonb := '[]'::jsonb;
  item_rows jsonb := '[]'::jsonb;
begin
  if v_org is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ORG');
  end if;
  if p_org_id is distinct from v_org then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  end if;
  if p_invoice_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INVOICE_ID');
  end if;
  if p_payment_type not in ('cash', 'card', 'split', 'credit') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PAYMENT');
  end if;

  -- Idempotency: a retry of an already-created invoice returns the existing one.
  select to_jsonb(si) into v_invoice_payload
    from public.sales_invoices si
   where si.id = p_invoice_id and si.org_id = p_org_id;

  if v_invoice_payload is not null then
    return jsonb_build_object('ok', true, 'code', 'ALREADY_EXISTS', 'invoice', v_invoice_payload);
  end if;

  begin
    select value into v_allow_setting
    from public.app_settings
   where id = 'allow_negative_stock' and org_id = p_org_id;

  v_allow_negative := lower(coalesce(v_allow_setting, 'false')) in ('true', '1');

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_ITEMS');
  end if;

  if jsonb_array_length(p_items) > 500 then
    return jsonb_build_object('ok', false, 'code', 'TOO_MANY_ITEMS');
  end if;

  -- 0. Chart of accounts must exist before journaling.
  perform public.falcon_ensure_chart_accounts(p_org_id);

  -- 1. Authoritative invoice number from the org sequence.
  v_number := public.falcon_next_document_number(p_org_id, 'sales_invoice', 'INV', 6);
  if not coalesce((v_number ->> 'ok')::boolean, false) then
    return v_number;
  end if;
  v_invoice_number := v_number ->> 'number';

  -- 2. Validate + lock stock, record transactions, build item rows.
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_product_id := (v_item ->> 'product_id')::uuid;
    v_unit_id     := (v_item ->> 'unit_id')::uuid;
    v_qty         := coalesce((v_item ->> 'quantity')::numeric, 0);
    v_factor      := coalesce((v_item ->> 'conversion_factor')::numeric, 1);
    v_price       := coalesce((v_item ->> 'unit_price')::numeric, 0);
    v_cost        := coalesce((v_item ->> 'unit_cost')::numeric, 0);
    v_line_discount := coalesce((v_item ->> 'discount_amount')::numeric, 0);
    v_tax_rate    := coalesce((v_item ->> 'tax_rate')::numeric, 0);

    if v_product_id is null or v_unit_id is null or v_qty <= 0 or v_price < 0 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM', 'item', v_item);
    end if;

    v_base := round(v_qty * v_factor, 8);

    select name, tracks_batch into v_product_name, v_is_tracked
      from public.products
     where id = v_product_id and org_id = p_org_id and is_active;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_FOUND', 'product_id', v_product_id);
    end if;

    select name into v_unit_name
      from public.units
     where id = v_unit_id and org_id = p_org_id;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'UNIT_NOT_FOUND', 'unit_id', v_unit_id);
    end if;

    -- The server independently verifies the conversion supplied by the browser.
    -- This prevents a modified client from inflating/deflating stock with a fake factor.
    v_expected_factor := public.falcon_unit_to_base_factor(v_product_id, v_unit_id);
    if v_factor <= 0 or v_expected_factor is null
       or abs(v_factor - v_expected_factor) > 0.00000001 then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_UNIT_CONVERSION',
        'product_id', v_product_id,
        'unit_id', v_unit_id
      );
    end if;

    -- Delta the sales invoice line totals exactly like the client's roundMoney().
    v_subtotal := round(v_subtotal + round(v_qty * v_price, 2), 2);
    v_total_item_discount := round(v_total_item_discount + v_line_discount, 2);
    v_cogs := round(v_cogs + round(v_qty * v_cost, 2), 2);
    v_total_tax := round(v_total_tax + round(round(greatest(0, round(v_qty * v_price, 2) - v_line_discount), 2) * v_tax_rate / 100, 2), 2);

    -- Lock the authoritative stock row (serialises concurrent devices).
    v_stock_id := p_warehouse_id::text || '_' || v_product_id::text;

    select * into v_stock_row
      from public.stock_levels
     where id = v_stock_id and org_id = p_org_id
     for update;

    if not found then
      insert into public.stock_levels (id, org_id, warehouse_id, product_id, quantity, reserved_quantity, available_quantity, updated_at)
      values (v_stock_id, p_org_id, p_warehouse_id, v_product_id, 0, 0, 0, now())
      on conflict (id) do nothing;

      select * into v_stock_row
        from public.stock_levels
       where id = v_stock_id and org_id = p_org_id
       for update;
    end if;

    v_stock_old_old := coalesce(v_stock_row.quantity, 0);
    v_stock_new := round(v_stock_old_old - v_base, 8);
    v_stock_av := round(v_stock_new - coalesce(v_stock_row.reserved_quantity, 0), 8);

    if not v_allow_negative and (v_stock_new < 0 or v_stock_av < 0) then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_STOCK',
        'product_id', v_product_id,
        'product_name', v_product_name,
        'available_quantity', coalesce(v_stock_row.available_quantity, 0),
        'requested_quantity', v_base
      );
    end if;

    update public.stock_levels
       set quantity = v_stock_new,
           available_quantity = v_stock_av,
           updated_at = now()
     where id = v_stock_id;

    stock_updates := stock_updates || jsonb_build_object(
      'id', v_stock_id,
      'quantity', v_stock_new,
      'reserved_quantity', coalesce(v_stock_row.reserved_quantity, 0),
      'available_quantity', v_stock_av
    );

    -- Batch / expiry tracked products must consume the matching lot.
    if (v_item ? 'batch_id') and (v_item ->> 'batch_id') is not null then
      v_batch_id := (v_item ->> 'batch_id')::uuid;
      v_batch_number := v_item ->> 'batch_number';
      v_expiry := (v_item ->> 'expiry_date')::date;

      select * into v_batch_row
        from public.product_batches
       where id = v_batch_id and org_id = p_org_id
       for update;

      if not found then
        insert into public.product_batches
          (id, org_id, product_id, warehouse_id, batch_number, expiry_date, initial_quantity, current_quantity, purchase_price, created_at, updated_at)
        values
          (v_batch_id, p_org_id, v_product_id, p_warehouse_id,
           coalesce(v_batch_number, 'LOT-' || v_batch_id::text),
           v_expiry, 0, 0, v_cost, now(), now())
        on conflict (id) do nothing;

        select * into v_batch_row
          from public.product_batches
         where id = v_batch_id and org_id = p_org_id
         for update;
      end if;

      v_batch_new := round(coalesce(v_batch_row.current_quantity, 0) - v_base, 8);

      if not v_allow_negative and v_batch_new < 0 then
        return jsonb_build_object(
          'ok', false,
          'code', 'INSUFFICIENT_BATCH',
          'batch_id', v_batch_id,
          'batch_number', coalesce(v_batch_row.batch_number, v_batch_number),
          'current_quantity', coalesce(v_batch_row.current_quantity, 0),
          'requested_quantity', v_base
        );
      end if;

      update public.product_batches
         set current_quantity = v_batch_new,
             updated_at = now()
       where id = v_batch_id;

      batch_updates := batch_updates || jsonb_build_object('id', v_batch_id, 'current_quantity', v_batch_new);
    else
      if coalesce(v_is_tracked, false) then
        return jsonb_build_object('ok', false, 'code', 'BATCH_REQUIRED', 'product_id', v_product_id);
      end if;
      v_batch_id := null;
      v_batch_number := null;
      v_expiry := null;
    end if;

    -- Inventory transaction (authoritative, mirrors client recordStockMovement).
    v_prev_level := coalesce(v_stock_row.quantity, 0);
    v_level := v_stock_new;
    v_txn_new := v_level;
    v_txn_prev := v_prev_level;
    v_txn_total := round(coalesce(abs(v_qty * v_cost), 0), 2);
    v_txn_id := gen_random_uuid();

    item_rows := item_rows || jsonb_build_object(
      'id', (v_item ->> 'id')::uuid,
      'invoice_id', p_invoice_id,
      'product_id', v_product_id,
      'batch_id', v_batch_id,
      'unit_id', v_unit_id,
      'conversion_factor', v_factor,
      'quantity', v_qty,
      'base_quantity', v_base,
      'unit_price', v_price,
      'unit_cost', v_cost,
      'discount_amount', v_line_discount,
      'tax_rate', v_tax_rate,
      'tax_amount', round(greatest(0, round(v_qty * v_price, 2) - v_line_discount) * v_tax_rate / 100, 2),
      'total', round(round(greatest(0, round(v_qty * v_price, 2) - v_line_discount), 2) + round(greatest(0, round(v_qty * v_price, 2) - v_line_discount) * v_tax_rate / 100, 2), 2),
      'level_quantity', (v_item ->> 'level_quantity')::numeric,
      'product_name', v_product_name,
      'unit_name', v_unit_name
    );

    txn_rows := txn_rows || jsonb_build_object(
      'id', v_txn_id,
      'org_id', p_org_id,
      'warehouse_id', p_warehouse_id,
      'product_id', v_product_id,
      'batch_id', v_batch_id,
      'transaction_type', 'sale',
      'reference_type', 'sale_invoice',
      'reference_id', p_invoice_id,
      'quantity', round(-v_qty, 4),
      'unit_id', v_unit_id,
      'unit_conversion_factor', v_factor,
      'base_quantity', round(-v_base, 8),
      'unit_cost', v_cost,
      'total_cost', v_txn_total,
      'balance_after', v_txn_new,
      'notes', 'فاتورة مبيعات ' || v_invoice_number,
      'created_by', p_user_id,
      'created_at', coalesce(p_invoice_date, now()),
      'product_name', v_product_name,
      'unit_name', v_unit_name,
      'level_quantity', (v_item ->> 'level_quantity')::numeric,
      'batch_number', v_batch_number,
      'expiry_date', v_expiry,
      'prev_quantity', v_txn_prev,
      'new_quantity', v_txn_new,
      'reference_number', v_invoice_number
    );
  end loop;

  -- 3. Aggregate amounts (identical rounding to the client).
  v_overall_discount := case
    when p_discount_percent > 0
      then round(greatest(0, (v_subtotal - v_total_item_discount) * p_discount_percent / 100), 2)
    else
      coalesce(p_discount_amount, 0)
  end;

  v_shipping := round(coalesce(p_shipping_fee, 0), 2);
  v_goods_net := round(greatest(0, v_subtotal - v_total_item_discount - v_overall_discount), 2);
  v_final_total := round(v_goods_net + v_total_tax + v_shipping, 2);

  if p_payment_type = 'cash' then
    v_cash := v_final_total;
    v_card := 0;
  elsif p_payment_type = 'card' then
    v_card := v_final_total;
    v_cash := 0;
  elsif p_payment_type = 'credit' then
    v_cash := 0;
    v_card := 0;
  else
    v_cash := round(coalesce(p_cash_amount, 0), 2);
    v_card := round(coalesce(p_card_amount, 0), 2);
  end if;

  v_total_paid := round(v_cash + v_card, 2);
  v_remaining := round(greatest(0, v_final_total - v_total_paid), 2);

  if v_remaining > 0 and p_customer_id is null then
    return jsonb_build_object('ok', false, 'code', 'CUSTOMER_REQUIRED_FOR_CREDIT');
  end if;

  -- 4. Insert the invoice + items (single statement each, atomic).
  insert into public.sales_invoices (
    id, org_id, branch_id, warehouse_id, shift_id, invoice_number, invoice_date,
    customer_id, subtotal, discount_amount, discount_percent, tax_amount, shipping_fee,
    total, paid_amount, remaining_amount, payment_type, cash_amount, card_amount,
    treasury_id, status, notes, created_by, created_at, updated_at
  ) values (
    p_invoice_id, p_org_id, p_branch_id, p_warehouse_id, p_shift_id, v_invoice_number,
    coalesce(p_invoice_date, now()), p_customer_id,
    v_subtotal, round(v_total_item_discount + v_overall_discount, 2), coalesce(p_discount_percent, 0),
    v_total_tax, v_shipping, v_final_total, v_total_paid, v_remaining, p_payment_type,
    v_cash, v_card, p_treasury_id, 'completed', p_notes, p_user_id,
    coalesce(p_invoice_date, now()), coalesce(p_invoice_date, now())
  );

  insert into public.sales_invoice_items (
    id, invoice_id, product_id, batch_id, unit_id, conversion_factor, conversion_version, quantity,
    base_quantity, unit_price, unit_cost, discount_amount, tax_rate, tax_amount, total, notes
  )
  select (r ->> 'id')::uuid, p_invoice_id, (r ->> 'product_id')::uuid, (r ->> 'batch_id')::uuid,
         (r ->> 'unit_id')::uuid, (r ->> 'conversion_factor')::numeric, 2::smallint, (r ->> 'quantity')::numeric,
         (r ->> 'base_quantity')::numeric, (r ->> 'unit_price')::numeric, (r ->> 'unit_cost')::numeric,
         (r ->> 'discount_amount')::numeric, (r ->> 'tax_rate')::numeric, (r ->> 'tax_amount')::numeric,
         (r ->> 'total')::numeric, null
  from jsonb_array_elements(item_rows) as r;

  -- 5. Inventory transactions.
  insert into public.inventory_transactions (
    id, org_id, warehouse_id, product_id, batch_id, transaction_type, reference_type,
    reference_id, quantity, unit_id, unit_conversion_factor, base_quantity, unit_cost,
    total_cost, balance_after, notes, created_by, created_at, product_name, unit_name,
    level_quantity, batch_number, expiry_date, prev_quantity, new_quantity, reference_number
  )
  select (r ->> 'id')::uuid, p_org_id, (r ->> 'warehouse_id')::uuid, (r ->> 'product_id')::uuid,
         (r ->> 'batch_id')::uuid, 'sale', 'sale_invoice', p_invoice_id,
         (r ->> 'quantity')::numeric, (r ->> 'unit_id')::uuid, (r ->> 'unit_conversion_factor')::numeric,
         (r ->> 'base_quantity')::numeric, (r ->> 'unit_cost')::numeric, (r ->> 'total_cost')::numeric,
         (r ->> 'balance_after')::numeric, (r ->> 'notes')::text, (r ->> 'created_by')::uuid,
         (r ->> 'created_at')::timestamptz, (r ->> 'product_name')::text, (r ->> 'unit_name')::text,
         (r ->> 'level_quantity')::numeric, (r ->> 'batch_number')::text, (r ->> 'expiry_date')::date,
         (r ->> 'prev_quantity')::numeric, (r ->> 'new_quantity')::numeric, (r ->> 'reference_number')::text
  from jsonb_array_elements(txn_rows) as r;

  -- 6. Treasury (cash received).
  if v_cash > 0 then
    select * into v_treasury_row
      from public.treasuries
     where id = p_treasury_id and org_id = p_org_id
     for update;

    if found then
      update public.treasuries
         set current_balance = round(coalesce(v_treasury_row.current_balance, 0) + v_cash, 2),
             updated_at = now()
       where id = p_treasury_id;

      v_treasury_row.current_balance := round(coalesce(v_treasury_row.current_balance, 0) + v_cash, 2);
    else
      v_treasury_row.id := p_treasury_id;
      v_treasury_row.current_balance := v_cash;
    end if;
  end if;

  -- 7. Customer credit ledger for the outstanding balance.
  if v_remaining > 0 and p_customer_id is not null then
    select * into v_contact_row
      from public.contacts
     where id = p_customer_id and org_id = p_org_id
     for update;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'CUSTOMER_NOT_FOUND');
    end if;

    update public.contacts
       set current_balance = round(coalesce(v_contact_row.current_balance, 0) + v_remaining, 2),
           updated_at = now()
     where id = p_customer_id;

    v_contact_row.current_balance := round(coalesce(v_contact_row.current_balance, 0) + v_remaining, 2);

    insert into public.contact_transactions (
      id, org_id, contact_id, reference_type, reference_id, debit, credit,
      balance_after, notes, created_at
    ) values (
      gen_random_uuid(), p_org_id, p_customer_id, 'sale_invoice', p_invoice_id,
      v_remaining, 0, v_contact_row.current_balance,
      'فاتورة مبيعات آجل رقم ' || v_invoice_number, coalesce(p_invoice_date, now())
    );
  end if;

  -- 8. Shift running totals + authoritative re-read for the response.
  if p_shift_id is not null then
    select * into v_shift_row
      from public.cashier_shifts
     where id = p_shift_id and org_id = p_org_id
     for update;

    if found and v_shift_row.status = 'open' then
      update public.cashier_shifts
         set total_sales_cash = round(coalesce(v_shift_row.total_sales_cash, 0) + v_cash, 2),
             total_sales_card = round(coalesce(v_shift_row.total_sales_card, 0) + v_card, 2),
             total_sales_credit = round(coalesce(v_shift_row.total_sales_credit, 0) + v_remaining, 2),
             expected_closing_balance = round(coalesce(v_shift_row.expected_closing_balance, 0) + v_cash, 2)
       where id = p_shift_id;
    end if;

    select * into v_shift_row
      from public.cashier_shifts
     where id = p_shift_id and org_id = p_org_id;
  end if;

  -- 9. Balanced double-entry journal (mirrors client postSalesInvoice).
  v_credit_amount := v_remaining;
  v_net_revenue  := v_goods_net;
  v_tax_for_journal := v_total_tax;
  v_shipping_for_journal := v_shipping;

  if v_treasury_row.id is not null and v_treasury_row.account_code is not null then
    v_cash_account := public.falcon_account_id(p_org_id, v_treasury_row.account_code);
  end if;
  if v_cash_account is null then
    if v_treasury_row.type = 'bank' then
      v_cash_account := public.falcon_account_id(p_org_id, '1120');
    else
      v_cash_account := public.falcon_account_id(p_org_id, '1110');
    end if;
  end if;

  v_bank_account   := public.falcon_account_id(p_org_id, '1120');
  v_receivables    := public.falcon_account_id(p_org_id, '1130');
  v_sales          := public.falcon_account_id(p_org_id, '4100');
  v_accrued        := public.falcon_account_id(p_org_id, '2120');
  v_cogs_account   := public.falcon_account_id(p_org_id, '5100');
  v_inventory      := public.falcon_account_id(p_org_id, '1140');
  v_other_revenue  := public.falcon_account_id(p_org_id, '4900');

  if v_cash_account is null or v_bank_account is null or v_receivables is null or v_sales is null
     or v_accrued is null or v_cogs_account is null or v_inventory is null then
    return jsonb_build_object('ok', false, 'code', 'CHART_NOT_READY');
  end if;

  v_debit_total := round(v_cash + v_card + v_credit_amount + v_cogs, 2);
  v_credit_total := round(v_net_revenue + v_tax_for_journal + v_cogs, 2);
  if v_shipping_for_journal > 0 then
    v_credit_total := round(v_credit_total + v_shipping_for_journal, 2);
  end if;

  if abs(v_debit_total - v_credit_total) > 0.001 then
    return jsonb_build_object('ok', false, 'code', 'JOURNAL_UNBALANCED',
      'debit', v_debit_total, 'credit', v_credit_total);
  end if;

  v_entry_no := public.falcon_next_document_number(
    p_org_id, 'journal_entry', 'ENTR-' || to_char(coalesce(p_invoice_date, now()), 'YYYY'), 4
  );
  if not coalesce((v_entry_no ->> 'ok')::boolean, false) then
    return v_entry_no;
  end if;

  insert into public.journal_entries (
    id, org_id, branch_id, entry_no, entry_date, type, description,
    reference_type, reference_id, total_amount, is_reversed, created_by, created_at
  ) values (
    v_journal_id, p_org_id, p_branch_id, v_entry_no ->> 'number',
    coalesce(p_invoice_date, now()), 'sales',
    'فاتورة مبيعات ' || v_invoice_number, 'sale_invoice', p_invoice_id,
    v_debit_total, false, p_user_id, coalesce(p_invoice_date, now())
  );

  -- Lines in ONE statement so the statement-level balance trigger validates.
  insert into public.journal_entry_lines (id, entry_id, account_id, debit, credit, description)
  select gen_random_uuid(), v_journal_id, r.account_id, r.debit, r.credit, null
  from (
    select v_cash_account as account_id, v_cash as debit, 0::numeric as credit
    union all
    select v_bank_account, v_card, 0
    union all
    select v_receivables, v_credit_amount, 0
    union all
    select v_cogs_account, v_cogs, 0
    union all
    select v_sales, 0, v_net_revenue
    union all
    select v_accrued, 0, v_tax_for_journal
    union all
    select v_inventory, 0, v_cogs
    union all
    select v_other_revenue, 0, v_shipping_for_journal
      where v_shipping_for_journal > 0
  ) as r
  where r.debit <> 0 or r.credit <> 0;

  -- Update the account balance cache by (debit - credit), as the client does.
  update public.accounts a
     set current_balance = round(coalesce(a.current_balance, 0) + (d.debit - d.credit), 2),
         updated_at = now()
    from (select v_cash_account as account_id, v_cash as debit, 0::numeric as credit
          union all select v_bank_account, v_card, 0
          union all select v_receivables, v_credit_amount, 0
          union all select v_cogs_account, v_cogs, 0
          union all select v_sales, 0, v_net_revenue
          union all select v_accrued, 0, v_tax_for_journal
          union all select v_inventory, 0, v_cogs
          union all select v_other_revenue, 0, v_shipping_for_journal
            where v_shipping_for_journal > 0) as d
   where a.id = d.account_id
     and (d.debit <> 0 or d.credit <> 0)
     and (d.debit - d.credit) <> 0;

  -- 10. Authoritative response for the client to ingest (re-base local state).
  select to_jsonb(si) into v_invoice_payload
    from public.sales_invoices si
   where si.id = p_invoice_id;

  return jsonb_build_object(
    'ok', true,
    'code', 'OK',
    'invoice', v_invoice_payload,
    'items', item_rows,
    'inventory_transactions', txn_rows,
    'stock_after', stock_updates,
    'batch_after', batch_updates,
    'treasury_after', case when p_treasury_id is not null
                           then jsonb_build_object('id', p_treasury_id, 'current_balance',
                                 coalesce(v_treasury_row.current_balance, v_cash))
                           else null end,
    'contact_after', case when v_remaining > 0 and p_customer_id is not null
                          then jsonb_build_object('id', p_customer_id, 'current_balance',
                                v_contact_row.current_balance)
                          else null end,
    'shift', case when p_shift_id is not null and v_shift_row.id is not null
                  then to_jsonb(v_shift_row) else null end,
    'journal_entry_id', v_journal_id,
    'journal_entry_no', v_entry_no ->> 'number',
    'invoice_number', v_invoice_number
  );

  -- Double-submit / concurrent retry race: the idempotency check above can be
  -- bypassed by two identical requests in-flight; a PK/unique violation here
  -- means a peer already committed this invoice, so return it as existing.
  exception when unique_violation then
    select to_jsonb(si) into v_invoice_payload
      from public.sales_invoices si
     where si.id = p_invoice_id;

    if v_invoice_payload is null then
      raise;
    end if;

    return jsonb_build_object('ok', true, 'code', 'ALREADY_EXISTS', 'invoice', v_invoice_payload);
  end;
end;
$$;

GRANT EXECUTE ON FUNCTION public.falcon_create_sales_invoice(
  uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, text, numeric, numeric,
  numeric, numeric, numeric, text, jsonb
) TO authenticated, anon;

-- 5) Replace the purchase-invoice update RPC with the same factor validation
--    and base-quantity precision before any destructive reversal occurs.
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
  v_unit_id uuid;
  v_factor numeric;
  v_expected_factor numeric;
  v_conversion_version smallint;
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

  -- Validate every product/unit/factor before reversing any existing effects.
  for v_item in select * from jsonb_array_elements(v_items)
  loop
    v_pid := nullif(v_item ->> 'product_id', '')::uuid;
    v_unit_id := nullif(v_item ->> 'unit_id', '')::uuid;
    v_qty := coalesce((v_item ->> 'quantity')::numeric, 0);
    v_cost := coalesce((v_item ->> 'unit_cost')::numeric, 0);
    v_factor := coalesce((v_item ->> 'conversion_factor')::numeric, 1);
    v_conversion_version := coalesce((v_item ->> 'conversion_version')::smallint, 1);
    v_expected_factor := public.falcon_unit_to_base_factor(v_pid, v_unit_id);
    if v_pid is null or v_unit_id is null or v_qty <= 0 or v_cost < 0
       or v_factor <= 0 or v_conversion_version not in (1, 2)
       or not exists (select 1 from public.products p where p.id = v_pid and p.org_id = v_org)
       or not exists (select 1 from public.units u where u.id = v_unit_id and u.org_id = v_org)
       or (v_conversion_version = 2 and (
            v_expected_factor is null
            or abs(v_factor - v_expected_factor) > 0.00000001
          )) then
      return jsonb_build_object('ok', false, 'code', 'INVALID_UNIT_CONVERSION',
        'product_id', v_pid, 'unit_id', v_unit_id);
    end if;
  end loop;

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
         set quantity = round(quantity - coalesce(v_old_line.base_quantity, 0), 8),
             available_quantity = round(
               greatest(0, quantity - coalesce(v_old_line.base_quantity, 0)
                        - coalesce(reserved_quantity, 0)), 8),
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
      conversion_factor, conversion_version, quantity, base_quantity, unit_cost, sale_price,
      tax_rate, tax_amount, total
    ) values (
      coalesce(nullif(v_item ->> 'id', '')::uuid, gen_random_uuid()),
      p_invoice_id, v_pid, nullif(v_item ->> 'batch_number', ''),
      nullif(v_item ->> 'expiry_date', '')::date, nullif(v_item ->> 'unit_id', '')::uuid,
      coalesce((v_item ->> 'conversion_factor')::numeric, 1),
      coalesce((v_item ->> 'conversion_version')::smallint, 1),
      v_qty, round(v_qty * coalesce((v_item ->> 'conversion_factor')::numeric, 1), 8),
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
    v_batches := round(v_qty * coalesce((v_item ->> 'conversion_factor')::numeric, 1), 8);
    select * into v_stock
      from public.stock_levels
     where product_id = v_pid and warehouse_id = nullif(p_payload ->> 'warehouse_id', '')::uuid
     for update;
    if found then
      update public.stock_levels
         set quantity = round(quantity + v_batches, 8),
             available_quantity = round(quantity + v_batches - coalesce(reserved_quantity, 0), 8),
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

-- PostgreSQL grants EXECUTE to PUBLIC by default on creation; close that path
-- for this destructive financial RPC before granting it to authenticated users.
revoke all on function public.falcon_update_purchase_invoice(uuid, uuid, integer, uuid, jsonb) from public, anon;
GRANT EXECUTE ON FUNCTION public.falcon_update_purchase_invoice(uuid, uuid, integer, uuid, jsonb)
  TO authenticated;

-- 6) Keep historical journal backfills compatible with legacy conversion rows,
--    while using entered quantity x entered-unit cost for every row (the value posted by the sales RPC).
create or replace function public.falcon_backfill_sales_journal(p_invoice_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_invoice public.sales_invoices%rowtype;
  v_item    public.sales_invoice_items%rowtype;
  v_existing uuid;
  v_cogs     numeric := 0;
  v_lines    jsonb := '[]'::jsonb;
  v_cash     numeric;
  v_card     numeric;
  v_credit   numeric;
  v_revenue  numeric;
  v_tax      numeric;
  v_shipping numeric;
  v_entry_no jsonb;
  v_journal_id uuid := gen_random_uuid();
  v_debit    numeric;
  v_credit_t numeric;
  v_cash_acct uuid;
  v_bank_acct uuid;
  v_receivables uuid;
  v_sales_acct uuid;
  v_accrued uuid;
  v_cogs_acct uuid;
  v_inventory uuid;
  v_other_rev uuid;
  v_unit_price numeric;
  v_unit_cost  numeric;
begin
  if p_invoice_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVOICE_ID_REQUIRED');
  end if;

  select * into v_invoice
    from public.sales_invoices
   where id = p_invoice_id and is_deleted = false;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVOICE_NOT_FOUND');
  end if;

  -- Idempotency: skip if a journal already references this invoice.
  select id into v_existing
    from public.journal_entries
   where reference_type = 'sale_invoice' and reference_id = p_invoice_id
   limit 1;
  if v_existing is not null then
    return jsonb_build_object('ok', true, 'code', 'ALREADY_EXISTS', 'journal_entry_id', v_existing);
  end if;

  -- Compute COGS from the invoice items (base-quantity based).
  for v_item in
    select * from public.sales_invoice_items where invoice_id = p_invoice_id
  loop
    v_cogs := round(
       v_cogs + round(v_item.quantity * coalesce(v_item.unit_cost, 0), 2),
     2);
  end loop;

  v_cash     := round(coalesce(v_invoice.cash_amount, 0), 2);
  v_card     := round(coalesce(v_invoice.card_amount, 0), 2);
  v_credit   := round(coalesce(v_invoice.remaining_amount, 0), 2);
  v_revenue  := round(coalesce(v_invoice.subtotal, 0) - coalesce(v_invoice.discount_amount, 0), 2);
  v_tax      := round(coalesce(v_invoice.tax_amount, 0), 2);
  v_shipping := round(coalesce(v_invoice.shipping_fee, 0), 2);

  v_cash_acct    := (select id from public.accounts where org_id = v_invoice.org_id and code = '1110');
  v_bank_acct    := (select id from public.accounts where org_id = v_invoice.org_id and code = '1120');
  v_receivables  := (select id from public.accounts where org_id = v_invoice.org_id and code = '1130');
  v_sales_acct   := (select id from public.accounts where org_id = v_invoice.org_id and code = '4100');
  v_accrued      := (select id from public.accounts where org_id = v_invoice.org_id and code = '2120');
  v_cogs_acct    := (select id from public.accounts where org_id = v_invoice.org_id and code = '5100');
  v_inventory    := (select id from public.accounts where org_id = v_invoice.org_id and code = '1140');
  v_other_rev    := (select id from public.accounts where org_id = v_invoice.org_id and code = '4900');

  if v_cash_acct is null or v_bank_acct is null or v_receivables is null
     or v_sales_acct is null or v_accrued is null or v_cogs_acct is null
     or v_inventory is null or v_other_rev is null then
    return jsonb_build_object('ok', false, 'code', 'CHART_NOT_READY');
  end if;

  v_debit    := round(v_cash + v_card + v_credit + v_cogs, 2);
  v_credit_t := round(v_revenue + v_tax + v_cogs + v_shipping, 2);
  if abs(v_debit - v_credit_t) > 0.001 then
    return jsonb_build_object('ok', false, 'code', 'JOURNAL_UNBALANCED',
      'debit', v_debit, 'credit', v_credit_t);
  end if;

  -- Entry number from the org's journal_entry sequence.
  v_entry_no := public.falcon_next_document_number(
    v_invoice.org_id, 'journal_entry',
    'ENTR-' || to_char(coalesce(v_invoice.invoice_date, now()), 'YYYY'), 4
  );
  if not coalesce((v_entry_no ->> 'ok')::boolean, false) then
    return v_entry_no;
  end if;

  insert into public.journal_entries (
    id, org_id, branch_id, entry_no, entry_date, type, description,
    reference_type, reference_id, total_amount, is_reversed, created_by, created_at
  ) values (
    v_journal_id, v_invoice.org_id, v_invoice.branch_id, v_entry_no ->> 'number',
    coalesce(v_invoice.invoice_date, now()), 'sales',
    'قيد مبيعات ' || v_invoice.invoice_number,
    'sale_invoice', p_invoice_id, v_debit, false,
    v_invoice.created_by, coalesce(v_invoice.invoice_date, now())
  );

  insert into public.journal_entry_lines (id, entry_id, account_id, debit, credit, description)
  select gen_random_uuid(), v_journal_id, r.account_id, r.debit, r.credit, null
  from (
    select v_cash_acct  as account_id, v_cash    as debit, 0::numeric as credit
    union all select v_bank_acct, v_card, 0
    union all select v_receivables, v_credit, 0
    union all select v_cogs_acct, v_cogs, 0
    union all select v_sales_acct, 0, v_revenue
    union all select v_accrued, 0, v_tax
    union all select v_inventory, 0, v_cogs
    union all select v_other_rev, 0, v_shipping where v_shipping > 0
  ) as r
  where r.debit <> 0 or r.credit <> 0;

  -- Mirror account balances the same way falcon_create_sales_invoice does.
  update public.accounts a
     set current_balance = round(coalesce(a.current_balance, 0) + (d.debit - d.credit), 2),
         updated_at = now()
    from (
      select v_cash_acct  as account_id, v_cash    as debit, 0::numeric as credit
      union all select v_bank_acct, v_card, 0
      union all select v_receivables, v_credit, 0
      union all select v_cogs_acct, v_cogs, 0
      union all select v_sales_acct, 0, v_revenue
      union all select v_accrued, 0, v_tax
      union all select v_inventory, 0, v_cogs
      union all select v_other_rev, 0, v_shipping where v_shipping > 0
    ) as d
   where a.id = d.account_id
     and (d.debit <> 0 or d.credit <> 0)
     and (d.debit - d.credit) <> 0;

  return jsonb_build_object(
    'ok', true,
    'code', 'BACKFILLED',
    'entry_no', v_entry_no ->> 'number',
    'journal_entry_id', v_journal_id
  );
end;
$$;

-- Migration 27 revoked client access to this journal backfill; do not reopen it.
revoke all on function public.falcon_backfill_sales_journal(uuid) from public, anon, authenticated;
grant execute on function public.falcon_backfill_sales_journal(uuid) to service_role;

COMMENT ON COLUMN public.product_units.conversion_factor IS
  'Per-level packaging multiplier: one previous-level unit contains this many units of the current level.';

COMMENT ON COLUMN public.sales_invoice_items.conversion_factor IS
  'Base units per one entered unit. Version 1 rows retain legacy semantics; version 2 rows use canonical semantics.';
COMMENT ON COLUMN public.sales_invoice_items.conversion_version IS
  '1 = legacy conversion/COGS interpretation; 2 = canonical base-units-per-entered-unit and entered-unit cost.';
COMMENT ON COLUMN public.purchase_invoice_items.conversion_factor IS
  'Version 2: base units per one entered unit; version 1 retains the legacy factor interpretation.';
COMMENT ON COLUMN public.purchase_invoice_items.conversion_version IS
  '1 = legacy conversion; 2 = canonical base-units-per-entered-unit.';
COMMENT ON COLUMN public.inventory_transactions.unit_conversion_factor IS
  'For new version-2 movements: base units per one entered unit.';
