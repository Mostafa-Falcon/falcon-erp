# تقرير اختبارات Telemetry — المرحلة 2 (Falcon ERP)

## 1. ملخص التصنيف

| البند | التصنيف |
|---|---|
| تغطية جميع المؤشرات الـ 13 عبر `PullSyncService` و`SyncCoordinator` و`SyncQueueManager` و`RealtimeSyncListener` | **تم تنفيذه والتحقق منه** |
| سقف التخزين (50 نافذة × 60 ثانية) وحذف النوافذ الأقدم تلقائيًا | **تم تنفيذه والتحقق منه** |
| تقنيع `orgId` (`org_<hex>`) ومنع تسرب Payload أو أسماء/هواتف العملاء في JSON المصدّر | **تم تنفيذه والتحقق منه** |
| زر التصدير اليدوي في شاشة الإعدادات `src/app/settings/page.tsx` (تجميع TypeScript وESLint) | **تم تنفيذه والتحقق منه** (المراجعة التفاعلية بالمتصفح لم تُشغّل بعد) |
| قياس الأداء الفعلي وزمن IndexedDB/UI على جهاز العميل المتأثر | **يحتاج جهازين حقيقيين** / جهاز العميل الفعلي |

---

## 2. الخرج الفعلي لاختبارات الوحدة (`tests/sync/telemetry.test.ts`)

الأمر المنفّذ:
```powershell
node --no-warnings --import ./tests/sync/register_loader.mjs --test --test-timeout=5000 tests/sync/p0_sync.test.ts tests/sync/telemetry.test.ts
```

الخرج الفعلي لقسم Telemetry:
```text
▶ Phase 2 Telemetry Suite
  ✔ captures all 13 sync metrics across Pull, Push, Queue, and Realtime without leaking raw orgId (459.956ms)
  ✔ caps stored windows at 50 and prunes oldest (3.6126ms)
✔ Phase 2 Telemetry Suite (478.4484ms)
ℹ tests 26
ℹ suites 6
ℹ pass 26
ℹ fail 0
```

## 3. ما تم التحقق منه داخل الاختبار

1. تمرير معرف مؤسسة حقيقي الشكل (`7902c35a-575b-49a4-8e6b-9425eca2c24a`) وبيانات عميل حساسة في طابور المزامنة وجدول `products` ← التأكد بعد `exportJson()` أن النص المصدّر **لا يحتوي** على `orgId` الأصلي ولا على اسم العميل ولا على رقم الهاتف.
2. التحقق من تسجيل جميع المفاتيح الـ 13 داخل نافذة القياس:
   - `pullAll_duration`, `table_pull_duration`, `push_duration`, `local_write_duration`
   - `pulled_rows`, `pull_errors`, `realtime_events`, `realtime_notify_count`, `sync_lock_skips`, `pull_skipped_or_queued`
   - `queue_pending`, `queue_oldest_age`, `pull_watermark_lag`
3. محاكاة مرور `65` دقيقة (65 نافذة متتابعة) ← التأكد من بقاء `50` نافذة فقط وحذف أقدم 15 نافذة تلقائيًا.
