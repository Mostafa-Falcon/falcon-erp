# تحديث المرحلة 1 — Falcon ERP

نفّذنا المرحلة 1 (إصلاح التهنيج ومنع تداخل دورات المزامنة) كما أوصيت، وإليك التفاصيل الدقيقة:

## 1) `AppShell.tsx`
- أضفنا قفل `reconciling` يمنع تشغيل أكثر من دورة `reconcile()` بالتوازي.
- `networkListener.subscribe()` كان يستدعي المشترك فور التسجيل، ومع `restoreOrgTransportToken().then(reconcile)` كان بيحصل سحبتان عند بدء التشغيل — تجاهلنا أول استدعاء.
- الدورة الاحتياطية من **20 ثانية → 5 دقائق** (Realtime مسؤول عن اللحظية).

## 2) `PullSyncService.pullAll()`
- أضفنا قفل ثابت `isPulling`: أي استدعاء أثناء سحب جاري يرجع فورًا بدل ما يبدأ سحب موازٍ.

## 3) `RealtimeSyncListener`
- أضفنا `filter: org_id=eq.<orgId>` لكل الجداول التي تحتوي على `org_id` (37 جدولًا)، فلا تصل أحداث مؤسسات أخرى أصلًا.
- 5 جداول بلا `org_id` (`organizations`, `journal_entry_lines`, `sales_invoice_items`, `purchase_invoice_items`, `stocktake_items`): لم نعد نشترك فيها بفلتر وهمي، بل نتحقق من انتمائها للمؤسسة عبر الجدول الأب (`journal_entries`, `sales_invoices`, `purchase_invoices`, `stocktake_sessions`) قبل كتابتها في Dexie.
- جمعنا إشعارات `notifyCloudDataChanged()` في إشعار واحد عبر debounce 300ms لتقليل إعادة رسم الواجهات.

**التحقق:** `npx tsc --noEmit` نظيف.

## حالة البيانات (بعد إصلاح PUR-000013)
- الفاتورة 7,712 / 6,250 مدفوع / 1,462 آجل، 19 صنفًا مجموعها 7,712.
- صفر فروق في الحسابات والأطراف والمخزون، صفر كميات سالبة، صفر قيود غير متوازنة.
- الخزينة والورديّة 44 = 1,840.

## ملف SQL
- النسخة الكاملة: `falcon_readonly_audit.sql` (262 سطر).
- الأقسام 3–5 فقط: `falcon_readonly_audit_part2.sql` (156 سطر) — أرسلها لك عشان تكمل مراجعة Triggers/RPCs/RLS.

## اللي محتاج رأيك فيه قبل المرحلة 2

1. **سياسة السالب:** وافقت على «منع افتراضي + سماح اختياري من إعدادات المنشأة». هل نضيف `negative_stock_policy` في `app_settings` ونقرأه من `Domain` واحد بدل كل repository؟ وهل الكمية غير المغطاة بتشغيلات تُخزَّن كـ `unassigned_quantity` في `stock_levels` وتُسوّى عند وصول المخزون؟ نحتاج تعريفك الدقيق.
2. **RPC الذرية لتعديل المشتريات:** هل نبدأ بـ RPC واحدة `falcon_update_purchase_invoice` تأخذ `expected_revision` + `operation_id` وتنفذ (رأس + بنود + مخزون + سندات + قيد + ذمة مورد + خزينة) في معاملة واحدة؟ وهل نرجع `revision` الجديد في الاستجابة؟
3. **Outbox:** هل نضيف عمود `operation_id` ثابت في `sync_queue` ونمنع التكرار بـ unique constraint على (`operation_id`, `entity_table`)؟
4. **قياس الأداء:** قبلPhase 2 نحتاج أرقامك — هل تفضل نضيف telemetry محلي (طول الطابور + زمن pullAll + حجم الجداول) قبل أي تحسين إضافي؟

نتوقع ملاحظاتك لنكملPhase 2 بنفس الترتيب اللي اعتمدته.
