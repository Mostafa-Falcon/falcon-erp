# مراجعة أمن قاعدة البيانات الحية وMigration 27 — Falcon ERP

> **تصنيف هذا التقرير:**
> - الجرد والتحليل أعلاه **تم تنفيذه والتحقق منه** عبر قراءة جميع ملفات `supabase/migrations/*.sql` ومسارات الاستدعاء الفعلية في `src/`.
> - **يحتاج اتصال قاعدة بيانات:** استخراج `proacl`, `proowner`, `prosecdef`, `proconfig` الفعلية من `pg_proc` على الخادم الحي عبر SQL Editor لأن بيئة العمل المحلية بدون اتصال مباشر لـ PostgreSQL وممنوع تطبيق أي Migration على الإنتاج.
> - **ممنوع التنفيذ الآن:** تم إعداد [`migration_27_reviewed.sql`](file:///d:/projects/ERP_SYS/falcon-erp-master/migration_27_reviewed.sql) للمراجعة فقط، **ولم يُطبّق** على قاعدة البيانات الحية.

---

## 1. تحذير معماري حرج اكتُشف أثناء المراجعة (P0 — قد يكسر التشغيل إن طُبّقت Migration 27 كما هي!)

بمراجعة [`src/core/supabase/supabase_client.ts`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/core/supabase/supabase_client.ts) و[`src/modules/auth/auth_repository.ts`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/modules/auth/auth_repository.ts) و[`src/core/sync/reconciliation_coordinator.ts`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/core/sync/reconciliation_coordinator.ts) تبيّن الآتي:

1. **كاشير الـ PIN قد يعمل بصلاحية `anon` وليس `authenticated`:**
   - دالة `loginWithPin(pin)` تستدعي `establishAuthSession(data.user.email, cleanPin)` أي تحاول تسجيل دخول Supabase Auth باستخدام الـ PIN ككلمة مرور (`signInWithPassword`).
   - إذا كان للمستخدم كلمة مرور مختلفة في `auth.users` أو لم يكن مسجّلًا في `auth.users` أصلًا، يفشل `signInWithPassword` بصمت (`.catch(() => {})`)، ويستمر التطبيق في إرسال الطلبات بـ `anon key` + الترويسة السرية `x-falcon-org-token` التي تقرأها `public.current_org_id()`.
   - كذلك في حالة عدم اكتمال جلسة Supabase Auth، تعمل دوال المزامنة (`falcon_adjust_stock`, `falcon_create_sales_invoice`, `falcon_next_document_number`, `falcon_sync_journal_entry`) و`ReconciliationCoordinator` (`falcon_reassign_offline_document_numbers`, `falcon_reconcile_stock_ledger`, `falcon_backfill_*`) تحت دور PostgreSQL `anon`!

2. **ثغرتان خطيرتان فعلًا في الدوال الحالية (يجب إصلاحهما فورًا سواء بـ `authenticated` أو مع `x-falcon-org-token`):**
   - **ثغرة (A) حرجة جدًا — `public.logixa_update_organization_subscription(uuid, text, timestamptz)`:**
     دالة `SECURITY DEFINER` ممنوحة لـ `service_role, authenticated, anon` (Migration 11) وتعدّل `subscription_tier` و`subscription_expires_at` لأي `p_org_id` دون أي تحقق من صلاحية المستخدم أو `current_org_id()`! أي مستخدم (أو أي طلب `anon`) يستطيع ترقية أي مؤسسة إلى `vip_gold` مجانًا. يجب قصرها على **`service_role` فقط**!
   - **ثغرة (B) حرجة جدًا — `public.falcon_claim_organization(uuid)` و`public.falcon_enable_rls(text)`:**
     - `falcon_claim_organization(o_id uuid)` دالة `SECURITY DEFINER` تحدّث `public.users.org_id = o_id where id = auth.uid()` دون التحقق من وجود `transport_token` أو أي تفويض، ولم يُسحب منها `PUBLIC` الافتراضي! أي مستخدم مسجّل يستطيع ربط حسابه بأي مؤسسة أخرى. يجب سحبها من `PUBLIC, anon, authenticated` (أو تقييدها بـ `service_role` فقط).
     - `falcon_enable_rls(p_table text)` دالة DDL بصلاحية `SECURITY DEFINER` ولم يُسحب منها `PUBLIC` — يجب قصرها على `service_role` فقط.
   - **ثغرة (C) حرجة — `public.falcon_adjust_stock` (Migration 22) و`public.falcon_adjust_shift` (Migration 26):**
     - في Migration 22، أضافت الدالة fallback خطير: `if v_org is null then select org_id into v_org from public.warehouses where id = p_warehouse_id; end if;`! هذا يعني أن أي مستدعٍ بلا `current_org_id()` (بما فيه `anon` بدون `x-falcon-org-token`) يستطيع تعديل مخزون أي مستودع بمجرد معرفة `warehouse_id`!
     - نفس النمط في `falcon_adjust_shift` (Migration 26): `else select * into v_row from public.cashier_shifts where id = p_shift_id for update;` عندما يكون `v_org is null`!

3. **دوال ناقصة في Migration 27 الأصلية:**
   `202612100000_27_revoke_anon_rpc.sql` أغفلت الدوال الآتية الموجودة في Migrations:
   - `public.falcon_adjust_batch(uuid, numeric, boolean)` (Migration 15)
   - `public.falcon_adjust_treasury(uuid, numeric)` (Migration 15)
   - `public.falcon_adjust_contact(uuid, numeric)` (Migration 15)
   - `public.falcon_adjust_account(uuid, numeric)` (Migration 15)
   - `public.falcon_doc_seq_seed(uuid, text)` (Migration 16)
   - `public.falcon_register_organization(uuid, text, text, text)` (Migration 05 — يستدعيها `/register` قبل تسجيل الدخول)
   - `public.falcon_claim_organization(uuid)` (Migration 05)
   - `public.falcon_enable_rls(text)` (Migration 05)
   - `public.fn_employee_leave_remaining(uuid, integer)` (Migration 07)
   - `public.sync_auth_user_status_to_public()` / `enforce_*` / `check_stock_transfer_items` / `update_timestamp_column` (دوال Trigger — يجب ألا تُستدعى عبر RPC من `PUBLIC`/`anon`/`authenticated`).

---

## 2. جدول فحص الدوال الكامل (من Migrations 01–26)

> ملاحظة: العمود `المالك / ACL الحالية (الحية)` يحتاج التحقق المباشر على قاعدة البيانات عبر الاستعلام في القسم 3؛ القيم المذكورة هي الموروثة/المعلنة في ملفات Migrations.

| الدالة والتوقيع الفعلي | المصدر | SECURITY DEFINER | `search_path` الحالي | ACL المتوقعة من Migrations | ACL المقترحة في `migration_27_reviewed.sql` | سبب التغيير واختبار ما بعد التطبيق |
|---|---|---|---|---|---|---|
| `public.falcon_authenticate_device(text, text)` | 10:15 | `SECURITY DEFINER` | `public, auth, extensions` | `PUBLIC` + `anon, authenticated, service_role` | `anon, authenticated, service_role` (سحب `PUBLIC` فقط إن رُغب، أو الإبقاء) | مطلوبة لتسجيل الدخول قبل الجلسة. **اختبار:** تسجيل دخول بـ PIN/Email ينجح من `anon`. |
| `public.falcon_register_organization(uuid, text, text, text)` | 05:587 | `SECURITY DEFINER` | `public` (**يفضل `''`**) | `PUBLIC` (افتراضي) | `anon, authenticated, service_role` (مع تحصين `search_path = ''`) | مستدعاة من صفحة `/register` قبل وجود JWT. **اختبار:** إنشاء مؤسسة جديدة ينجح. |
| `public.falcon_claim_organization(uuid)` | 05:608 | `SECURITY DEFINER` | `public` | `PUBLIC` (افتراضي) | **`service_role` فقط** (سحب `PUBLIC, anon, authenticated`) | ثغرة خطيرة: تسمح لأي `auth.uid()` بربط نفسه بأي `org_id` دون تحقق. **اختبار:** استدعاء من `authenticated` يرفض بـ permission denied. |
| `public.falcon_enable_rls(text)` | 05:358 | `SECURITY DEFINER` | `public` | `PUBLIC` (افتراضي) | **`service_role` فقط** (سحب `PUBLIC, anon, authenticated`) | دالة DDL إدارية لا يصح إتاحتها للعملاء. |
| `public.logixa_update_organization_subscription(uuid, text, timestamptz)` | 11:25 | `SECURITY DEFINER` | `public` | `PUBLIC` + `service_role, authenticated, anon` | **`service_role` فقط** (سحب `PUBLIC, anon, authenticated`) | ثغرة ترقية اشتراك ذاتية لأي مؤسسة! **اختبار:** استدعاء من `anon`/`authenticated` يُرفض، ومن `service_role` (Logixa) ينجح. |
| `public.current_org_id()` | 05:91 | `SECURITY DEFINER` | `public` | `PUBLIC` (افتراضي) | الإبقاء على `anon, authenticated, service_role` (لا تسحبها!) | تستخدمها جميع سياسات RLS والدوال، لا تعرّض بيانات حساسة بنفسها. |
| `public.request_transport_token()` | 05:76 | `INVOKER` | غير محدد | `PUBLIC` (افتراضي) | الإبقاء لـ `anon, authenticated, service_role` | تقرأ ترويسة `x-falcon-org-token` فقط. |
| `public.falcon_adjust_stock(uuid, uuid, numeric, numeric, boolean)` | 22:17 | `INVOKER` | `''` | `PUBLIC` (من 15/22؟) + `authenticated, anon` | **الخيار الآمن المشروط** (انظر القسم 4): `authenticated, service_role` (أو إزالة `v_org is null` fallback قبل أي منح!) | Migration 22 أضافت fallback عند `v_org is null`؛ بدون JWT لكاشير PIN سيتعطل البيع إن سُحبت `anon` دون حل جلسة الكاشير. |
| `public.falcon_adjust_batch(uuid, numeric, boolean)` | 15:89 | `INVOKER` | `''` | `PUBLIC` + `authenticated` | `authenticated, service_role` | تعديل رصيد تشغيلة؛ لم تُذكر في 27 الأصلية. |
| `public.falcon_adjust_treasury(uuid, numeric)` | 15:140 | `INVOKER` | `''` | `PUBLIC` + `authenticated` | `authenticated, service_role` | تعديل رصيد خزينة؛ لم تُذكر في 27 الأصلية. |
| `public.falcon_adjust_contact(uuid, numeric)` | 15:182 | `INVOKER` | `''` | `PUBLIC` + `authenticated` | `authenticated, service_role` | تعديل رصيد عميل/مورد؛ لم تُذكر في 27 الأصلية. |
| `public.falcon_adjust_account(uuid, numeric)` | 15:224 | `INVOKER` | `''` | `PUBLIC` + `authenticated` | `authenticated, service_role` | تعديل رصيد حساب؛ لم تُذكر في 27 الأصلية. |
| `public.falcon_adjust_shift(uuid, numeric, numeric, numeric, numeric)` | 26:10 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` + إزالة `else` عند `v_org is null` | في Migration 26 يوجد فرع `else` بلا تحقق `org_id` عند غياب `v_org`. |
| `public.falcon_doc_seq_seed(uuid, text)` | 16:77 | `SECURITY DEFINER` | `public` (**يفضل `''`**) | `PUBLIC` (افتراضي) | **`service_role` / داخلي فقط** (تُستدعى من `falcon_next_document_number`) | دالة مساعدة داخلية لقراءة أقصى رقم مستند. |
| `public.falcon_next_document_number(uuid, text, text, integer)` | 16:114 | `SECURITY DEFINER` | `public` (**يفضل `''`**) | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` (مطلوب لكاشير متصل) | تتحقق من `p_org_id is distinct from current_org_id()`. |
| `public.falcon_ensure_chart_accounts(uuid)` | 16:214 | `SECURITY DEFINER` | `public` (**يفضل `''`**) | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` | تتحقق من `current_org_id()` داخليًا. |
| `public.falcon_account_id(uuid, text)` | 16:404 | `SECURITY DEFINER` | `public` (**يفضل `''`**) | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` | تنشئ شجرة الحسابات إن غابت؛ لا مبرر لإتاحتها لـ `anon`. |
| `public.falcon_create_sales_invoice(uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, text, numeric, numeric, numeric, numeric, numeric, text, jsonb)` | 16:435 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` (بشرط ضمان JWT لكل كاشير!) | دالة إنشاء فاتورة مبيعات وخصم المخزون والقيود. |
| `public.falcon_sync_journal_entry(uuid, jsonb, jsonb)` | 16:1087 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` | ترحيل قيود المزامنة الأوفلاين. |
| `public.falcon_reassign_offline_document_numbers(uuid)` | 17:5 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` | يستدعيها `ReconciliationCoordinator` من المتصفح عند عودة الاتصال. |
| `public.falcon_reconcile_stock_ledger(uuid)` | 16:1318 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` | يستدعيها `ReconciliationCoordinator`؛ تتحقق من `current_org_id()`. |
| `public.falcon_backfill_sales_journal(uuid)` | 24:9 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `service_role` فقط (أو `authenticated` مع إبقائها داخل `missing_sales_journals`) | دالة إصلاح لمرة واحدة على فاتورة محددة. |
| `public.falcon_backfill_missing_sales_journals(uuid)` | 24:114 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` (مطلوب لـ `ReconciliationCoordinator`) | تتحقق من `p_org_id = current_org_id()`. |
| `public.falcon_backfill_purchase_journal(uuid)` | 23:19 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `service_role` فقط | دالة صيانة لفاتورة واحدة. |
| `public.falcon_backfill_missing_purchase_journals(uuid)` | 23:81 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` (مطلوب لـ `ReconciliationCoordinator`) | تتحقق من `p_org_id = current_org_id()`. |
| `public.falcon_backfill_sales_return_journal(uuid)` | 23:102 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `service_role` فقط | دالة صيانة لمرتجع واحد. |
| `public.falcon_backfill_missing_sales_return_journals(uuid)` | 23:140 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` (مطلوب لـ `ReconciliationCoordinator`) | تتحقق من `p_org_id = current_org_id()`. |
| `public.falcon_backfill_shift_totals(uuid)` | 21:283 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | `authenticated, service_role` (مطلوب لـ `ReconciliationCoordinator`) | تتحقق من `p_org_id = current_org_id()`. |
| `public.falcon_repair_missing_journal_lines(uuid)` | 23:164 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | **`service_role` فقط** | دالة صيانة بيانات غير مستدعاة من الواجهة؛ تراجع داخلها `current_org_id()` أم لا — تُحصر في `service_role`. |
| `public.falcon_normalize_journal_totals(uuid)` | 23:242 | `INVOKER` | `''` | `PUBLIC` + `authenticated, anon` | **`service_role` فقط** | دالة صيانة بيانات غير مستدعاة من الواجهة — تُحصر في `service_role`. |
| `public.fn_employee_leave_remaining(uuid, integer)` | 07:62 | `SECURITY DEFINER` | `public` | `PUBLIC` + `authenticated` | `authenticated, service_role` (سحب `PUBLIC, anon` + فحص `org_id`!) | تقرأ إجازات أي موظف إذا استُدعيت بمعرف عشوائي دون فحص `org_id`! |
| دوال Triggers (`update_timestamp_column`, `check_stock_transfer_items`, `enforce_balanced_journal`, `falcon_validate_journal_balance_statement`, `enforce_employee_department_org`, `sync_auth_user_status_to_public`) | متعدد | مختلط | مختلط | `PUBLIC` (افتراضي) | سحب `EXECUTE` من `PUBLIC, anon, authenticated` (تعمل تلقائيًا في سياق Trigger دون الحاجة لـ EXECUTE مباشر عبر RPC) | منع استدعاء دوال الـ Trigger أو كشفها عبر PostgREST. |

---

## 3. استعلام التحقق الحي المطلوب تنفيذه في Supabase SQL Editor (Read-Only)

**يحتاج اتصال قاعدة بيانات:** نفّذ الاستعلام التالي في SQL Editor وأرفق نتيجته قبل تطبيق أي Migration:

```sql
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS identity_args,
  pg_get_userbyid(p.proowner) AS owner_name,
  p.prosecdef AS is_security_definer,
  p.proconfig AS function_config,
  p.proacl AS acl_raw
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
ORDER BY p.proname, identity_args;
```

ولفحص RLS و`REPLICA IDENTITY` للجداول (خاصة الجداول التابعة لـ Realtime):
```sql
SELECT c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       CASE c.relreplident
         WHEN 'd' THEN 'default (pk only)'
         WHEN 'n' THEN 'nothing'
         WHEN 'f' THEN 'full'
         WHEN 'i' THEN 'index'
       END AS replica_identity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY c.relname;
```

---

## 4. خطة التطبيق الآمن (لا تُنفّذ قبل استيفاء الشرط 1)

1. **الشرط المسبق الإلزامي قبل سحب `anon` عن دوال التشغيل (`falcon_create_sales_invoice`, `falcon_adjust_stock`, إلخ):**
   ضمان أن كل دخول — بما فيه `loginWithPin` للكاشير — يحصل على Supabase Auth JWT فعلي (`role = authenticated`) عبر Endpoint خادمي (أو تحويل مصادقة الكاشير لإصدار جلسة `authenticated`)، وإلا سيفشل الكاشير الذي دخل بالـ PIN بمجرد سحب `anon`.
2. **في [`migration_27_reviewed.sql`](file:///d:/projects/ERP_SYS/falcon-erp-master/migration_27_reviewed.sql):**
   - إزالة `if v_org is null` من `falcon_adjust_stock` و`falcon_adjust_shift` حتى لا يسمح أي غياب لـ `current_org_id()` بتعديل مخزون أو وردية عشوائية.
   - قصر `logixa_update_organization_subscription` و`falcon_claim_organization` و`falcon_enable_rls` ودوال الـ repair/single-doc backfill على `service_role` فورًا (**آمن للتطبيق فورًا حتى قبل تعديل `loginWithPin`** لأن التطبيق لا يستدعيها من المتصفح!).
   - تحصين `search_path = ''` في `falcon_doc_seq_seed`, `falcon_next_document_number`, `falcon_ensure_chart_accounts`, `falcon_account_id`, `falcon_register_organization`, `fn_employee_leave_remaining`.

## 5. اختبارات ما بعد التطبيق المقترحة

1. طلب `POST /rest/v1/rpc/logixa_update_organization_subscription` بمفتاح `anon` أو JWT مستخدم `authenticated` عادي ← يجب أن يرجع `401/403 (permission denied)`.
2. طلب `POST /rest/v1/rpc/falcon_claim_organization` بمستخدم `authenticated` ← يجب أن يرفض.
3. تسجيل دخول مستخدم جديد عبر `/register` (`falcon_register_organization`) وتسجيل دخول كاشير (`falcon_authenticate_device`) ← يجب أن ينجحا.
4. إصدار فاتورة مبيعات وتعديل مخزون ومصالحة أرصدة من مستخدم `authenticated` ← يجب أن ينجحا بالكامل.
5. طلب `falcon_adjust_stock` بدون `x-falcon-org-token` وبدون JWT ← يجب أن يرجع `NO_ORG` أو `permission denied`.
