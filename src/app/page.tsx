'use client';

import React, { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  ArrowLeft, Building2, Check, ChevronLeft, ShieldCheck, Store,
  Zap, WifiOff, BarChart3, ReceiptText, Boxes, Wallet, Users, MessageCircle,
  Server, LockKeyhole, Timer, CreditCard, Sparkles, Play, Layers3, Share2, ThumbsUp, Phone
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useRouter } from 'next/navigation';
import { AuthRepository } from '@/modules/auth/auth_repository';

type PublicSiteSettings = { displayed_user_count: number; facebook_page_url: string | null; public_likes_enabled: boolean };

const WHATSAPP = 'https://wa.me/201034145441?text=' + encodeURIComponent('مرحبًا، أود تفعيل حساب Falcon ERP ومعرفة خطوات الاشتراك');

const features = [
  { icon: WifiOff, title: 'يعمل بدون إنترنت', desc: 'مبيعاتك ومشترياتك لا تتوقف. كل عملية تُحفظ محليًا وتُزامن تلقائيًا عند عودة الاتصال.' },
  { icon: Zap, title: 'مزامنة ومتابعة البيانات', desc: 'تابع حالة المزامنة وتحديثات البيانات بين الأجهزة عند توفر الاتصال.' },
  { icon: ReceiptText, title: 'محاسبة متكاملة', desc: 'قيود يومية آلية، أرصدة حسابات، دفاتر موردين وعملاء، وتقارير مالية جاهزة.' },
  { icon: Boxes, title: 'مخزون تحت السيطرة', desc: 'أصناف، وحدات، تشغيلات، تواريخ انتهاء، تنبيهات نقص، وجرد دقيق لكل فرع.' },
  { icon: Store, title: 'إدارة متعددة الفروع', desc: 'نظّم عمليات كل فرع ومخزونه ومبيعاته، وتابع أداء المنشأة من رؤية إدارية موحدة.' },
  { icon: Building2, title: 'منشأة وفروع متعددة', desc: 'حساب المالك مرتبط بمنشأته، ويمكنه إدارة فروعها ومستخدميها من مكان واحد.' },
  { icon: ShieldCheck, title: 'صلاحيات فريق العمل', desc: 'نظّم حسابات الموظفين وأدوارهم وحدد نطاق الوصول بحسب مسؤوليات كل مستخدم.' },
  { icon: BarChart3, title: 'قرارات مبنية على أرقام', desc: 'لوحات تحكم وتقارير مبيعات وأرباح ومخزون وتدفقات نقدية في مكان واحد.' }
];

export default function LandingPage() {
  const router = useRouter();
  const [checkingSession, setCheckingSession] = useState(true);
  const [publicSettings, setPublicSettings] = useState<PublicSiteSettings>({
    displayed_user_count: 0,
    facebook_page_url: null,
    public_likes_enabled: true,
  });
  const [shareFeedback, setShareFeedback] = useState('');

  useEffect(() => {
    let active = true;
    const user = AuthRepository.getCurrentUser();
    void AuthRepository.isCurrentSessionPlatformAdmin().then((isPlatformAdmin) => {
      if (!active) return;
      if (isPlatformAdmin) { router.replace('/platform-admin'); return; }
      if (user && user.role !== 'super_admin') { router.replace('/dashboard'); return; }
      setCheckingSession(false);
    }).catch(() => {
      if (!active) return;
      if (user && user.role !== 'super_admin') { router.replace('/dashboard'); return; }
      setCheckingSession(false);
    });
    return () => { active = false; };
  }, [router]);

  useEffect(() => {
    let active = true;
    fetch('/api/public-site', { cache: 'no-store' })
      .then(async (response) => response.ok ? response.json() : null)
      .then((data) => { if (active && data) setPublicSettings(data as PublicSiteSettings); })
      .catch(() => { /* Public site remains usable when settings are unavailable. */ });
    return () => { active = false; };
  }, []);

  const shareSite = async () => {
    const shareData = {
      title: 'Falcon ERP',
      text: 'منظومة إدارة أعمال ومحاسبة من Logixa Digital Systems',
      url: window.location.origin,
    };
    try {
      if (navigator.share) await navigator.share(shareData);
      else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareData.url);
        setShareFeedback('تم نسخ رابط Falcon ERP للمشاركة');
        window.setTimeout(() => setShareFeedback(''), 2600);
      } else {
        window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareData.url)}`, '_blank', 'noopener,noreferrer');
      }
    } catch {
      // A visitor may cancel the native share sheet.
    }
  };

  const cachedUser = AuthRepository.getCurrentUser();
  if (cachedUser?.role === 'super_admin' && !checkingSession) {
    return <main className="falcon-public grid min-h-screen place-items-center bg-[#120C0D] px-5 text-[#F7F0E7]"><div className="max-w-md rounded-3xl border border-[#C49A52]/25 bg-[#1A1213] p-7 text-center shadow-2xl"><div className="mx-auto mb-4 h-10 w-10 rounded-xl border border-[#C49A52]/30 bg-[#C49A52]/10 p-2"><ShieldCheck className="h-full w-full text-[#D6B16E]"/></div><h1 className="text-xl font-black">تعذر التحقق من صلاحية المنصة</h1><p className="mt-3 text-sm leading-7 text-[#C8B7A7]">هذا الحساب لا يدخل إلى بيانات منشأة. تحقق من اتصال الإنترنت أو سجّل الدخول من بوابة إدارة Logixa.</p><button onClick={() => window.location.reload()} className="mt-5 rounded-xl bg-[#9A2634] px-5 py-3 text-sm font-bold text-white">إعادة التحقق</button></div></main>;
  }
  if (checkingSession || cachedUser) {
    return <main className="falcon-public grid min-h-screen place-items-center bg-[#120C0D] text-[#F7F0E7]"><div className="text-center"><div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-[#C49A52] border-t-transparent"/><p className="text-sm font-bold">جارٍ التحقق من الجلسة وتوجيهك إلى مساحة عملك...</p></div></main>;
  }

  return (
    <main className="falcon-public min-h-screen text-[#F7F0E7] overflow-x-hidden" dir="rtl">
      {/* Header */}
      <header className="sticky top-0 z-50 border-b border-[#C49A52]/20 bg-[#120C0D]/78 backdrop-blur-2xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="relative h-12 w-12 overflow-hidden rounded-xl border border-[#C49A52]/45 bg-[#1A1112] shadow-lg shadow-[#5B1D25]/30">
              <Image src="/falcon-emblem.webp" alt="شعار Falcon" fill sizes="48px" className="object-contain p-0.5" priority />
            </div>
            <div>
              <div className="text-base font-black tracking-tight">Falcon ERP</div>
              <div className="text-[10px] text-[#B8A797]">من Logixa Digital Systems</div>
            </div>
          </div>
          <nav className="hidden items-center gap-7 text-sm text-[#D8C9B8] md:flex">
            <a href="#features" className="hover:text-[#F5DCA9]">المزايا</a>
            <a href="#industries" className="hover:text-[#F5DCA9]">مجالات العمل</a>
            <a href="#isolation" className="hover:text-[#F5DCA9]">الأمان والعزل</a>
            <a href="#pricing" className="hover:text-[#F5DCA9]">الأسعار</a>
            <a href="#apps" className="hover:text-[#F5DCA9]">التطبيقات القادمة</a>
            <a href="#about" className="hover:text-[#F5DCA9]">عن الشركة</a>
          </nav>
          <div className="flex shrink-0 items-center gap-2">
            <Link href="/login" className="px-2 text-xs font-bold text-[#D8C9B8] transition hover:text-[#F5DCA9] sm:px-3 sm:text-sm">دخول</Link>
            <Link href="/register"><Button size="sm" className="bg-[#9E2937] px-3 text-xs hover:bg-[#B63843] sm:px-4 sm:text-sm"><span className="sm:hidden">ابدأ الآن</span><span className="hidden sm:inline">ابدأ تجربتك</span></Button></Link>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="relative px-5 pb-20 pt-16 sm:pt-24">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_72%_18%,rgba(158,41,55,.24),transparent_46%),radial-gradient(circle_at_18%_72%,rgba(196,154,82,.12),transparent_42%)]" />
        <div className="relative mx-auto grid max-w-7xl items-center gap-12 lg:grid-cols-2">
          <div className="space-y-7 falcon-reveal">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#C49A52]/30 bg-[#9E2937]/12 px-4 py-2 text-xs font-bold text-[#E8C98C]">
              <Sparkles className="h-4 w-4" /> منظومة واحدة لإدارة التفاصيل التي تصنع نجاح منشأتك
            </div>
            <h1 className="text-4xl font-black leading-[1.25] tracking-tight sm:text-5xl lg:text-6xl">
              إدارة أوضح. قرارات أدق.<span className="block bg-gradient-to-l from-[#F1D59A] via-[#C49A52] to-[#B33B42] bg-clip-text text-transparent">ونمو تقدر تتابعه بالأرقام</span>
            </h1>
            <p className="max-w-xl text-lg leading-relaxed text-[#D8C9B8]">
              من أول فاتورة وحتى متابعة الأرباح والمخزون، اجمع إدارة المبيعات والمشتريات والحسابات والموظفين في مكان واحد. Falcon ERP تساعدك تشوف صورة أوضح عن نشاطك، وتتابع فروعك، وتبني قراراتك على بيانات منظمة.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Link href="/register">
                <Button size="lg" className="h-12 gap-2 bg-[#9E2937] px-6 text-base hover:bg-[#B63843]">
                  ابدأ تجربة مجانية 48 ساعة <ArrowLeft className="h-5 w-5" />
                </Button>
              </Link>
              <a href={WHATSAPP} target="_blank" rel="noreferrer">
                <Button size="lg" variant="outline" className="h-12 gap-2 border-[#C49A52]/30 bg-[#2A1C1D]/65 px-6 text-base text-[#FFF8EE] hover:bg-[#3A2828]/70">
                  <MessageCircle className="h-5 w-5 text-[#68D2A7]" /> تواصل معنا
                </Button>
              </a>
            </div>
            <div className="flex flex-wrap gap-5 text-sm text-[#B8A797]">
              <span className="flex items-center gap-2"><Check className="h-4 w-4 text-[#68D2A7]" /> لا بطاقة ائتمان مطلوبة</span>
              <span className="flex items-center gap-2"><Check className="h-4 w-4 text-[#68D2A7]" /> تجربة كاملة 48 ساعة</span>
              <span className="flex items-center gap-2"><Check className="h-4 w-4 text-[#68D2A7]" /> بياناتك مملوكة لك بالكامل</span>
            </div>
            {publicSettings.displayed_user_count > 0 && (
              <div className="falcon-glass inline-flex items-center gap-3 rounded-2xl px-4 py-3">
                <div className="grid h-10 w-10 place-items-center rounded-xl bg-[#C49A52]/15 text-[#E8C98C]"><Users className="h-5 w-5"/></div>
                <div><div className="text-xl font-black tabular-nums">{new Intl.NumberFormat('ar-EG').format(publicSettings.displayed_user_count)}+</div><div className="text-xs text-[#C8B7A7]">مستخدمًا ضمن مجتمع Falcon</div></div>
              </div>
            )}
          </div>
          <div className="relative">
            <div className="rounded-3xl border border-[#C49A52]/20 bg-[#2A1C1D]/65 p-3 shadow-2xl backdrop-blur">
              <div className="rounded-2xl bg-[#1B1314] p-5">
                <div className="mb-5 flex items-center justify-between">
                  <div className="text-sm font-black">لوحة متابعة — مثال توضيحي</div>
                  <span className="rounded-full bg-[#1D8B69]/15 px-3 py-1 text-[10px] font-bold text-[#68D2A7]">نموذج توضيحي</span>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[
                    ['مبيعات اليوم', '12,480', Wallet, 'text-[#68D2A7]'],
                    ['المشتريات', '6,240', ReceiptText, 'text-[#D9B36C]'],
                    ['أصناف المخزون', '517', Boxes, 'text-[#E6C17C]'],
                    ['أرصدة الخزينة', '2,325', CreditCard, 'text-[#D6B16E]']
                  ].map(([label, value, Icon, color]: any) => (
                    <div key={label as string} className="rounded-xl border border-[#C49A52]/20 bg-[#2A1C1D]/65 p-3">
                      <Icon className={`h-4 w-4 ${color}`} />
                      <div className="mt-2 text-lg font-black">{value as string}</div>
                      <div className="text-[10px] text-[#B8A797]">{label as string}</div>
                    </div>
                  ))}
                </div>
                <div className="mt-4 space-y-2">
                  {['عملية بيع — كاش', 'توريد مورد — فاتورة', 'تسوية خزينة'].map((t, i) => (
                    <div key={t} className="flex items-center justify-between rounded-lg bg-[#2A1C1D]/65 px-3 py-2 text-xs">
                      <span className="text-[#D8C9B8]">{t}</span>
                      <span className="font-bold text-slate-200">{['+ 250 ج', '− 120 ج', 'تمت'][i]}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="px-5 py-20">
        <div className="mx-auto max-w-7xl">
          <div className="mb-12 text-center">
            <h2 className="text-3xl font-black sm:text-4xl">كل ما تحتاجه إدارة مؤسستك</h2>
            <p className="mt-3 text-[#B8A797]">ثمانية أنظمة في منظومة واحدة — بلا تكرار بيانات وبلا فجوات.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {features.map((f) => (
              <div key={f.title} className="falcon-glass falcon-reveal group rounded-2xl border border-[#C49A52]/20 bg-[#2A1C1D]/65 p-5 transition hover:-translate-y-1 hover:border-[#C49A52]/55 hover:shadow-[0_20px_45px_rgba(0,0,0,.28)]">
                <div className="grid h-11 w-11 place-items-center rounded-xl bg-[#9E2937]/15 text-[#D9B36C]">
                  <f.icon className="h-5 w-5" />
                </div>
                <h3 className="mt-4 text-base font-black">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[#B8A797]">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Industries */}
      <section id="industries" className="px-5 py-16">
        <div className="falcon-glass mx-auto max-w-7xl rounded-3xl p-7 sm:p-10">
          <div className="max-w-2xl">
            <span className="text-xs font-black tracking-wide text-[#D9B36C]">مرونة تناسب طبيعة نشاطك</span>
            <h2 className="mt-3 text-3xl font-black">منظومة واحدة… وتجربة تناسب مجالك</h2>
            <p className="mt-3 leading-7 text-[#C8B7A7]">اختر مجال منشأتك عند إنشاء الحساب، لتظهر لك المصطلحات والأدوات الأقرب لطريقة عملك. ويمكنك إدارة بيانات نشاطك من مساحة عمل واحدة.</p>
          </div>
          <div className="mt-7 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {[
              'التجارة العامة والجملة والتجزئة',
              'السوبر ماركت والأغذية',
              'الصيدليات والمستلزمات الطبية',
              'الملابس والأزياء',
              'الإلكترونيات والهواتف',
              'مواد البناء والأدوات',
              'المطاعم وخدمات الأغذية',
              'المقاهي والكافيهات',
              'التعليم والتدريب',
              'الديكور والتشطيبات',
              'الخدمات المهنية',
              'أنشطة تجارية أخرى',
            ].map((industry, index) => (
              <div key={industry} className={`falcon-glass falcon-reveal rounded-xl px-3 py-3 text-sm font-bold text-[#E8D7BD]`}>
                <span className="ml-2 text-[#D9B36C]">✦</span>{industry}
              </div>
            ))}
          </div>
          <div className="mt-7">
            <Link href="/register"><Button className="bg-[#9A2634] text-white hover:bg-[#B23845]">اختر مجال منشأتك <ArrowLeft className="mr-2 h-4 w-4"/></Button></Link>
          </div>
        </div>
      </section>

      {/* Isolation */}
      <section id="isolation" className="px-5 py-20">
        <div className="mx-auto max-w-7xl">
          <div className="grid items-center gap-10 rounded-3xl border border-[#C49A52]/20 bg-gradient-to-bl from-[#9E2937]/18 to-[#C49A52]/8 p-8 lg:grid-cols-2 lg:p-12">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full bg-[#1D8B69]/15 px-3 py-1 text-xs font-bold text-[#68D2A7]">
                <LockKeyhole className="h-4 w-4" /> هيكل المنشأة والصلاحيات
              </div>
              <h2 className="mt-5 text-3xl font-black leading-snug">منشأتك في مكان واحد. وفروعك تحت سيطرتك.</h2>
              <p className="mt-4 text-[#D8C9B8]">
                كل حساب مالك مرتبط بمنشأة واحدة، ويمكن للمالك إنشاء فروعها وإدارتها. الموظفون يُربطون بفرع داخل المنشأة، وتُدار صلاحياتهم بحسب دورهم ونطاق فرعهم.
              </p>
              <ul className="mt-6 space-y-3 text-sm">
                {['حساب المالك ← منشأة واحدة', 'المنشأة ← عدة فروع', 'الموظف مرتبط بفرع محدد', 'صلاحيات حسب الدور الوظيفي'].map((x) => (
                  <li key={x} className="flex items-center gap-3"><Check className="h-4 w-4 text-[#68D2A7]" /> {x}</li>
                ))}
              </ul>
            </div>
            <div className="space-y-3">
              {[
                { icon: Users, title: 'الحساب', desc: 'المالك مسؤول عن منشأة واحدة.' },
                { icon: Building2, title: 'المنشأة', desc: 'كيان مستقل بعملائه وموردينه وإعداداته.' },
                { icon: Store, title: 'الفرع', desc: 'مخزون ومبيعات ومشتريات ومصروفات لكل فرع.' }
              ].map((x, i) => (
                <div key={x.title} className="flex items-start gap-4 rounded-2xl border border-[#C49A52]/20 bg-[#120C0D]/60 p-4">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#3A2828]/70"><x.icon className="h-5 w-5 text-[#D9B36C]" /></div>
                  <div><div className="font-black">{x.title}</div><div className="text-sm text-[#B8A797]">{x.desc}</div></div>
                  {i < 2 && <ChevronLeft className="mr-auto mt-3 h-4 w-4 text-[#79685D]" />}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="px-5 py-20">
        <div className="mx-auto max-w-4xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full bg-[#C49A52]/15 px-4 py-2 text-xs font-bold text-[#E6C17C]">
            <Timer className="h-4 w-4" /> تجربة مجانية 48 ساعة
          </div>
          <h2 className="mt-5 text-3xl font-black sm:text-4xl">ابدأ مجانًا، ثم اشترك بثقة</h2>
          <p className="mt-3 text-[#B8A797]">بدون التزام في البداية — جرّب المنظومة كاملة لمدة يومين، وبعدها تختار الاستمرار.</p>
          <div className="mx-auto mt-10 grid max-w-5xl gap-6 text-right md:grid-cols-2">
            {/* Monthly plan: activation is part of this plan, not a third plan. */}
            <article className="relative overflow-hidden rounded-3xl border border-[#A83A43]/55 bg-gradient-to-br from-[#2B1719] via-[#211416] to-[#171011] p-7 shadow-xl shadow-[#5B1D25]/15 sm:p-9">
              <div className="absolute right-0 top-0 h-1 w-full bg-gradient-to-l from-[#D6B16E] via-[#A83A43] to-transparent" />
              <div className="inline-flex items-center rounded-full border border-[#C49A52]/30 bg-[#C49A52]/10 px-3 py-1 text-xs font-bold text-[#E8C98C]">الاشتراك الشهري</div>
              <h3 className="mt-5 text-2xl font-black text-[#F7F0E7]">ابدأ باشتراك شهري</h3>
              <p className="mt-2 text-sm leading-7 text-[#C8B7A7]">رسوم التفعيل تُدفع مرة واحدة عند بداية الاشتراك، ثم تجديد شهري ثابت.</p>
              <div className="mt-7 rounded-2xl border border-[#C49A52]/20 bg-black/15 p-5">
                <div className="text-sm font-semibold text-[#C8B7A7]">رسوم التفعيل لأول مرة</div>
                <div className="mt-1 text-4xl font-black tracking-tight text-[#F7F0E7]">900 <span className="text-base font-bold text-[#D6B16E]">ج.م</span></div>
                <div className="mt-5 border-t border-[#C49A52]/15 pt-4">
                  <div className="text-sm font-semibold text-[#C8B7A7]">التجديد كل شهر</div>
                  <div className="mt-1 text-3xl font-black text-[#E4BD78]">200 <span className="text-base font-bold text-[#C8B7A7]">ج.م / شهر</span></div>
                </div>
              </div>
              <ul className="mt-6 space-y-3 text-sm text-[#E7DCCE]">
                {['تجربة مجانية لمدة 48 ساعة قبل الاشتراك', 'رسوم التفعيل 900 جنيه مرة واحدة', '200 جنيه في بداية كل شهر تجديد', 'إدارة المنشأة والفروع والمستخدمين وفق صلاحيات الحساب'].map((x) => (
                  <li key={x} className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#D6B16E]" /> {x}</li>
                ))}
              </ul>
            </article>

            {/* Annual plan: one upfront annual payment, renewed yearly. */}
            <article className="relative overflow-hidden rounded-3xl border border-[#C49A52]/65 bg-gradient-to-br from-[#302516] via-[#211A14] to-[#171111] p-7 shadow-xl shadow-[#8A642A]/15 sm:p-9">
              <div className="absolute right-0 top-0 h-1 w-full bg-gradient-to-l from-[#F0D49B] via-[#C49A52] to-transparent" />
              <div className="inline-flex items-center rounded-full border border-[#C49A52]/35 bg-[#C49A52]/12 px-3 py-1 text-xs font-bold text-[#F0D49B]">الاشتراك السنوي</div>
              <h3 className="mt-5 text-2xl font-black text-[#F7F0E7]">اشتراك سنة كاملة</h3>
              <p className="mt-2 text-sm leading-7 text-[#D2C1A7]">دفعة واحدة تغطي 12 شهرًا كاملة، ويتجدد الاشتراك بنفس القيمة كل سنة.</p>
              <div className="mt-7 rounded-2xl border border-[#C49A52]/25 bg-black/15 p-5">
                <div className="text-sm font-semibold text-[#D2C1A7]">قيمة الاشتراك السنوي</div>
                <div className="mt-1 text-4xl font-black tracking-tight text-[#F5D99B]">3,000 <span className="text-base font-bold text-[#D2C1A7]">ج.م</span></div>
                <div className="mt-2 text-xs text-[#BBA783]">تُدفع مقدمًا عند بداية السنة</div>
                <div className="mt-5 border-t border-[#C49A52]/20 pt-4">
                  <div className="text-sm font-semibold text-[#D2C1A7]">التجديد كل سنة</div>
                  <div className="mt-1 text-3xl font-black text-[#F0D49B]">3,000 <span className="text-base font-bold text-[#D2C1A7]">ج.م / سنة</span></div>
                </div>
              </div>
              <ul className="mt-6 space-y-3 text-sm text-[#E7DCCE]">
                {['3,000 جنيه عند بداية الاشتراك', 'تغطية اشتراك لمدة 12 شهرًا كاملة', '3,000 جنيه عند بداية كل سنة تجديد', 'إدارة المنشأة والفروع والمستخدمين وفق صلاحيات الحساب'].map((x) => (
                  <li key={x} className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#D6B16E]" /> {x}</li>
                ))}
              </ul>
            </article>
          </div>
          <div className="mt-8">
            <a href={WHATSAPP} target="_blank" rel="noreferrer">
              <Button size="lg" className="h-12 gap-2 bg-[#087F5B] px-7 hover:bg-[#07966B]">
                <MessageCircle className="h-5 w-5" /> فعّل حسابك عبر واتساب
              </Button>
            </a>
          </div>
        </div>
      </section>

      {/* Upcoming clients */}
      <section id="apps" className="px-5 py-16">
        <div className="mx-auto grid max-w-7xl gap-6 rounded-3xl border border-[#C49A52]/25 bg-gradient-to-bl from-[#2A1C1D]/90 via-[#211516]/90 to-[#151011] p-7 shadow-[0_25px_80px_rgba(0,0,0,.28)] sm:p-10 lg:grid-cols-[1.2fr_.8fr] lg:items-center">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-[#C49A52]/30 bg-[#C49A52]/10 px-3 py-1.5 text-xs font-bold text-[#E8C98C]"><Sparkles className="h-3.5 w-3.5"/> القادم من Falcon ERP</span>
            <h2 className="mt-4 text-2xl font-black leading-tight sm:text-3xl">تجربتك تمتد معك… من المكتب إلى أي مكان</h2>
            <p className="mt-3 max-w-2xl text-sm leading-7 text-[#C8B7A7]">نعمل على تجهيز تطبيقات مخصصة للهاتف والكمبيوتر لتسهيل الوصول إلى أعمالك من الأجهزة المختلفة. سيتم الإعلان عن موعد الإتاحة والتفاصيل فور جاهزيتها.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-[#C49A52]/20 bg-black/20 p-5"><div className="mb-4 grid h-11 w-11 place-items-center rounded-xl bg-[#9A2937]/20 text-[#E0BD79]"><Phone className="h-5 w-5"/></div><div className="font-black">تطبيق الهاتف</div><div className="mt-1 text-xs text-[#AFA092]">قريبًا</div></div>
            <div className="rounded-2xl border border-[#C49A52]/20 bg-black/20 p-5"><div className="mb-4 grid h-11 w-11 place-items-center rounded-xl bg-[#9A2937]/20 text-[#E0BD79]"><Server className="h-5 w-5"/></div><div className="font-black">برنامج الكمبيوتر</div><div className="mt-1 text-xs text-[#AFA092]">قريبًا</div></div>
          </div>
        </div>
      </section>

      {/* About */}
      <section id="about" className="px-5 py-20">
        <div className="falcon-glass falcon-reveal mx-auto grid max-w-7xl items-center gap-10 rounded-3xl border border-[#C49A52]/20 bg-[#2A1C1D]/65 p-8 lg:grid-cols-2 lg:p-12">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-bold text-[#D9B36C]"><Server className="h-4 w-4" /> من تطوير</div>
            <h2 className="mt-4 text-3xl font-black">Logixa Digital Systems</h2>
            <p className="mt-2 text-lg font-bold text-[#D8C9B8]">شركة خدمات برمجية</p>
            <p className="mt-5 leading-relaxed text-[#D8C9B8]">
              نبني حلولًا برمجية متكاملة للشركات: منظومات إدارة، تطبيقات، وربط الأنظمة ببعضها. هدفنا أن تكون أدارتك اليومية أسهل وأسرع وأدق، مع بيانات تثق فيها وقرارات تعتمد عليها.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href={WHATSAPP} target="_blank" rel="noreferrer"><Button variant="outline" className="border-[#C49A52]/30 bg-[#2A1C1D]/65 text-[#FFF8EE]">تواصل مع الشركة</Button></a>
              <Link href="/register"><Button className="bg-[#9E2937] hover:bg-[#B63843]">ابدأ الآن</Button></Link>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              ['حلول متكاملة', 'من الفكرة إلى التشغيل والدعم.'],
              ['أمان أولًا', 'عزل بيانات وصلاحيات دقيقة.'],
              ['تطور مستمر', 'تحديثات وتحسينات دورية.'],
              ['دعم مباشر', 'تواصل مع فريقنا عبر واتساب.']
            ].map(([t, d]) => (
              <div key={t} className="rounded-2xl border border-[#C49A52]/20 bg-[#120C0D]/50 p-5">
                <div className="font-black">{t}</div>
                <div className="mt-2 text-sm text-[#B8A797]">{d}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="px-5 py-20">
        <div className="mx-auto max-w-4xl rounded-3xl bg-gradient-to-l from-[#8D202E] via-[#A52D3A] to-[#C49A52] p-10 text-center shadow-2xl">
          <Play className="mx-auto h-8 w-8 text-[#FFF8EE]/80" />
          <h2 className="mt-4 text-3xl font-black">جاهز تدير مؤسستك بثقة؟</h2>
          <p className="mt-2 text-[#FFF8EE]/80">48 ساعة تجربة كاملة — بدون بطاقة ائتمان.</p>
          <Link href="/register"><Button size="lg" className="mt-6 h-12 bg-white px-8 font-black text-[#7F202C] hover:bg-slate-100">أنشئ حسابك الآن</Button></Link>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-[#C49A52]/20 px-5 py-8">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 text-sm text-[#B8A797]">
          <div className="flex items-center gap-2"><Layers3 className="h-5 w-5 text-[#D9B36C]" /> Falcon ERP — Logixa Digital Systems</div>
          <div className="flex items-center gap-5">
            <Link href="/login" className="hover:text-[#F5DCA9]">دخول المنظومة</Link>
            <Link href="/register" className="hover:text-[#F5DCA9]">حساب جديد</Link>
            <a href={WHATSAPP} target="_blank" rel="noreferrer" className="hover:text-[#F5DCA9]">واتساب: 01034145441</a>
          </div>
          <div>© {new Date().getFullYear()} Logixa Digital Systems</div>
          <div className="flex items-center gap-2">
            {publicSettings.facebook_page_url && publicSettings.public_likes_enabled && (
              <a href={publicSettings.facebook_page_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-full border border-[#C49A52]/25 px-3 py-2 text-xs text-[#E8C98C] transition hover:bg-[#C49A52]/10">
                <ThumbsUp className="h-4 w-4"/> تابع صفحتنا
              </a>
            )}
            <button type="button" onClick={() => void shareSite()} className="inline-flex items-center gap-2 rounded-full border border-[#C49A52]/25 px-3 py-2 text-xs text-[#E8C98C] transition hover:bg-[#C49A52]/10">
              <Share2 className="h-4 w-4"/> شارك Falcon
            </button>
            {shareFeedback && <span role="status" className="text-xs text-[#68D2A7]">{shareFeedback}</span>}
          </div>
        </div>
      </footer>
    </main>
  );
}
