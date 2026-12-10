# تصميم مزامنة الجداول التابعة طويل الأمد — Falcon ERP

> **الحالة:** تصميم معماري فقط (**لم يُنفّذ** — بانتظار المراجعة قبل كتابة أي Migration أو تعديل على الجداول الحية).

## 1. توصيف المشكلة الحالية (لماذا لا تكفي نافذة الـ 5 دقائق)

في `src/core/sync/pull_sync_service.ts` حاليًا:
- الجداول التابعة (`sales_invoice_items`, `purchase_invoice_items`, `stock_transfer_items`, `stocktake_items`, `journal_entry_lines`, `quotation_items`, `purchase_order_items`) تُسحب عبر جلب قائمة الآباء المعدّلين + نافذة `CHILD_LOOKBACK_MS = 5 دقائق` بحد أقصى `500` أب وبترتيب `id`.
- هذا التصميم الحالي **لا يضمن** صحة المزامنة في الحالات الآتية:
  1. تعديل أو حذف بند قديم في فاتورة أو قيد أقدم من 5 دقائق دون تعديل عمود التاريخ في الأب.
  2. تجاوز عدد الآباء 500 سجل ضمن النافذة.
  3. الاعتماد على `updated_at` وحده في الآباء أو الأبناء: معاملات PostgreSQL قد تبدأ قبل تقدّم المؤشر وتُعتمد (`COMMIT`) بعده بختم زمني أقدم من المؤشر.
  4. انقطاع Realtime أو الجهاز لفترة أطول من نافذة الـ 5 دقائق.
  5. الحذف (DELETE) خارج نافذة الـ 500 أب أو أثناء عدم الاتصال لا يترك Tombstone، فلا يُلتقط تلقائيًا عند استئناف المزامنة.

---

## 2. التصميم المعتمد: Change Log مركزي مع Cursor رتيب (Monotonic Cursor + Tombstones)

بدل الاعتماد على `updated_at` وحده أو نافذة lookback، نعتمد **سجل تغييرات مركزي (`sync_change_log`)** داخل PostgreSQL بترتيب تسلسلي رتيب (`seq bigint`), مع دعم **Tombstones** صريحة لعمليات الحذف وعزل صارم بـ `org_id`.

### 2.1 جدول السجل المركزي `public.sync_change_log`

```sql
CREATE TABLE public.sync_change_log (
  seq          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  entity_table text NOT NULL,
  entity_id    uuid NOT NULL,
  parent_table text,
  parent_id    uuid,
  op           text NOT NULL CHECK (op IN ('I', 'U', 'D')),
  row_version  integer,
  changed_at   timestamptz NOT NULL DEFAULT now()
);

-- فهرس أساسي للسحب التصاعدي المعزول بالمؤسسة
CREATE INDEX idx_sync_change_log_org_seq
  ON public.sync_change_log (org_id, seq ASC);

-- فهرس تنظيف السجلات القديمة والدمج
CREATE INDEX idx_sync_change_log_changed_at
  ON public.sync_change_log (changed_at);
```

### 2.2 لماذا `seq` (BIGINT IDENTITY) وليس `updated_at`؟

1. **ملاحظة حرجة حول ترتيب المعاملات المتزامنة في PostgreSQL:**
   `IDENTITY`/`nextval` يمنح الرقم التسلسلي لحظة `INSERT` وليس لحظة `COMMIT`. إذا بدأت المعاملة `T1` وأخذت `seq = 100` ثم تأخرت في الـ Commit، بينما التزمت المعاملة `T2` بـ `seq = 101` أولًا، فإن قراءة `WHERE seq > 99` أثناء فتح `T1` ستقرأ `101` ثم تفوّت `100` للأبد!
   **الحل الهندسي الصارم (Transaction-visibility safe cursor):**
   يستخدم السيرفر دالة RPC واحدة للسحب مثل `falcon_pull_changes(p_org_id, p_after_seq, p_limit)` مع **حاجز الرؤية `pg_snapshot_xmin(pg_current_snapshot())`** (أو حفظ `xid8` في `sync_change_log`):
   - يضاف عمود `tx_id xid8 NOT NULL DEFAULT pg_current_xact_id()` إلى `sync_change_log`.
   - الدالة ترجع فقط الصفوف التي **تضمن أنها التُزمت قبل أقدم معاملة نشطة حاليًا** (`tx_id < pg_snapshot_xmin(pg_current_snapshot())`)، أو تعيد `safe_cursor` كأقل `seq - 1` لأي فجوة معلقة.
   - **البديل الأبسط عمليًا والمكافئ:** عمود `tx_id xid8 DEFAULT pg_current_xact_id()` + إرجاع `safe_next_cursor` محسوب عند السيرفر يساوي أكبر `seq` أصغر من أصغر `seq` لمعاملة ما زالت مفتوحة (أو استخدام `xid8` في فهرس `(org_id, tx_id, seq)`). بذلك **لا يمكن لأي معاملة متأخرة أن تضيع حتى لو استغرقت ثواني قبل الـ Commit.**

### 2.3 تغطية الجداول التابعة التي لا تملك `org_id`

بعض الجداول التابعة لا تحمل `org_id` مباشرًا:
- `sales_invoice_items` ← `sales_invoices(id)` عبر `invoice_id`
- `purchase_invoice_items` ← `purchase_invoices(id)` عبر `invoice_id`
- `stocktake_items` ← `stocktake_sessions(id)` عبر `session_id`
- `journal_entry_lines` ← `journal_entries(id)` عبر `entry_id`
- `quotation_items` ← `quotations(id)` عبر `quotation_id`
- `purchase_order_items` ← `purchase_orders(id)` عبر `po_id`
- `stock_transfer_items` ← تملك `org_id` مباشرًا + `transfer_id`

**آلية التدوين عبر Triggers (`AFTER INSERT OR UPDATE OR DELETE`):**
- إذا كان الجدول يملك `org_id`، يُقرأ مباشرة من `COALESCE(NEW.org_id, OLD.org_id)`.
- إذا كان الجدول تابعًا بدون `org_id`، يقوم الـ Trigger بجلب `org_id` من جدول الأب (عند `INSERT`/`UPDATE` أو `DELETE`) وكتابته في `sync_change_log.org_id`.
- عند `DELETE` على الأب مع `ON DELETE CASCADE`، تُطلق triggers الحذف على الأبناء أيضًا (أو يُكتب حدث `D` للأب فيعلم العميل ويحذف الأب والأبناء محليًا مع مراعاة حارس التعارض `sync_status`).

### 2.4 عزل المؤسسة والأمان (Org Isolation)

- تفعيل `RLS` على `sync_change_log`:
  `org_id = public.current_org_id()`.
- دالة `falcon_pull_changes(p_after_seq bigint, p_limit integer)` تتحقق داخليًا من `v_org := public.current_org_id()` (ولا تثق بـ `p_org_id` القادم من العميل دون مطابقة).

### 2.5 الترقيم المستقر والاستئناف (Stable Pagination & Resume)

1. يخزن العميل محليًا مؤشرًا واحدًا لكل مؤسسة: `sync_cursor_<orgId>` (رقم `seq` صحيح).
2. يطلب العميل صفحة بحجم `LIMIT 500` مرتبة حتميًا بـ `ORDER BY seq ASC`:
   - كل سطر تغيير يحتوي `(seq, entity_table, entity_id, op)` ويمكن ضمّ نسخة JSONB الحالية للسطر (للـ `I`/`U`) عبر `LEFT JOIN` أو تجميعها داخل RPC حسب الجدول، أو استعلام `IN (...)` محصور بـ `entity_id`s العائدة في الصفحة.
   - الأفضل للأداء وتجنب N+1: تقوم `falcon_pull_changes` بإرجاع `{ seq, entity_table, entity_id, op, payload }` (حيث `payload` هو `to_jsonb(row)` عند `I/U` و `NULL` عند `D`).
3. **حفظ الـ Cursor:** لا يتقدم `sync_cursor_<orgId>` محليًا إلا بعد نجاح دمج الصفحة كاملة في Dexie داخل Transaction. لو فشلت الصفحة 2 من 5، يبقى `sync_cursor` عند نهاية الصفحة 1، وعند إعادة المحاولة يستأنف من آخر `seq` محفوظ دون فقد أي صف.
4. **ملاحظة `conflict` / Tombstone عند العميل:**
   - عند `op = 'D'`، إذا كان السجل المحلي `pending` / `in_flight` / `failed` أو له عنصر Outbox نشط غير `delete`، يطبّق العميل نفس حارس `cloud_delete_conflict` ولا يحذفه بصمت.
   - إذا كان السجل `synced`، يُحذف محليًا فورًا حتى لو حدث الحذف السحابي قبل أيام وأثناء انقطاع الإنترنت.

### 2.6 سياسة الاحتفاظ وإعادة التهيئة (Retention & Resync Guard)

- يحتفظ `sync_change_log` بآخر `30` يومًا (أو بحد أقصى متفق عليه مثل `7-30` أيام عبر `pg_cron` / وظيفة تنظيف مجدولة).
- إذا أرسل العميل `p_after_seq` أقدم من `MIN(seq)` المتاح حاليًا في `sync_change_log` (جهاز غاب أكثر من مدة الاحتفاظ)، ترجع الدالة `{ reset_required: true, min_available_seq, head_seq }`، فيُنفذ العميل `forcePullAll` لمرة واحدة ثم يثبت الـ cursor عند `head_seq`.

---

## 3. خطة الترحيل التدريجية (للمراجعة فقط — لم تُنفّذ)

1. **الخطوة 1:** إنشاء `sync_change_log` + الفهارس + Triggers على الجداول التابعة أولًا (لحل فجوة الأبناء فورًا).
2. **الخطوة 2:** إضافة RPC `falcon_pull_changes(p_after_seq, p_limit)` مع فحص `pg_snapshot_xmin`.
3. **الخطوة 3:** تفعيل وضع Dual-Read/Telemetry في العميل للتحقق من عدم وجود فروق بين Pull القديم و`sync_change_log` قبل الاستغناء عن `CHILD_LOOKBACK_MS` و`PARENT_LOOKBACK_MS`.

---

## 4. مصفوفة الحالة والاعتماد

| البند | التصنيف |
|---|---|
| توصيف قيود نافذة 5 دقائق وحد 500 سجل | **تم تنفيذه والتحقق منه** (مُوثّق ومختبر سلوكيًا في تقرير المرحلة 1) |
| تصميم `sync_change_log` + `xid8` visibility barrier + Tombstones | **لم ينفذ** (مستند تصميم للمراجعة فقط) |
| تطبيق الـ Migration وتجربة الاستئناف على قاعدة حية | **يحتاج اتصال قاعدة بيانات** + موافقة قبل التنفيذ |
| اختبار تزامن تعديل/حذف قديم بين جهازين | **يحتاج جهازين حقيقيين** بعد التنفيذ |
