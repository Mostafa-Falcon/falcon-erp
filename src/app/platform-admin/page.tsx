'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/core/supabase/supabase_client';
import { Building2, CheckCircle2, Clock3, Ban, ArrowLeft, Users, Settings2, ClipboardList, Activity, ShieldCheck } from 'lucide-react';

type Overview = { summary: { total: number; active: number; trials: number; suspended: number } };

export default function PlatformAdminOverviewPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const { data: session } = await supabase.auth.getSession();
      const token = session.session?.access_token;
      if (!token) throw new Error('انتهت جلسة مسؤول المنصة. سجّل الدخول مرة أخرى.');
      const response = await fetch('/api/platform-admin', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر تحميل ملخص المنصة.');
      setData(result);
    } catch (err) { setError(err instanceof Error ? err.message : 'تعذر تحميل الملخص.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const cards = [
    { label: 'إجمالي المنشآت', value: data?.summary.total ?? 0, icon: Building2 },
    { label: 'اشتراكات نشطة', value: data?.summary.active ?? 0, icon: CheckCircle2 },
    { label: 'حسابات تجريبية', value: data?.summary.trials ?? 0, icon: Clock3 },
    { label: 'منشآت معلقة', value: data?.summary.suspended ?? 0, icon: Ban },
  ];
  const shortcuts = [
    { href: '/platform-admin/organizations', label: 'إدارة المنشآت والاشتراكات', description: 'عرض الحسابات، التفعيل، التجديد، والتعليق.', icon: Users },
    { href: '/platform-admin/accounts', label: 'الحسابات والصلاحيات', description: 'عرض الحسابات وتفاصيلها وتعديل أدوار المستخدمين وإدارة مسؤولي المنصة.', icon: Users },
    { href: '/platform-admin/health', label: 'صحة النظام والتنبيهات', description: 'فحص اتصال الخدمات ومراجعة مؤشرات الصلاحيات والجداول.', icon: Activity },
    { href: '/platform-admin/settings', label: 'إعدادات الموقع الخارجي', description: 'إدارة الأرقام التسويقية وروابط التواصل.', icon: Settings2 },
    { href: '/platform-admin/audit', label: 'سجل تدقيق المنصة', description: 'مراجعة الإجراءات الإدارية وتوقيتها والجهة المتأثرة.', icon: ClipboardList },
  ];

  return <div className="mx-auto w-full max-w-[1500px] space-y-7 px-4 py-5 sm:px-6 lg:px-8">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-bold tracking-widest text-[#C49A52]">PLATFORM OVERVIEW</p><h1 className="mt-2 text-2xl font-black">نظرة عامة</h1><p className="mt-1 text-sm text-[#BBAA9B]">ملخص تشغيلي سريع وروابط مباشرة لأقسام الإدارة.</p></div><button onClick={() => void load()} className="rounded-xl border border-[#C49A52]/25 px-4 py-2 text-sm text-[#E8D7BD] hover:bg-white/5">تحديث البيانات</button></div>
    {error ? <div className="rounded-xl border border-red-400/25 bg-red-500/10 p-4 text-sm text-red-200">{error}</div> : null}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{cards.map((card) => <div key={card.label} className="rounded-2xl border border-[#C49A52]/15 bg-[#1A1213] p-5"><div className="flex items-center justify-between text-sm text-[#BBAA9B]"><span>{card.label}</span><card.icon className="h-5 w-5 text-[#D6B16E]"/></div><p className="mt-4 text-3xl font-black tabular-nums">{loading ? '—' : new Intl.NumberFormat('ar-EG').format(card.value)}</p></div>)}</div>
    <section><h2 className="mb-3 text-lg font-black">الأقسام الرئيسية</h2><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{shortcuts.map((item) => <Link key={item.href} href={item.href} className="group rounded-2xl border border-white/10 bg-[#1A1213] p-5 transition hover:border-[#C49A52]/40 hover:bg-[#211617]"><div className="flex items-center justify-between"><span className="grid h-10 w-10 place-items-center rounded-xl bg-[#C49A52]/10 text-[#D6B16E]"><item.icon className="h-5 w-5"/></span><ArrowLeft className="h-4 w-4 text-[#8E7C70] transition group-hover:-translate-x-1 group-hover:text-[#D6B16E]"/></div><h3 className="mt-4 font-black">{item.label}</h3><p className="mt-2 text-sm leading-6 text-[#A99789]">{item.description}</p></Link>)}</div></section>
    <p className="rounded-xl border border-white/5 bg-[#171011] px-4 py-3 text-xs leading-6 text-[#9B887A]">تعرض لوحة الإطلاق بيانات إدارة المنصة فقط. تفاصيل مبيعات المنشآت وبياناتها التشغيلية ليست جزءًا من لوحة مسؤول المنصة.</p>
  </div>;
}
