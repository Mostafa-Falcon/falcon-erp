-- Falcon ERP Migration 35: correct the SIGN of historical inventory valuations.
-- Code fix: StockMovementService / StockAdjustmentService / stock transfer
-- repository no longer use Math.abs(), so new outbound movements carry a
-- negative total_cost. This migration repairs only old rows where the signed
-- quantity is negative but the recorded cost is positive.
-- It does NOT touch journal entries, account balances or base_quantity.
-- Idempotent: rows with a negative cost are already corrected.

update public.inventory_transactions
   set total_cost = -abs(total_cost)
 where coalesce(quantity, 0) < 0
   and coalesce(total_cost, 0) > 0
   and transaction_type in ('sale', 'purchase_return', 'adjustment_out', 'damaged');

comment on column public.inventory_transactions.total_cost is
  'Signed entered-quantity valuation. Outbound movements are negative; do not ABS this column.';
