'use client';

import React from 'react';
import Link from 'next/link';
import {
  ArrowLeft, Building2, Check, ChevronLeft, Clock3, ShieldCheck, Store,
  Zap, WifiOff, BarChart3, ReceiptText, Boxes, Wallet, Users, MessageCircle,
  Server, LockKeyhole, Timer, CreditCard, Sparkles, Play, Layers3
} from 'lucide-react';
import { Button } from '@/components/ui/button';

const WHATSAPP = 'https://wa.me/201034145441?text=' + encodeURIComponent('مرحبًا، أود تفعيل حساب Falcon ERP ومعرفة خطوات الاشتراك');

const features = [
  { icon: WifiOff, title: 'يعمل بدون إنترنت', desc: 'مبيعاتك ومشترياتك لا تتوقف. كل عملية تُحفظ محليًا وتُزامن تلقائيًا عند عودة الاتصال.' },
  { icon: Zap, title: 'تحديث لحظي', desc: 'Realtime متزامن على كل الأجهزة — المخزون والخزينة تتحدث فورًا في كل الفروع.' },
  { icon: ReceiptText, title: 'محاسبة متكاملة', desc: 'قيود يومية آلية، أرصدة حسابات، دفاتر موردين وعملاء، وتقارير مالية جاهزة.' },
  { icon: Boxes, title: 'مخزون تحت السيطرة', desc: 'أصناف، وحدات، تشغيلات، تواريخ انتهاء، تنبيهات نقص، وجرد دقيق لكل فرع.' },
  { icon: Store, title: 'كل فرع مستقل', desc: 'لكل فرع أصنافه ومبيعاته ومشترياته ومصروفاته — لا تتداخل البيانات بين الفروع أبدًا.' },
  { icon: Building2, title: 'منشآت متعددة', desc: 'حساب واحد يدير أكثر من منشأة، ولكل منشأة فروعها ومستخدموها وصلاحياتها.' },
  { icon: ShieldCheck, title: 'عزل تام للبيانات', desc: 'المالك يرى منشآته فقط، والموظف يرى فرعه فقط. حماية RLS على مستوى قاعدة البيانات.' },
  { icon: BarChart3, title: 'قرارات مبنية على أرقام', desc: 'لوحات تحكم وتقارير مبيعات وأرباح ومخزون وتدفقات نقدية في مكان واحد.' }
];

export default function LandingPage() {
  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 overflow-x-hidden" dir="rtl">
      {/* Header */}
      <header className="sticky top-0 z-50 border-b border-white/10 bg-slate-950/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-indigo-500 to-fuchsia-600 shadow-lg shadow-indigo-500/30">
              <Layers3 className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="text-base font-black tracking-tight">Falcon ERP</div>
              <div className="text-[10px] text-slate-400">من Logixa Digital Systems</div>
            </div>
          </div>
          <nav className="hidden items-center gap-7 text-sm text-slate-300 md:flex">
            <a href="#features" className="hover:text-white">المزايا</a>
            <a href="#isolation" className="hover:text-white">الأمان والعزل</a>
            <a href="#pricing" className="hover:text-white">الأسعار</a>
            <a href="#about" className="hover:text-white">عن الشركة</a>
          </nav>
          <div className="flex items-center gap-2">
            <Link href="/login"><Button variant="ghost" className="text-slate-200 hover:text-white">تسجيل الدخول</Button></Link>
            <Link href="/register"><Button className="bg-indigo-600 hover:bg-indigo-500">ابدأ تجربتك</Button></Link>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="relative px-5 pb-20 pt-20">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_70%_20%,rgba(99,102,241,.25),transparent_45%),radial-gradient(circle_at_20%_70%,rgba(217,70,239,.14),transparent_40%)]" />
        <div className="relative mx-auto grid max-w-7xl items-center gap-12 lg:grid-cols-2">
          <div className="space-y-7">
            <div className="inline-flex items-center gap-2 rounded-full border border-indigo-400/30 bg-indigo-500/10 px-4 py-2 text-xs font-bold text-indigo-200">
              <Sparkles className="h-4 w-4" /> الإصدار 2.5 — منظومة إدارة المؤسسات
            </div>
            <h1 className="text-4xl font-black leading-[1.25] tracking-tight sm:text-5xl lg:text-6xl">
              إدارة مؤسستك كلها<span className="block bg-gradient-to-l from-indigo-400 to-fuchsia-400 bg-clip-text text-transparent">من شاشة واحدة، وفي أي مكان</span>
            </h1>
            <p className="max-w-xl text-lg leading-relaxed text-slate-300">
              مبيعات، مشتريات، مخزون، محاسبة وفروع — في منظومة واحدة تعمل بالإنترنت وبدونه. صُممت للشركات التي تكبر: حساب واحد، منشآت متعددة، وكل فرع ببياناته المستقلة تمامًا.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Link href="/register">
                <Button size="lg" className="h-12 gap-2 bg-indigo-600 px-6 text-base hover:bg-indigo-500">
                  ابدأ تجربة مجانية 48 ساعة <ArrowLeft className="h-5 w-5" />
                </Button>
              </Link>
              <a href={WHATSAPP} target="_blank" rel="noreferrer">
                <Button size="lg" variant="outline" className="h-12 gap-2 border-white/20 bg-white/5 px-6 text-base text-white hover:bg-white/10">
                  <MessageCircle className="h-5 w-5 text-emerald-400" /> تواصل معنا
                </Button>
              </a>
            </div>
            <div className="flex flex-wrap gap-5 text-sm text-slate-400">
              <span className="flex items-center gap-2"><Check className="h-4 w-4 text-emerald-400" /> لا بطاقة ائتمان مطلوبة</span>
              <span className="flex items-center gap-2"><Check className="h-4 w-4 text-emerald-400" /> تجربة كاملة 48 ساعة</span>
              <span className="flex items-center gap-2"><Check className="h-4 w-4 text-emerald-400" /> بياناتك مملوكة لك بالكامل</span>
            </div>
          </div>
          <div className="relative">
            <div className="rounded-3xl border border-white/10 bg-white/5 p-3 shadow-2xl backdrop-blur">
              <div className="rounded-2xl bg-slate-900 p-5">
                <div className="mb-5 flex items-center justify-between">
                  <div className="text-sm font-black">نظرة عامة — الفرع الرئيسي</div>
                  <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-[10px] font-bold text-emerald-300">متصل • Realtime</span>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[
                    ['مبيعات اليوم', '12,480', Wallet, 'text-emerald-300'],
                    ['المشتريات', '6,240', ReceiptText, 'text-indigo-300'],
                    ['أصناف المخزون', '517', Boxes, 'text-amber-300'],
                    ['أرصدة الخزينة', '2,325', CreditCard, 'text-fuchsia-300']
                  ].map(([label, value, Icon, color]: any) => (
                    <div key={label as string} className="rounded-xl border border-white/10 bg-white/5 p-3">
                      <Icon className={`h-4 w-4 ${color}`} />
                      <div className="mt-2 text-lg font-black">{value as string}</div>
                      <div className="text-[10px] text-slate-400">{label as string}</div>
                    </div>
                  ))}
                </div>
                <div className="mt-4 space-y-2">
                  {['عملية بيع — كاش', 'توريد مورد — فاتورة', 'تسوية خزينة'].map((t, i) => (
                    <div key={t} className="flex items-center justify-between rounded-lg bg-white/5 px-3 py-2 text-xs">
                      <span className="text-slate-300">{t}</span>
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
            <p className="mt-3 text-slate-400">ثمانية أنظمة في منظومة واحدة — بلا تكرار بيانات وبلا فجوات.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {features.map((f) => (
              <div key={f.title} className="group rounded-2xl border border-white/10 bg-white/5 p-5 transition hover:border-indigo-400/40 hover:bg-white/[0.07]">
                <div className="grid h-11 w-11 place-items-center rounded-xl bg-indigo-500/15 text-indigo-300">
                  <f.icon className="h-5 w-5" />
                </div>
                <h3 className="mt-4 text-base font-black">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Isolation */}
      <section id="isolation" className="px-5 py-20">
        <div className="mx-auto max-w-7xl">
          <div className="grid items-center gap-10 rounded-3xl border border-white/10 bg-gradient-to-bl from-indigo-500/10 to-fuchsia-500/5 p-8 lg:grid-cols-2 lg:p-12">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-bold text-emerald-300">
                <LockKeyhole className="h-4 w-4" /> عزل على مستوى قاعدة البيانات
              </div>
              <h2 className="mt-5 text-3xl font-black leading-snug">حسابك. منشآتك. فروعك. ولا شيء غيرها.</h2>
              <p className="mt-4 text-slate-300">
                المالك يفتح منشآته فقط ويتحكم فيها بالكامل. كل منشأة لها فروع، وكل فرع كيان مستقل بأصنافه ومبيعاته ومشترياته ومصروفاته. الموظف تابع لفرعه — لا يرى غيره. القواعد مطبقة داخل Supabase RLS، مش بس في الواجهة.
              </p>
              <ul className="mt-6 space-y-3 text-sm">
                {['حساب واحد → عدة منشآت', 'منشأة ← فروع مستقلة بالكامل', 'الموظف مرتبط بفرعه فقط', 'صلاحيات دقيقة لكل مستخدم'].map((x) => (
                  <li key={x} className="flex items-center gap-3"><Check className="h-4 w-4 text-emerald-400" /> {x}</li>
                ))}
              </ul>
            </div>
            <div className="space-y-3">
              {[
                { icon: Users, title: 'الحساب', desc: 'المالك هو صاحب الحساب؛ يرى منشآته فقط.' },
                { icon: Building2, title: 'المنشأة', desc: 'كيان مستقل بعملائه وموردينه وإعداداته.' },
                { icon: Store, title: 'الفرع', desc: 'مخزون ومبيعات ومصروفات منفصلة تمامًا.' }
              ].map((x, i) => (
                <div key={x.title} className="flex items-start gap-4 rounded-2xl border border-white/10 bg-slate-950/60 p-4">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white/10"><x.icon className="h-5 w-5 text-indigo-300" /></div>
                  <div><div className="font-black">{x.title}</div><div className="text-sm text-slate-400">{x.desc}</div></div>
                  {i < 2 && <ChevronLeft className="mr-auto mt-3 h-4 w-4 text-slate-600" />}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="px-5 py-20">
        <div className="mx-auto max-w-4xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full bg-amber-500/15 px-4 py-2 text-xs font-bold text-amber-300">
            <Timer className="h-4 w-4" /> تجربة مجانية 48 ساعة
          </div>
          <h2 className="mt-5 text-3xl font-black sm:text-4xl">ابدأ مجانًا، ثم اشترك بثقة</h2>
          <p className="mt-3 text-slate-400">بدون التزام في البداية — جرّب المنظومة كاملة لمدة يومين، وبعدها تختار الاستمرار.</p>
          <div className="mt-10 grid gap-5 md:grid-cols-2">
            <div className="rounded-3xl border border-white/10 bg-white/5 p-8 text-right">
              <div className="text-sm font-bold text-slate-400">أول اشتراك</div>
              <div className="mt-3 text-5xl font-black">900 <span className="text-xl text-slate-400">ج.م</span></div>
              <p className="mt-3 text-sm text-slate-400">تشغيل فودافون كاش على الرقم</p>
              <div className="mt-4 rounded-xl bg-white/5 px-4 py-3 font-black tracking-wider text-emerald-300" dir="ltr">01034145441</div>
              <p className="mt-3 text-xs text-slate-500">بعد التحويل أرسل إيصال التحويل عبر واتساب للتفعيل.</p>
            </div>
            <div className="rounded-3xl border border-indigo-400/40 bg-indigo-500/10 p-8 text-right">
              <div className="text-sm font-bold text-indigo-200">الاشتراك الشهري</div>
              <div className="mt-3 text-5xl font-black">200 <span className="text-xl text-slate-400">ج.م / شهر</span></div>
              <p className="mt-3 text-sm text-slate-300">تجديد شهري بسيط — بدون رسوم مخفية.</p>
              <div className="mt-6 space-y-2 text-right text-sm">
                {['كل المنشآت والفروع', 'عدد مستخدمين غير محدود', 'تحديثات ودعم مستمر'].map((x) => (
                  <div key={x} className="flex items-center gap-2"><Check className="h-4 w-4 text-emerald-400" /> {x}</div>
                ))}
              </div>
            </div>
          </div>
          <div className="mt-8">
            <a href={WHATSAPP} target="_blank" rel="noreferrer">
              <Button size="lg" className="h-12 gap-2 bg-emerald-600 px-7 hover:bg-emerald-500">
                <MessageCircle className="h-5 w-5" /> فعّل حسابك عبر واتساب
              </Button>
            </a>
          </div>
        </div>
      </section>

      {/* About */}
      <section id="about" className="px-5 py-20">
        <div className="mx-auto grid max-w-7xl items-center gap-10 rounded-3xl border border-white/10 bg-white/5 p-8 lg:grid-cols-2 lg:p-12">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-bold text-indigo-300"><Server className="h-4 w-4" /> من تطوير</div>
            <h2 className="mt-4 text-3xl font-black">Logixa Digital Systems</h2>
            <p className="mt-2 text-lg font-bold text-slate-300">شركة خدمات برمجية</p>
            <p className="mt-5 leading-relaxed text-slate-300">
              نبني حلولًا برمجية متكاملة للشركات: منظومات إدارة، تطبيقات، وربط الأنظمة ببعضها. هدفنا أن تكون أدارتك اليومية أسهل وأسرع وأدق، مع بيانات تثق فيها وقرارات تعتمد عليها.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href={WHATSAPP} target="_blank" rel="noreferrer"><Button variant="outline" className="border-white/20 bg-white/5 text-white">تواصل مع الشركة</Button></a>
              <Link href="/register"><Button className="bg-indigo-600 hover:bg-indigo-500">ابدأ الآن</Button></Link>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              ['حلول متكاملة', 'من الفكرة إلى التشغيل والدعم.'],
              ['أمان أولًا', 'عزل بيانات وصلاحيات دقيقة.'],
              ['تطور مستمر', 'تحديثات وتحسينات دورية.'],
              ['دعم مباشر', 'تواصل مع فريقنا عبر واتساب.']
            ].map(([t, d]) => (
              <div key={t} className="rounded-2xl border border-white/10 bg-slate-950/50 p-5">
                <div className="font-black">{t}</div>
                <div className="mt-2 text-sm text-slate-400">{d}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="px-5 py-20">
        <div className="mx-auto max-w-4xl rounded-3xl bg-gradient-to-l from-indigo-600 to-fuchsia-600 p-10 text-center shadow-2xl">
          <Play className="mx-auto h-8 w-8 text-white/80" />
          <h2 className="mt-4 text-3xl font-black">جاهز تدير مؤسستك بثقة؟</h2>
          <p className="mt-2 text-white/80">48 ساعة تجربة كاملة — بدون بطاقة ائتمان.</p>
          <Link href="/register"><Button size="lg" className="mt-6 h-12 bg-white px-8 font-black text-indigo-700 hover:bg-slate-100">أنشئ حسابك الآن</Button></Link>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-white/10 px-5 py-8">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 text-sm text-slate-400">
          <div className="flex items-center gap-2"><Layers3 className="h-5 w-5 text-indigo-400" /> Falcon ERP — Logixa Digital Systems</div>
          <div className="flex items-center gap-5">
            <Link href="/login" className="hover:text-white">دخول المنظومة</Link>
            <Link href="/register" className="hover:text-white">حساب جديد</Link>
            <a href={WHATSAPP} target="_blank" rel="noreferrer" className="hover:text-white">واتساب: 01034145441</a>
          </div>
          <div>© {new Date().getFullYear()} Logixa Digital Systems</div>
        </div>
      </footer>
    </main>
  );
}
