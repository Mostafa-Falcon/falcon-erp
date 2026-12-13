# Falcon ERP — Logixa Digital Systems

منظومة إدارة أعمال متعددة الأنشطة مبنية باستخدام Next.js 16 وReact وSupabase، مع طبقة تشغيل محلية ومزامنة للأجهزة.

## المتطلبات
- Node.js 22 LTS (أو إصدار متوافق مع Next.js 16).
- npm 10 أو أحدث.
- مشروع Supabase مخصص للتطوير/الاختبار.

## التشغيل المحلي
1. انسخ `.env.example` إلى `.env.local`.
2. أدخل `NEXT_PUBLIC_SUPABASE_URL` و`NEXT_PUBLIC_SUPABASE_ANON_KEY` الخاصة ببيئة التطوير.
3. لا تضع `SUPABASE_SERVICE_ROLE_KEY` في أي متغير `NEXT_PUBLIC_*` ولا تشاركه أو ترفعه. استخدمه فقط في server-side runtime عند وجود حاجة موثقة.
4. نفّذ:

```bash
npm ci
npm run dev
```

افتح `http://localhost:3000`.

## فحوص ما قبل التسليم

```bash
npx tsc --noEmit
npm run lint
npm run build
```

اختبارات المزامنة موجودة تحت `tests/sync/`. راجع تعليمات التشغيل الفعلية في تقارير المرحلة؛ لا تفترض نجاح الاختبارات لمجرد وجودها.

## بنية المشروع
- `src/app/`: مسارات وواجهات Next.js App Router.
- `src/components/`: مكونات واجهة مشتركة.
- `src/core/`: قاعدة البيانات المحلية، الحالة، المزامنة، والثوابت.
- `src/modules/`: منطق الأعمال والمستودعات.
- `supabase/migrations/`: migrations مرتبة زمنيًا. لا تطبقها على الإنتاج دون مراجعة وموافقة ونسخة احتياطية.
- `docs/adr/`: قرارات التصميم المعماري.
- `docs/database/`: تدقيقات SQL وسكربتات يدوية غير تلقائية.
- `docs/archive/`: تقارير وملفات تاريخية.
- `ChatGPT/`: تعليمات وتسليمات ChatGPT وJarvis المحلي.

## نموذج الاشتراك المعتمد
- تجربة مجانية لمدة 48 ساعة.
- شهري: 900 جنيه رسوم تفعيل أول مرة، ثم 200 جنيه كل شهر.
- سنوي: 3,000 جنيه مقدمًا لمدة 12 شهرًا، ثم 3,000 جنيه عند كل تجديد سنوي.
- في مرحلة الإطلاق الأولى: التحويل إلى Vodafone Cash ومراجعة التفعيل يدويًا، دون بوابة دفع أو WhatsApp API مدفوعة.

## قواعد العمل
اقرأ `AGENTS.md` و`CLAUDE.md` و`ChatGPT/README.md` قبل إجراء تغييرات واسعة. أمر مالك المشروع المباشر هو المرجع الأول. لا تنفذ commit أو push أو deploy أو تغييرات Production دون موافقة صريحة. لا تشارك ملفات `.env` أو بيانات العملاء.

## Engineering handover (Phase 4)

Read `ChatGPT/README.md` before continuing work. The Phase 4 implementation adds the Logixa platform-admin foundation, subscription enforcement, Auth-to-tenant identity mapping, branch attribution for expenses/vouchers, tenant branding storage/printing, safer payroll approval and payment, and a local integrity diagnostics page.

**Database warning:** `supabase/migrations/202612140000_31_platform_subscriptions_trial_enforcement.sql` has not been applied. Run `docs/database/manual-scripts/preflight_phase4_readonly.sql` and validate on staging first. Never apply it to production without Mostafa's explicit approval.

Platform admin bootstrap instructions are in `docs/database/manual-scripts/bootstrap_platform_admin.sql`.
