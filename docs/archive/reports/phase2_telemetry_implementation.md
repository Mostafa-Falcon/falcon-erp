# تنفيذ Telemetry المحلية — المرحلة 2 (Falcon ERP)

> **الحالة:** **تم تنفيذه والتحقق منه** محليًا (النوعيات + اختبارات الوحدة + الفحص الثابت).
> **لا إرسال للسحابة:** كل البيانات محلية في `localStorage` والتصدير يدوي من شاشة الإعدادات فقط.

---

## 1. الملفات المُنشأة والمُعدّلة

1. [`src/core/sync/sync_telemetry.ts`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/core/sync/sync_telemetry.ts) — محرك قياس محلي خفيف (Singleton):
   - تخزين تحت مفتاح `falcon_sync_telemetry_v1` ومعرف جهاز عشوائي محلي `falcon_sync_device_id_v1`.
   - نافذة قياس كل `60` ثانية بحد أقصى **`50` نافذة فقط**، مع حذف تلقائي للنوافذ الأقدم.
   - **تجميع غير حاجز (`schedulePersist`)**: `record()` متزامنة بالكامل ولا تنفذ `await` ولا I/O فوري داخل المسارات الساخنة أو Realtime callbacks، وتُفرغ دوريًا بعد 500ms أو فورًا عند `snapshot()` / `exportJson()`.
   - **حماية الخصوصية:** تقنيع `orgId` عبر دالة `maskOrgId()` (FNV-1a → `org_<16 hex>`)؛ لا يُصدّر المعرف التنظيمي الحقيقي في JSON، ويُتحقق من أسماء الجداول بتعبير منتظم ثابت، ولا يُسجل أي Payload أو اسم عميل أو هاتف أو رقم فاتورة أو مبلغ.
2. [`src/core/sync/pull_sync_service.ts`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/core/sync/pull_sync_service.ts):
   - تسجيل `pullAll_duration`, `table_pull_duration`, `pulled_rows`, `pull_errors`, `sync_lock_skips`, `pull_skipped_or_queued`, `pull_watermark_lag`, `local_write_duration`.
3. [`src/core/sync/realtime_sync_listener.ts`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/core/sync/realtime_sync_listener.ts):
   - تسجيل `realtime_events` متزامنًا دون `await` في بداية `handleRealtimeEvent()`.
   - تسجيل `realtime_notify_count` داخل `scheduleNotify()` بعد تجميع الإشعارات (debounce 300ms).
   - تسجيل `local_write_duration` حول `put` و`delete`.
4. [`src/core/sync/sync_queue_manager.ts`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/core/sync/sync_queue_manager.ts):
   - تسجيل `queue_pending` في `getPendingCount()`.
   - تسجيل `queue_oldest_age` في `getPendingItems()`.
5. [`src/core/sync/sync_coordinator.ts`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/core/sync/sync_coordinator.ts):
   - تسجيل `sync_lock_skips` عند تزامن استدعاء `triggerSync()`.
   - تسجيل `queue_pending` و`push_duration` في `finally`.
6. [`src/app/settings/page.tsx`](file:///d:/projects/ERP_SYS/falcon-erp-master/src/app/settings/page.tsx):
   - بطاقة «تشخيص وأداء المزامنة (محلي)» تعرض ملخص النوافذ وآخر زمن Pull والأخطاء وأحداث Realtime وحجم الطابور، مع أزرار **«تصدير تشخيص المزامنة»** (تنزيل ملف `falcon-sync-telemetry-<timestamp>.json`) و«تحديث» و«مسح».

---

## 2. جدول المؤشرات الـ 13

| المؤشر | النوع | مكان القياس |
|---|---|---|
| `pullAll_duration` | مدة (ms) | `PullSyncService.pullOnce()` |
| `table_pull_duration` | مدة (ms) لكل جدول | `pullTable()`, `pullFull()`, `pullChildren()` |
| `pulled_rows` | عداد لكل جدول | `pullOnce()` بعد كل جدول |
| `pull_errors` | عداد لكل جدول | `pullOnce()` عند أي استثناء سحب/صفحة/أبناء |
| `queue_pending` | مؤشر لحظي (Gauge) | `SyncQueueManager.getPendingCount()` |
| `queue_oldest_age` | مؤشر لحظي (ms) | `SyncQueueManager.getPendingItems()` |
| `push_duration` | مدة (ms) | `SyncCoordinator.triggerSync()` |
| `realtime_events` | عداد لكل جدول | `RealtimeSyncListener.handleRealtimeEvent()` (بلا `await`) |
| `realtime_notify_count` | عداد | `RealtimeSyncListener.scheduleNotify()` |
| `sync_lock_skips` | عداد | `PullSyncService.pullAll()` + `SyncCoordinator.triggerSync()` |
| `pull_skipped_or_queued` | عداد | `PullSyncService.pullAll()` / `pullOnce()` |
| `pull_watermark_lag` | مؤشر لحظي (ms) | `PullSyncService.pullTable()` عند تحديث المؤشر |
| `local_write_duration` | مدة (ms) لكل جدول | `mergeIntoLocal()` و`RealtimeSyncListener` |

---

## 3. طريقة أخذ تقرير تشخيص من جهاز العميل

1. يفتح المستخدم (أو الدعم الفني) التطبيق على جهاز العميل ويعمل بصورة طبيعية (تشغيل → دخول → شاشة POS/فواتير → بيع/مزامنة).
2. ينتقل إلى **الإعدادات ← تشخيص وأداء المزامنة (محلي)**.
3. يضغط **«تصدير تشخيص المزامنة»** ليتم تنزيل ملف `falcon-sync-telemetry-YYYY-MM-DD-HH-MM-SS.json` محليًا على الجهاز.
4. يراجع الفريق قيم `pullAll_duration.maxMs`, `table_pull_duration` لكل جدول، `local_write_duration` (زمن IndexedDB)، و`realtime_events` مقارنةً بـ `realtime_notify_count`.

> **تنويه صدق:** لم يتم قياس الأداء على جهاز العميل المتأثر بعد؛ لا يمكن الادعاء بأن التهنيج الفعلي قد انتهى قبل استلام ملف القياسات من الجهاز الحقيقي.
