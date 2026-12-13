# تصميم RPC تعديل فاتورة المشتريات (`falcon_update_purchase_invoice`) — Falcon ERP

> **الحالة:** تصميم معماري فقط (**لم يُنفّذ** — ممنوع كتابة RPC أو Migration قبل مراجعة خريطة الآثار وإغلاق Telemetry ومراجعة أمن قاعدة البيانات).

---

## 1. العيوب المكتشفة في التنفيذ المحلي الحالي (`src/modules/purchases/purchases_repository.ts`)

بمراجعة `PurchasesRepository.updatePurchaseInvoiceFull()` (الأسطر 503–745) تبيّن وجود أربع مشكلات حرجة يهدف الـ RPC السيرفري إلى حلها جذريًا:
1. **تضاعف سندات الصرف (`financial_vouchers`):** السطر 707 يُنشئ سند صرف جديدًا للمبلغ المدفوع الجديد دون عكس أو إلغاء سند الصرف القديم المرتبط بالفاتورة (`reference_no = system_invoice_number`)، مما يشوه رصيد الوردية وتقارير الخزينة.
2. **غياب الذرية الكاملة:** تُنفذ `purchase_invoices/items/stock/treasury/contacts` داخل `db.transaction`، بينما تُنفذ `registerVoucherOnly` (السطر 707) و`AccountingRepository.postPurchaseInvoice` (السطر 725) **خارج** الـ Transaction! إذا فشل القيد أو السند تبقى الفاتورة والمخزون معدّلين بلا قيد أو بسند ناقص.
3. **غياب قفل التنافس (`expected_revision` / `revision`):** تعديل جهازين لنفس الفاتورة متزامنًا يؤدي إلى عكس مزدوج وتضارب مخزون ومالية.
4. **غياب Idempotency (`operation_id`):** إعادة إرسال نفس التعديل بعد انقطاع شبكة قد تكرر الحركات.

---

## 2. توقيع الدالة المقترحة وعقد الاستجابة

```sql
CREATE OR REPLACE FUNCTION public.falcon_update_purchase_invoice(
  p_invoice_id        uuid,
  p_org_id            uuid,
  p_expected_revision integer,
  p_operation_id      uuid,
  p_payload           jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER -- أو INVOKER مع RLS؛ يفضّل INVOKER + set search_path = '' مع صلاحية authenticated بعد حل JWT الكاشير
SET search_path = ''
```

### هيكل `p_payload`
- `supplier_id`: `uuid`
- `warehouse_id`: `uuid`
- `treasury_id`: `uuid | null`
- `shift_id`: `uuid | null` (يُتحقق أنه يتبع `p_org_id` و`treasury_id` إن وُجد)
- `invoice_number`: `text` (رقم فاتورة المورد)
- `invoice_date`: `timestamptz`
- `payment_type`: `'cash' | 'credit' | 'partial'`
- `paid_amount`: `numeric` (يُجبر إلى `final_total` عند `cash`)
- `discount_amount`: `numeric`
- `discount_percent`: `numeric`
- `notes`: `text | null`
- `items`: مصفوفة `[{ id?, product_id, batch_number?, expiry_date?, unit_id, conversion_factor, quantity, unit_cost, sale_price?, tax_rate? }]`

> **قاعدة أمنية:** لا يُمرر `p_allow_negative` من العميل أبدًا؛ تُقرأ سياسة المخزون (`negative_stock_policy` / `allow_negative_stock`) من `public.app_settings` داخل السيرفر.

### عقد الاستجابة (`jsonb`)
- **نجاح (أو إعادة محاولة لنفس `operation_id`):**
  ```json
  {
    "ok": true,
    "code": "OK",
    "idempotent_replay": false,
    "operation_id": "<uuid>",
    "invoice_id": "<uuid>",
    "revision": 4,
    "invoice": { "...": "..." },
    "items": [ "..." ]
  }
  ```
- **فشل تعارض نسخة (`REVISION_CONFLICT`):**
  ```json
  {
    "ok": false,
    "code": "REVISION_CONFLICT",
    "expected_revision": 3,
    "actual_revision": 4
  }
  ```
- **رموز رفض أخرى صريحة:** `NO_ORG`, `FORBIDDEN`, `NOT_FOUND`, `INVOICE_CANCELLED`, `HAS_LINKED_RETURNS`, `EMPTY_ITEMS`, `INSUFFICIENT_STOCK_ON_REVERSAL`, `SHIFT_CLOSED_OR_MISMATCH`. (أي خطأ SQL لاحق يُنفّذ `ROLLBACK` كاملًا للمعاملة تلقائيًا).

---

## 3. المتطلبات البنيوية المسبقة على الجداول (قبل كتابة Migration)

1. عمود `revision integer NOT NULL DEFAULT 1` على `public.purchase_invoices`.
2. جدول سجل العمليات `public.operation_log`:
   ```sql
   CREATE TABLE public.operation_log (
     id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
     operation_id  uuid NOT NULL,
     op_type       text NOT NULL,
     entity_table  text NOT NULL,
     entity_id     uuid NOT NULL,
     actor_user_id uuid,
     result_json   jsonb NOT NULL,
     created_at    timestamptz NOT NULL DEFAULT now(),
     UNIQUE (org_id, operation_id)
   );
   ```
   (يدعم Idempotency على مستوى العملية التجارية وليس على مستوى صفّ فردي).
3. وجود قيد أو فهرس فريد (`org_id, operation_id`) في `operation_log`، وفهرسة `financial_vouchers(org_id, reference_no)` أو إضافة `reference_type, reference_id` لربط السند بالفاتورة بدقة بدل الاعتماد على النص فقط.

---

## 4. ترتيب التنفيذ الذرّي داخل المعاملة (`BEGIN ... COMMIT / ROLLBACK`)

1. **التحقق من الهوية والمؤسسة (`org` / `user`):**
   - `v_org := public.current_org_id();`
   - رفض فوري إذا `v_org IS NULL` (`NO_ORG`) أو `p_org_id IS DISTINCT FROM v_org` (`FORBIDDEN`).
   - التحقق من `auth.uid()` (أو المستخدم المصرّح له في `public.users` ضمن `v_org` مع `is_active = true`).
2. **فحص Idempotency أولًا (`operation_log`):**
   - `SELECT result_json INTO v_cached FROM public.operation_log WHERE org_id = v_org AND operation_id = p_operation_id;`
   - إذا وُجد، إرجاع `v_cached || '{"idempotent_replay": true}'::jsonb` فورًا حتى لو تغيّر `revision` لاحقًا!
3. **قفل رأس الفاتورة والتحقق من الحالة والمرتجعات:**
   - `SELECT * INTO v_old FROM public.purchase_invoices WHERE id = p_invoice_id AND org_id = v_org FOR UPDATE;`
   - التحقق: موجودة، غير محذوفة (`is_deleted = false AND status <> 'cancelled'`)، ولا توجد `purchase_returns` نشطة (`original_invoice_id = p_invoice_id AND is_deleted = false`).
4. **فحص `expected_revision` (بعد Idempotency):**
   - `IF v_old.revision IS DISTINCT FROM p_expected_revision THEN RETURN REVISION_CONFLICT; END IF;`
5. **قراءة سياسة المخزون من `app_settings`:**
   - قراءة `negative_stock_policy` للمؤسسة (`'forbid'` كقيمة افتراضية).
6. **عكس الأثر القديم بالكامل (Reversal):**
   - **المخزون والتشغيلات:** لكل سطر في `purchase_invoice_items` القديمة (أو لحركات `inventory_transactions` المرتبطة بـ `reference_type = 'purchase_invoice' AND reference_id = p_invoice_id` وغير معكوسة):
     - قفل صف `stock_levels` (`FOR UPDATE`) وخصم `base_quantity` القديمة؛ إذا كانت السياسة تمنع السالب وأصبح الرصيد `< 0` ← رفض صريح + `ROLLBACK` كامل.
     - قفل صف `product_batches` المرتبط (`FOR UPDATE`) وعكس الكمية.
     - إدراج حركة عكس في `inventory_transactions` (`transaction_type = 'purchase_return'` أو `'purchase_edit_reversal'`).
   - **سندات الصرف والوردية والخزينة:**
     - قفل السندات المرتبطة بالفاتورة (`is_reversed = false`) وتعليمها `is_reversed = true` + إدراج سند عكس.
     - إذا كان `v_old.paid_amount > 0 AND v_old.treasury_id IS NOT NULL`: قفل الخزينة (`FOR UPDATE`) وإضافة `+v_old.paid_amount`.
     - تحديث أثر الوردية المرتبطة بالسند القديم إن وجدت.
   - **حساب المورد (`contacts` + `contact_transactions`):**
     - إذا كان `v_old.remaining_amount > 0`: قفل المورد (`FOR UPDATE`) وإدراج حركة `debit = v_old.remaining_amount` وتحديث `contacts.current_balance`.
   - **القيد المحاسبي القديم:**
     - قفل القيد النشط (`journal_entries` حيث `reference_type = 'purchase_invoice' AND reference_id = p_invoice_id AND is_reversed = false`)، تعليمه `is_reversed = true`، وإنشاء قيد عكسي متوازن كامل السطور في جملة `INSERT` واحدة مع تحديث أرصدة `accounts`.
7. **استبدال البنود وتحديث الرأس:**
   - `DELETE FROM public.purchase_invoice_items WHERE invoice_id = p_invoice_id;`
   - حساب المجاميع الجديدة (`subtotal`, `discount`, `tax`, `total`, `paid`, `remaining`) داخل السيرفر من `p_payload.items` (عدم الثقة بمجاميع جاهزة دون إعادة احتساب).
   - `UPDATE public.purchase_invoices SET ..., revision = revision + 1, updated_at = now() WHERE id = p_invoice_id;`
   - `INSERT INTO public.purchase_invoice_items (...)` للبنود الجديدة.
8. **تطبيق الأثر الجديد بالكامل بنفس الترتيب:**
   - **المخزون والتشغيلات:** Upsert/Lock `stock_levels` + `product_batches` + إدراج حركات `inventory_transactions` الجديدة (`transaction_type = 'purchase'`).
   - **الخزينة وسند الصرف والوردية:** إذا `v_new_paid > 0`: خصم من الخزينة (`FOR UPDATE`)، إنشاء سند صرف واحد (`financial_vouchers`) مرتبط بالوردية المفتوحة إن وجدت، وتحديث متوقع الوردية.
   - **حساب المورد:** إذا `v_new_remaining > 0`: إدراج حركة `credit = v_new_remaining` وتحديث `contacts.current_balance`.
   - **القيد المحاسبي الجديد:** إدراج `journal_entries` + كافة `journal_entry_lines` في جملة واحدة متوازنة (المشتريات/المخزون + الضريبة مقابل الخزينة + ذمة الموردين) وتحديث أرصدة `accounts`.
9. **تثبيت `operation_log` وإرجاع النتيجة:**
   - `INSERT INTO public.operation_log (org_id, operation_id, op_type, entity_table, entity_id, actor_user_id, result_json) ...`
   - أي استثناء في أي خطوة يُطلق `ROLLBACK` تلقائي لكل الجداول الثمانية!

---

## 5. خريطة الآثار الشاملة (Impact Matrix)

| العنصر | الأثر القديم | آلية العكس | الأثر الجديد | ضمان Idempotency / الذرية |
|---|---|---|---|---|
| `purchase_invoices` | قيم الرأس القديمة + `revision = r` | تحديث داخل نفس قفل `FOR UPDATE` | قيم الرأس المحسوبة سيرفريًا + `revision = r + 1` | محمي بـ `expected_revision` بعد `operation_log` |
| `purchase_invoice_items` | صفوف قديمة | `DELETE` صريح داخل RPC (يمنع بقاء بنود قديمة) | `INSERT` البنود الجديدة فقط | ذرّي؛ لا تكرار بنود في السحابة |
| `stock_levels` | كميات مضافة قديمًا | خصم `base_quantity` (مع فحص سياسة السالب) | إضافة `base_quantity` الجديدة | قفل صف `FOR UPDATE` يمنع السباق |
| `product_batches` | كميات مضافة للتشغيلة | خصم من نفس التشغيلة القديمة | إضافة/إنشاء تشغيلة جديدة | قفل صف `FOR UPDATE` |
| `inventory_transactions` | حركات `purchase` القديمة | إدراج حركات عكس مرجعية | إدراج حركات `purchase` الجديدة | مرجع `reference_id` + `operation_id` |
| `financial_vouchers` | سند الصرف القديم | `is_reversed = true` + سند عكس | سند صرف جديد وحيد إذا `paid > 0` | يعالج عيب تضاعف السندات الحالي |
| `treasuries` | خصم `old.paid_amount` | إرجاع `+old.paid_amount` (`FOR UPDATE`) | خصم `-new.paid_amount` (`FOR UPDATE`) | معاملة واحدة؛ لا فرق رصيد |
| `cashier_shifts` | أثر السند القديم على المتوقع | عكس أثر السند القديم | تطبيق أثر السند الجديد على الوردية المفتوحة | يضمن تطابق إقفال الوردية |
| `contacts` & `contact_transactions` | دائن `old.remaining_amount` | قيد `debit = old.remaining_amount` | قيد `credit = new.remaining_amount` | رصيد المورد يطابق دفتره دائمًا |
| `journal_entries` & `lines` & `accounts` | القيد القديم | `is_reversed = true` + قيد عكس متوازن | قيد جديد متوازن في statement واحد | لا تعديل بلا قيد محاسبي |
| `operation_log` | — | — | `INSERT` بـ `UNIQUE (org_id, operation_id)` | إعادة المحاولة تُرجع النتيجة المحفوظة |

---

## 6. بنود غير مفعّلة في هذا التصميم

- **لم ينفذ:** كتابة دالة SQL أو Migration أو تعديل `PurchasesRepository` حتى مراجعة هذا المستند واعتماد Telemetry وأمن قاعدة البيانات.
- **مؤجل لمرحلة منفصلة:** تفعيل `unallocated_quantity` وسياسة المخزون السالب الكاملة عبر الواجهة.
- **يحتاج اتصال قاعدة بيانات + جهازين حقيقيين:** اختبار تعديل متنافس لنفس الفاتورة `PUR-*` بين جهازين للتحقق من رفض الثاني بـ `REVISION_CONFLICT`.
