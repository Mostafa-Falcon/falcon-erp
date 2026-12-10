# خطة Telemetry — المرحلة 2 (Falcon ERP)

## الهدف
قياس حقيقي من جهاز العميل يحدد مصدر التهنيج: Pull أم Realtime أم IndexedDB أم إعادة رسم الواجهات. **لا نضيف نظام مراقبة ضخم**، ولا نرسل أي بيانات حساسة.

## مكان التخزين
- `localStorage` بمفتاح واحد: `falcon_sync_telemetry_v1`.
- قيمة JSON: `{ orgId, deviceId, startedAt, windows: [...] }`.
- `deviceId`: UUID عشوائي محلي (بدون أي معلومات جهاز أو مستخدم).
- سجل محدد: **آخر 50 نافذة زمنية فقط**، كل نافذة 60 ثانية. أي.record أقدم يُحذف تلقائيًا.
- لا إرسال للسحابة تلقائيًا — التصدير يدوي من شاشة الإعدادات عند الطلب.

## المؤشرات (كلها أرقام وتوقيتات)

| المؤشر | التعريف | مكان القياس |
|---|---|---|
| `pullAll_duration` | زمن دورة السحب كاملة | `PullSyncService.pullAll()` |
| `table_pull_duration` | زمن سحب كل جدول | `pullTable()` / `pullFull()` / `pullChildren()` |
| `pulled_rows` | عدد الصفوف المستلمة لكل جدول | نفس المواقع |
| `pull_errors` | عدد الأخطاء + عدد الصفحات المتأثرة | حلقة الصفحات في `pullTable()` |
| `queue_pending` | عدد العمليات المعلقة | `SyncQueueManager.getPendingCount()` |
| `queue_oldest_age` | عمر أقدم عملية لم تُزامن | `getPendingItems()` |
| `push_duration` | زمن دفع الطابور | `SyncCoordinator.triggerSync()` |
| `realtime_events` | عدد أحداث Realtime لكل جدول | `RealtimeSyncListener.handleRealtimeEvent()` |
| `realtime_notify_count` | عدد إشعارات الواجهات بعد التجميع | `scheduleNotify()` |
| `sync_lock_skips` | طلبات Pull وصلت أثناء دورة نشطة | `pullAll()` عند `activePulls.get()` |
| `pull_skipped_or_queued` | هل أُعيد تشغيل الطلب المؤجل أم لا | `pendingReruns` في `finally` |
| `pull_watermark_lag` | الفرق بين أحدث `updated_at` سحابي معروف والمؤشر المطبّق محليًا | `pullTable()` عند حفظ الخرزة |
| `local_write_duration` | زمن `bulkPut`/`put`/`delete` في Dexie | `mergeIntoLocal()` و`RealtimeSyncListener` |

## قواعد الخصوصية
- ممنوع تسجيل: أسماء عملاء، أرقام فواتير، مبالغ، payload، أو أي حقل نصي من المستندات.
- يُسمح فقط بـ: اسم الجدول (فئة ثابتة)، أرقام، توقيتات، orgId، deviceId.

## التنفيذ (بعد موافقتك على المرحلة 1)
1. ملف جديد `src/core/sync/sync_telemetry.ts` — Singleton، `record(name, value, table?)`, `startWindow()/endWindow()`, `export()`, `clear()`.
2. ربط بـ `PullSyncService`, `SyncCoordinator`, `SyncQueueManager`, `RealtimeSyncListener`, `AppShell`.
3. زر «تصدير تشخيص المزامنة» في `src/app/settings/page.tsx` ينزّل JSON محليًا.

## معيار نجاح المرحلة
قياسات فعلية من جهاز العميل لدورة كاملة (تشغيل → biometric → فتح POS → بيع → إغلاق وردية)، مع مقارنة:
- زمن Pull قبل/بعد تغيير الدورة من 20 ثانية إلى 5 دقائق.
- نسبة زمن IndexedDB من إجمالي زمن المزامنة.
- عدد إعادة رسم الواجهات بعد التجميع.
