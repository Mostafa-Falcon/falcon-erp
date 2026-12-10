-- =============================================================
-- Falcon ERP — READ-ONLY DIAGNOSTIC
-- آمن للتنفيذ في Supabase SQL Editor: كل الجمل SELECT فقط.
-- لا INSERT / UPDATE / DELETE / DDL.
-- =============================================================

-- -------------------------------------------------------------
-- 1) المخزون
-- -------------------------------------------------------------
-- 1.1 أصناف رصيدها لا يطابق صافي الحركات
WITH mv AS (
  SELECT product_id, warehouse_id, SUM(COALESCE(base_quantity, quantity)) AS net_qty
  FROM public.inventory_transactions
  GROUP BY product_id, warehouse_id
)
SELECT p.sku, p.name, sl.warehouse_id,
       sl.quantity AS stored_qty,
       COALESCE(mv.net_qty, 0) AS net_movements,
       sl.quantity - COALESCE(mv.net_qty, 0) AS diff
FROM public.stock_levels sl
JOIN public.products p ON p.id = sl.product_id
LEFT JOIN mv ON mv.product_id = sl.product_id AND mv.warehouse_id = sl.warehouse_id
WHERE ABS(sl.quantity - COALESCE(mv.net_qty, 0)) > 0.001
ORDER BY ABS(sl.quantity - COALESCE(mv.net_qty, 0)) DESC;

-- 1.2 أرصدة سالبة
SELECT p.sku, p.name, sl.warehouse_id, sl.quantity
FROM public.stock_levels sl
JOIN public.products p ON p.id = sl.product_id
WHERE sl.quantity < 0
ORDER BY sl.quantity ASC;

-- 1.3 تكرار SKU (لازم كل صنف باركود مختلف)
SELECT sku, COUNT(*) AS products_count,
       string_agg(name, ' | ' ORDER BY name) AS names
FROM public.products
WHERE sku IS NOT NULL AND btrim(sku) <> ''
GROUP BY sku
HAVING COUNT(*) > 1
ORDER BY products_count DESC;

-- 1.4 حركات مخزون تشير لصنف غير موجود
SELECT t.id, t.product_id, t.transaction_type, t.quantity, t.created_at
FROM public.inventory_transactions t
LEFT JOIN public.products p ON p.id = t.product_id
WHERE p.id IS NULL
LIMIT 100;

-- -------------------------------------------------------------
-- 2) المبيعات والمشتريات
-- -------------------------------------------------------------
-- 2.1 فواتير مبيعات مكررة الرقم
SELECT invoice_number, COUNT(*) AS n
FROM public.sales_invoices
GROUP BY invoice_number
HAVING COUNT(*) > 1;

-- 2.2 فواتير مشتريات مكررة الرقم
SELECT system_invoice_number, COUNT(*) AS n
FROM public.purchase_invoices
GROUP BY system_invoice_number
HAVING COUNT(*) > 1;

-- 2.3 فواتير مبيعات نشطة بدون أصناف
SELECT i.invoice_number, i.total, i.created_at
FROM public.sales_invoices i
LEFT JOIN public.sales_invoice_items it ON it.invoice_id = i.id
WHERE it.id IS NULL AND i.is_deleted = false
ORDER BY i.created_at DESC;

-- 2.4 فواتير مشتريات نشطة بدون أصناف
SELECT i.system_invoice_number, i.total, i.created_at
FROM public.purchase_invoices i
LEFT JOIN public.purchase_invoice_items it ON it.invoice_id = i.id
WHERE it.id IS NULL AND i.is_deleted = false
ORDER BY i.created_at DESC;

-- 2.5 أصناف فواتير بلا فاتورة أب
SELECT 'sales' AS kind, it.id, it.invoice_id
FROM public.sales_invoice_items it
LEFT JOIN public.sales_invoices i ON i.id = it.invoice_id
WHERE i.id IS NULL
UNION ALL
SELECT 'purchase', it.id, it.invoice_id
FROM public.purchase_invoice_items it
LEFT JOIN public.purchase_invoices i ON i.id = it.invoice_id
WHERE i.id IS NULL;

-- 2.6 فواتير نشطة بلا حركات مخزون
SELECT 'sale' AS kind, i.invoice_number AS doc_no, i.total, i.created_at
FROM public.sales_invoices i
WHERE i.is_deleted = false AND i.status = 'completed'
  AND NOT EXISTS (
    SELECT 1 FROM public.inventory_transactions t
    WHERE t.reference_id = i.id AND t.reference_type = 'sale_invoice'
  )
UNION ALL
SELECT 'purchase', i.system_invoice_number, i.total, i.created_at
FROM public.purchase_invoices i
WHERE i.is_deleted = false AND i.status = 'completed'
  AND NOT EXISTS (
    SELECT 1 FROM public.inventory_transactions t
    WHERE t.reference_id = i.id AND t.reference_type = 'purchase_invoice'
  );

-- -------------------------------------------------------------
-- 3) المحاسبة
-- -------------------------------------------------------------
-- 3.1 قيود غير متوازنة
SELECT j.entry_no, j.description,
       SUM(l.debit) AS total_debit,
       SUM(l.credit) AS total_credit,
       SUM(l.debit) - SUM(l.credit) AS diff
FROM public.journal_entries j
JOIN public.journal_entry_lines l ON l.entry_id = j.id
GROUP BY j.id, j.entry_no, j.description
HAVING ABS(SUM(l.debit) - SUM(l.credit)) > 0.001;

-- 3.2 قيود بلا سطور
SELECT j.entry_no, j.description, j.total_amount, j.created_at
FROM public.journal_entries j
LEFT JOIN public.journal_entry_lines l ON l.entry_id = j.id
WHERE l.id IS NULL
ORDER BY j.created_at DESC;

-- 3.3 سطور قيد بلا قيد أب
SELECT l.id, l.entry_id, l.debit, l.credit
FROM public.journal_entry_lines l
LEFT JOIN public.journal_entries j ON j.id = l.entry_id
WHERE j.id IS NULL;

-- 3.4 أرصدة الحسابات مقابل القيود
SELECT a.code, a.name,
       a.current_balance AS stored_balance,
       COALESCE(SUM(l.debit - l.credit), 0) AS balance_from_lines,
       a.current_balance - COALESCE(SUM(l.debit - l.credit), 0) AS diff
FROM public.accounts a
LEFT JOIN public.journal_entry_lines l ON l.account_id = a.id
GROUP BY a.id, a.code, a.name, a.current_balance
HAVING ABS(a.current_balance - COALESCE(SUM(l.debit - l.credit), 0)) > 0.001
ORDER BY ABS(diff) DESC;

-- 3.5 فواتير نشطة بلا قيد محاسبي
SELECT 'sale' AS kind, i.invoice_number AS doc_no, i.total, i.created_at
FROM public.sales_invoices i
WHERE i.is_deleted = false
  AND NOT EXISTS (
    SELECT 1 FROM public.journal_entries j
    WHERE j.reference_type = 'sale_invoice' AND j.reference_id = i.id
  )
UNION ALL
SELECT 'purchase', i.system_invoice_number, i.total, i.created_at
FROM public.purchase_invoices i
WHERE i.is_deleted = false
  AND NOT EXISTS (
    SELECT 1 FROM public.journal_entries j
    WHERE j.reference_type = 'purchase_invoice' AND j.reference_id = i.id
  )
UNION ALL
SELECT 'expense', e.description, e.amount, e.created_at
FROM public.expenses e
WHERE e.is_deleted = false
  AND NOT EXISTS (
    SELECT 1 FROM public.journal_entries j
    WHERE j.reference_type = 'expense' AND j.reference_id = e.id
  );

-- 3.6 حركات مخزون أثرت بلا قيد محاسبي
SELECT DISTINCT t.reference_type, t.reference_id, t.transaction_type,
       COUNT(*) AS movements
FROM public.inventory_transactions t
WHERE t.reference_type IN ('purchase_invoice', 'sale_invoice', 'sale_return', 'purchase_return')
  AND NOT EXISTS (
    SELECT 1 FROM public.journal_entries j WHERE j.reference_id = t.reference_id
  )
GROUP BY t.reference_type, t.reference_id, t.transaction_type;

-- 3.7 أرصدة الخزائن
SELECT t.id, t.name, t.current_balance, t.is_active
FROM public.treasuries t
ORDER BY t.is_active DESC, t.name;

-- -------------------------------------------------------------
-- 4) المزامنة / سلامة الارتباطات
-- -------------------------------------------------------------
-- 4.1 حركات أطراف مكررة لنفس المرجع
SELECT contact_id, reference_type, reference_id,
       debit, credit, COUNT(*) AS n
FROM public.contact_transactions
GROUP BY contact_id, reference_type, reference_id, debit, credit
HAVING COUNT(*) > 1;

-- 4.2 سندات مكررة الرقم
SELECT voucher_no, COUNT(*) AS n
FROM public.financial_vouchers
GROUP BY voucher_no
HAVING COUNT(*) > 1;

-- 4.3 أرصدة الأطراف مقابل دفاترها
SELECT c.name, c.type, c.current_balance AS stored_balance,
       COALESCE(SUM(t.debit - t.credit), 0) AS ledger_balance,
       c.current_balance - COALESCE(SUM(t.debit - t.credit), 0) AS diff
FROM public.contacts c
LEFT JOIN public.contact_transactions t ON t.contact_id = c.id
GROUP BY c.id, c.name, c.type, c.current_balance
HAVING ABS(c.current_balance - COALESCE(SUM(t.debit - t.credit), 0)) > 0.001
ORDER BY ABS(diff) DESC;

-- 4.4 صفوف بلا org_id (غير مرتبطة بالمنشأة الصحيحة)
SELECT 'sales_invoices' AS tbl, COUNT(*) AS n FROM public.sales_invoices WHERE org_id IS NULL
UNION ALL SELECT 'purchase_invoices', COUNT(*) FROM public.purchase_invoices WHERE org_id IS NULL
UNION ALL SELECT 'journal_entries', COUNT(*) FROM public.journal_entries WHERE org_id IS NULL
UNION ALL SELECT 'inventory_transactions', COUNT(*) FROM public.inventory_transactions WHERE org_id IS NULL
UNION ALL SELECT 'stock_levels', COUNT(*) FROM public.stock_levels WHERE org_id IS NULL;

-- -------------------------------------------------------------
-- 5) سلامة قاعدة البيانات (Database integrity)
-- -------------------------------------------------------------
-- 5.1 الجداول وحالة RLS وعدد السياسات
SELECT t.tablename,
       t.rowsecurity AS rls_enabled,
       COUNT(p.policyname) AS policy_count
FROM pg_tables t
LEFT JOIN pg_policies p
  ON p.schemaname = t.schemaname AND p.tablename = t.tablename
WHERE t.schemaname = 'public'
GROUP BY t.tablename, t.rowsecurity
ORDER BY t.tablename;

-- 5.2 المفاتيح الأجنبية
SELECT conrelid::regclass AS table_name,
       conname AS constraint_name,
       pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE contype = 'f' AND connamespace = 'public'::regnamespace
ORDER BY 1, 2;

-- 5.3 القيود الفريدة (Unique)
SELECT conrelid::regclass AS table_name,
       conname AS constraint_name,
       pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE contype = 'u' AND connamespace = 'public'::regnamespace
ORDER BY 1, 2;

-- 5.4 Triggers
SELECT event_object_table AS table_name,
       trigger_name, action_timing, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
ORDER BY 1, 2;

-- 5.5 RPCs / Functions
SELECT routine_name, routine_type
FROM information_schema.routines
WHERE routine_schema = 'public'
ORDER BY routine_name;

-- =============================================================
-- END OF READ-ONLY DIAGNOSTIC
-- =============================================================
