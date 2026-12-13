# تعليمات Jarvis — استكمال Falcon ERP بعد مراجعة ChatGPT

## الحالة الحالية

استلمت مراجعة مستقلة وتعديلات فعلية في الملف `phase1_review_fixes.patch` على الملفات:
- `src/core/sync/pull_sync_service.ts`
- `src/core/sync/realtime_sync_listener.ts`
- `src/core/sync/sync_coordinator.ts`
- `src/components/layout/AppShell.tsx`

طبّق الـ patch على نسخة العمل الحالية بعد التأكد من عدم وجود تغييرات أحدث متعارضة. لا تستبدل الملفات كاملة ولا تعمل reset لتعديلاتك. راجع diff بعد الدمج.

**ممنوع commit / push / تطبيق migration على قاعدة البيانات الحية.**

## المرحلة 0 — دمج ومراجعة الإصلاحات

1. طبّق `phase1_review_fixes.patch` أو ادمج التغييرات يدويًا إذا كان هناك اختلاف أحدث.
2. افحص ألا يكون هناك تعارض مع تعديلاتك السابقة.
3. نفّذ `npm ci` ثم:
   - `npx tsc --noEmit`
   - `npm run lint`
   - `npm run build`
4. لا تكتب أن الاختبارات نجحت إلا إذا أرفقت الخرج الفعلي.
5. أضف اختبارات سلوكية، باستخدام إطار الاختبار الموجود إن وجد؛ لا تضف إطارًا جديدًا دون ضرورة.

## المرحلة 1 — اختبارات P0 للمزامنة

### A. Single-flight
اختبر:
- طلبين متزامنين لنفس org.
- عدة طلبات أثناء دورة السحب.
- طلب يصل أثناء إعادة التشغيل.
- استثناء في منتصف Pull.
- مؤسستان مختلفتان بالتوازي.
تحقق أن لا يوجد Promise معلق، ولا طلب يضيع، ولا قفل قديم يمسح قفل دورة أحدث.

### B. فشل الصفحات
اختبر فشل الصفحة الأولى والوسطى والأخيرة في:
- `pullTable`
- `pullFull`
- `pullChildren`
يجب ألا يُحفظ Watermark بعد فشل أي صفحة، وألا يُعتبر Pull ناجحًا، وألا يحدث حذف محلي مبني على نتيجة جزئية.

### C. DELETE conflict
اختبر وصول DELETE بينما العنصر:
- pending
- in_flight
- failed
- تم تحميله بالفعل ضمن Snapshot من `getPendingItems`
تحقق أن Outbox لا يعيد إنشاء السجل.
اختبر أيضًا السباق الذي يبدأ فيه طلب Push قبل وصول DELETE. إذا تعذر ضمانه من العميل، وثّق الحاجة إلى server-side tombstone/revision أو conditional RPC.

### D. Child synchronization
هذه نقطة مفتوحة وليست محلولة:
- استعلام الآباء الحديث محدود بـ 500.
- lookback خمس دقائق لا يلتقط بالضرورة تعديل ابن لفاتورة قديمة.
- لا يوجد ضمان أن تغيير child يغير parent timestamp.

قدّم تصميمًا موثقًا واحدًا من:
1. `updated_at` موثوق على كل جدول ابن + index + Pull مستقل.
2. Change Log مركزي monotonic cursor + tombstones.
لا تدّعِ أن نافذة 5 دقائق كافية. لا تنفذ migration كبيرة قبل تقديم التصميم ومراجعته.

## المرحلة 2 — Telemetry (ابدأ بعد نجاح اختبارات المرحلة 1)

نفّذ Telemetry محلية خفيفة كما في `phase2_telemetry_plan.md`.

المؤشرات:
- pullAll_duration
- table_pull_duration
- pulled_rows
- pull_errors
- queue_pending
- queue_oldest_age
- push_duration
- realtime_events
- realtime_notify_count
- sync_lock_skips
- pull_skipped_or_queued
- pull_watermark_lag
- local_write_duration

ضوابط:
- لا تسجل Payload أو أسماء/هواتف العملاء أو أرقام الفواتير أو المبالغ.
- لا ترسل Telemetry إلى السحابة.
- حد تخزين واضح وحذف تلقائي للأقدم.
- لا تستخدم await أو عمليات ثقيلة داخل Realtime callback.
- انتبه إلى أن `orgId` معرف تنظيمي؛ لا تصدره في ملف تشخيص يرسل لطرف ثالث دون موافقة. يمكن إخفاؤه أو استبداله بمعرف محلي.
- وفر Export يدويًا من الإعدادات.

سلّم:
- الكود الجديد.
- Diff.
- تقرير قياسات.
- توضيح طريقة أخذ تقرير من جهاز العميل.
لا تدّعِ أن تهنيج العميل انتهى قبل قياسه على الجهاز المتأثر.

## المرحلة 3 — مراجعة أمن قاعدة البيانات

راجع Migration 27 قبل اقتراح تنفيذها.

المطلوب:
- استخراج التوقيعات الفعلية للدوال من قاعدة البيانات.
- فحص `proacl` وصلاحيات PUBLIC وanon وauthenticated وservice_role.
- التأكد من عدم تعطيل وظائف إدارية تحتاج service_role.
- مراجعة SECURITY DEFINER وsearch_path.
- مراجعة auth.uid() وcurrent_org_id() وRLS.
- عدم إزالة صلاحيات anon عن دوال تسجيل الدخول المطلوبة.
- عدم منح authenticated لدوال صيانة/backfill دون تحقق من صلاحياتها الداخلية.
- إعداد migration آمنة ومحددة، وعدم تطبيقها على الإنتاج.

سلّم تقريرًا يوضح لكل دالة: signature، مالك الدالة، SECURITY DEFINER، search_path، ACL الحالية، ACL المقترحة، سبب التغيير، واختبار ما بعد التطبيق.

## المرحلة 4 — تصميم مزامنة الأبناء طويل الأمد

قدم تصميمًا واحدًا واضحًا يضمن:
- تحديثات الأبناء القديمة.
- الحذف عبر tombstones.
- ترتيب monotonic لا يعتمد على updated_at وحده.
- pagination مستقرة.
- استئناف من آخر cursor.
- عزل المؤسسة.
- عدم فقد أحداث أثناء انقطاع الاتصال.
لا تنفذ حتى تتم مراجعة التصميم.

## المرحلة 5 — تصميم RPC المشتريات

بعد Telemetry ومراجعة قاعدة البيانات، جهّز تصميمًا فقط لـ `falcon_update_purchase_invoice` يشمل:
- رأس الفاتورة وبنودها.
- حركات المخزون والتشغيلات.
- سندات الصرف.
- الخزينة والوردية.
- حساب المورد.
- القيود المحاسبية.
- operation_log.
- operation_id ثابت + expected_revision + revision.
- Idempotency على مستوى العملية التجارية.
- قفل الفاتورة والتحقق من org/user.
- rollback كامل عند فشل أي أثر.

لا تكتب RPC أو migration قبل مراجعة خريطة الآثار.

## ملفات التسليم

1. `phase1_final_test_report.md`
2. `phase1_changes_final.patch`
3. `phase1_child_sync_design.md`
4. `phase2_telemetry_implementation.md`
5. `phase2_telemetry_test_report.md`
6. `database_security_audit_live.md`
7. `migration_27_reviewed.sql` (للمراجعة فقط)
8. `phase3_purchase_rpc_design.md`

كل تقرير يجب أن يميز بين:
- تم تنفيذه والتحقق منه.
- تم تنفيذه ولم يُختبر.
- لم ينفذ.
- يحتاج اتصال قاعدة بيانات.
- يحتاج جهازين حقيقيين.

**الأولوية: صحة البيانات والتزامن بين جهازين، ثم Offline/Online، ثم الأداء.**
