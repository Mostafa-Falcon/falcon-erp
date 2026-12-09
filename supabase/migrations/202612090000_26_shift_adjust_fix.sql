-- =============================================================
-- 202612090000_26_shift_adjust_fix.sql
-- إصلاح falcon_adjust_shift: كانت الدالة تكتب updated_at على جدول
-- cashier_shifts الذي لا يحتوي على هذا العمود، فيفشل كل استدعاء بخطأ:
--   column "updated_at" of relation "cashier_shifts" does not exist
-- الدالة تُعاد تعريفها بدون تحديث العمود (العدّادات تُزامَن بقيم مطلقة
-- من التطبيق، وهذه الدالة تُبقى للتوافق مع أي عميل قد يستدعيها).
-- =============================================================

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

  if v_org is not null then
    select * into v_row
      from public.cashier_shifts
     where id = p_shift_id and org_id = v_org
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'code', 'SHIFT_NOT_FOUND');
    end if;
  else
    select * into v_row from public.cashier_shifts where id = p_shift_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'code', 'SHIFT_NOT_FOUND');
    end if;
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
   where id = p_shift_id;

  return jsonb_build_object('ok', true, 'total_sales_cash', v_cash);
end;
$$;

grant execute on function public.falcon_adjust_shift(uuid, numeric, numeric, numeric, numeric) to authenticated, anon;
