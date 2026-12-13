# سجل التغييرات

## 2026-12-13 — Jarvis المحلي: رفع وضبط القاعدة الجديدة
- رفع `0cf8754` و`1aa3117` على master.
- إزالة مجلدات ChatGPT المكررة بأسماء مشوّهة.
- تحويل `.env` إلى المشروع الجديد مع الاحتفاظ بنسخة قديمة في Temp.
- فحص القاعدة الجديدة: صفر فروق محاسبية/مخزونية، RLS يعمل مع `x-falcon-org-token`.
- `platform_admins` فاضي — يحتاج بريد مسؤول المنصة.

## 2026-12-13 — Jarvis المحلي: استكمال المرحلة الرابعة
- إصلاح أخطاء TypeScript في `AccountSuspensionGuard` و`employee_advance_repository` و`types/employees` و`salary_repository`.
- `tsc` نظيف، `lint` صفر أخطاء، 33/33 اختبار مزامنة، `build` نجح (115 صفحة).
- preflight migration 31 نجح على Staging؛ تحويل `product_units.org_id` إلى uuid؛ تطبيق Migration 31 على Staging نجح مع تحقق من الجداول والدوال والأعمدة وRLS.
- لا commit ولا push ولا تطبيق على قاعدة الإنتاج.

## 2026-12-13 — إصلاح تشغيل وتنظيم
- إضافة import للأيقونة `Layers3` في صفحة الهبوط.
- استبدال inline script بمكوّن `next/script` مع `beforeInteractive`.
- ترحيل `src/middleware.ts` إلى `src/proxy.ts` وفق Next.js 16.
- تنظيم تقارير وpatches وlogs وSQL audits في مجلدات واضحة.
- إضافة تعليمات رئيسية لـ Jarvis المحلي تؤكد أولوية أوامر صاحب المشروع وتمنع الادعاء باختبارات لم تُنفذ.
- لا commit ولا deploy ولا migrations إنتاجية.


## 2026-12-13 — ChatGPT: Pricing, Falcon Brand, Activation Flow
- صفحة الأسعار أصبحت بطاقتين فقط (شهري/سنوي) مع فصل رسوم التفعيل الشهرية داخل البطاقة الشهرية.
- توحيد ألوان الموقع الخارجي مع شعار Falcon الأحمر والذهبي.
- إضافة اختيار الباقة إلى صفحة التفعيل ورسالة WhatsApp.
- تحديث نصوص التجربة إلى 48 ساعة وتوحيد رقم دعم Logixa.
- تحديث صلاحيات الاشتراك القياسي للموظفين والفروع على مستوى منطق العميل، بانتظار تحقق الخادم وRLS.
- تنظيم مجلد ChatGPT وإضافة تكليف تنفيذي لجارفس المحلي.
- إزالة Service Role JWT الصريح من `src/lib/supabase-admin.ts` وإلزام متغيرات البيئة؛ تدوير المفتاح المكشوف مطلوب.
- الاختبارات الكاملة لم تُشغّل بعد.

## 2026-12-14 — Phase 4 (ChatGPT implementation)

- Added Logixa platform admin dashboard/API, subscription history/payment/audit schema and server-only RPC workflow.
- Added database-side write blocking for expired trials/subscriptions and protected subscription fields.
- Added Auth UID-to-tenant-user mapping to remove RLS reliance on editable user metadata.
- Added branch attribution to expenses and vouchers.
- Moved tenant logos to tenant-scoped Storage and applied tenant branding to A4/thermal print.
- Made payroll approval explicit and local payroll payment effects atomic in Dexie.
- Secured employee Auth provisioning endpoint and added local integrity diagnostics.
- Added Jarvis execution brief and manual platform-admin bootstrap SQL.
- Not deployed; migration not applied to production; no commit/push.
