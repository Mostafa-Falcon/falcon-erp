# مراجعة أمن قاعدة البيانات — Falcon ERP

## حدود المراجعة (مهم)
هذه المراجعة **ثابتة** من ملفات `supabase/migrations/*.sql` الموجودة في المشروع، وليست من `pg_catalog` في قاعدة البيانات الحية (لا يمكن الوصول إلى `information_schema` عبر PostgREST بصلاحية service role). لذلك تنبيهات إضافية مطلوبة قبل الاعتماد النهائي.

## 1) دوال تُمنح لـ `anon` (من الـ migrations)

| الدالة | الملف | التقييم |
|---|---|---|
| `falcon_authenticate_device(text,text)` | 09, 10 | ✅ مطلوبة — تسجيل الدخول دون جلسة |
| `logixa_update_organization_subscription(...)` | 11 | ⚠️ حساسة — تُمنح لـ anon أيضًا. تحتاج مراجعة |
| `falcon_adjust_stock(uuid,uuid,numeric,numeric,boolean)` | **22 (الأحدث)** | ❌ **خطيرة** — تُمنح لـ anon وتسمح بتعديل المخزون |
| `falcon_next_document_number(...)` | 16 | ⚠️ تُمنح لـ anon — الأفضل service-only |
| `falcon_ensure_chart_accounts(uuid)` | 16 | ⚠️ creates accounts — anon غير مبرر |
| `falcon_account_id(uuid,text)` | 16 | ⚠️ قراءة فقط لكنها تكشف بنية الحسابات |
| `falcon_create_sales_invoice(...)` | 16 (line 1079) | ❌ حساسة جدًا — إنشاء فاتورة مبيعات من anon |
| `falcon_sync_journal_entry(uuid,jsonb,jsonb)` | 16 | ❌ حساسة جدًا — كتابة قيود من anon |
| `falcon_reassign_offline_document_numbers(uuid)` | 16, 17 | ⚠️ تعديل أرقام مستندات |
| `falcon_reconcile_stock_ledger(uuid)` | 16 | ⚠️ تعديل أرصدة مخزون |
| `falcon_backfill_*` (21, 23, 24, 26) | عديدة | ❌ دوال صيانة محاسبية/mخزنية تُمنح لـ anon |
| `falcon_adjust_shift(...)` | 21, 26 | ⚠️ تعديل رصيد الورديّة من anon |

> ملاحظة: Migration 15 منحت `falcon_adjust_stock` وغيرها لـ `authenticated` فقط، لكن **Migration 22 أعادت منح `falcon_adjust_stock` لـ anon** — وهي الأحدث، فالوضع الحي هو anon.

## 2) SECURITY DEFINER و search_path

- معظم الدوال الحساسة تستخدم `set search_path = ''` (آمن) وتتحقق من `public.current_org_id()` internally — أمثلة: `falcon_adjust_stock` (22:25-28)، `falcon_sync_journal_entry` (16:1093)، `falcon_reconcile_stock_ledger` (16:1321)، `falcon_create_sales_invoice` (16:455-458).
- دوال أقدم تستخدم `security definer` مع `set search_path = public` (أقل أمانًا): `falcon_doc_seq_seed`, `falcon_next_document_number`, `falcon_ensure_chart_accounts`, `falcon_account_id` (16:81, 122, 218, 408). يفضّل تحويلها إلى `set search_path = ''` مع استدعاءات `public.` صريحة.
- `falcon_create_sales_invoice` تقرأ متغير `v_allow_negative` من `app_settings` داخل السيرفر ✅ — وهذا هو النموذج المطلوب لسياسة المخزون (لا يثق بـ `p_allow_negative` من العميل).

## 3) توصيات P0 (تُنفّذ بعد موافقتك)

1. **إلغاء anon عن كل دوال التعديل المالية/المخزنية** مع الإبقاء على `authenticated` (و`service_role` عند الحاجة):
   - `falcon_adjust_stock`, `falcon_adjust_shift`, `falcon_next_document_number`, `falcon_ensure_chart_accounts`, `falcon_account_id`, `falcon_create_sales_invoice`, `falcon_sync_journal_entry`, `falcon_reassign_offline_document_numbers`, `falcon_reconcile_stock_ledger`, وكل `falcon_backfill_*` و`falcon_repair_*`.
   - يُبقى anon فقط لـ `falcon_authenticate_device` و`logixa_register_user` إن وُجدت.
2. **Migration جديدة** `202612100000_27_revoke_anon_rpc.sql` بـ `revoke execute ... from public, anon;` ثم `grant execute ... to authenticated;` للدوال المطلوبة. لا نعتمد على سحب anon وحده لأن `EXECUTE` قد تكون موروثة من `PUBLIC`. **لم تُطبّق على السحابة.**
3. **اختبار بعد التطبيق:** مستخدم `authenticated` ما زال ينفّذ المبيعات/المشتريات/القيود؛ مستخدم `anon` لا يستطيع استدعاء دوال التعديل.
4. **تحويل `search_path = public` إلى `''`** في الدوال الأقدم مع تصريح `public.` لكل استدعاء.

## 4) ما لا يمكن الجزم به من الـ migrations وحدها

- حالة RLS الفعلية على كل جدول وسياسات `USING` / `WITH CHECK`.
- `REPLICA IDENTITY` للجداول التي تعتمد عليها أحداث DELETE في Realtime.
- أجسام الدوال كماهى موجودة في السحابة بعد أي تعديل يدوي.
- وجود triggers مكررة تعيد إنشاء حركات مخزون أو قيود.

**المطلوب لتأكيد ذلك:** تنفيذ `falcon_readonly_audit.sql` (الأقسام 3–5) في SQL Editor وإرسال النتائج.
