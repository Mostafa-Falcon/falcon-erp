'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/core/supabase/supabase_client';
import { formatNumber } from '@/lib/format';
import {
  Building2, CheckCircle2, Clock3, Ban, ArrowLeft, Users, Settings2,
  ClipboardList, Activity, RefreshCw, Loader2, ShieldCheck,
} from 'lucide-react';

type Overview = { summary: { total: number; active: number; trials: number; suspended: number } };

export default function PlatformAdminOverviewPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data: session } = await supabase.auth.getSession();
      const token = session.session?.access_token;
      if (!token) throw new Error('انتهت جلسة مسؤول المنصة. سجّل الدخول مرة أخرى.');
      const response = await fetch('/api/platform-admin', {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر تحميل ملخص المنصة.');
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل الملخص.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const cards = [
    { label: 'إجمالي المنشآت', value: data?.summary.total ?? 0, icon: Building2, tone: 'text-[#D6B16E]' },
    { label: 'اشتراكات نشطة', value: data?.summary.active ?? 0, icon: CheckCircle2, tone: 'text-emerald-500' },
    { label: 'حسابات تجريبية', value: data?.summary.trials ?? 0, icon: Clock3, tone: 'text-amber-500' },
    { label: 'منشآت معلقة', value: data?.summary.suspended ?? 0, icon: Ban, tone: 'text-rose-500' },
  ];

  const shortcuts = [
    { href: '/platform-admin/organizations', label: 'المنشآت والاشتراكات', description: 'الحسابات، التفعيل، التجديد، التعليق.', icon: Building2 },
    { href: '/platform-admin/accounts', label: 'الحسابات والصلاحيات', description: 'الأدوار، حالات الحسابات، مسؤولو المنصة.', icon: Users },
    { href: '/platform-admin/health', label: 'صحة النظام', description: 'فحص الخدمات ومؤشرات الصلاحيات.', icon: Activity },
    { href: '/platform-admin/settings', label: 'إعدادات الموقع', description: 'الأرقام التسويقية وروابط التواصل.', icon: Settings2 },
    { href: '/platform-admin/audit', label: 'سجل التدقيق', description: 'الإجراءات الإدارية وتوقيتها.', icon: ClipboardList },
  ];

  return (
    <div dir="rtl" className="mx-auto w-full max-w-[1500px] space-y-8 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-col items-stretch gap-5 rounded-3xl border border-[#C49A52]/20 bg-gradient-to-l from-[#2A1719] via-[#1B1213] to-[#171011] p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:p-7">
        <div className="flex min-w-0 items-center gap-4">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-[#C49A52]/35 bg-[#C49A52]/10 text-[#D6B16E] sm:h-14 sm:w-14"><ShieldCheck className="h-6 w-6 sm:h-7 sm:w-7" /></span>
          <div className="min-w-0">
            <p className="text-[10px] font-black tracking-[0.2em] text-[#C49A52]">مركز القيادة</p>
            <h1 className="mt-1 text-2xl font-black text-[#F7F0E7] sm:text-3xl">نظرة عامة على المنصة</h1>
            <p className="mt-2 text-sm leading-6 text-[#BBAA9B]">ملخص تشغيلي وروابط مباشرة لأقسام إدارة المنظومة.</p>
          </div>
        </div>
        <button onClick={() => void load()} disabled={loading} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-[#C49A52]/35 bg-[#C49A52]/5 px-5 text-sm font-bold text-[#E8D7BD] transition hover:bg-[#C49A52]/15 disabled:opacity-60">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          تحديث البيانات
        </button>
      </header>

      {error ? (
        <div className="rounded-2xl border border-red-400/25 bg-red-500/10 p-5 text-sm font-bold text-red-200">{error}</div>
      ) : null}

      <section aria-label="مؤشرات المنصة" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <div key={card.label} className="rounded-2xl border border-[#C49A52]/15 bg-[#1A1213] p-5 shadow-sm transition hover:border-[#C49A52]/35 hover:bg-[#1E1516]">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-bold text-[#BBAA9B]">{card.label}</span>
              <span className={`grid h-10 w-10 place-items-center rounded-xl bg-white/5 ${card.tone}`}><card.icon className="h-5 w-5" /></span>
            </div>
            {loading ? (
              <div className="mt-6 h-10 w-20 animate-pulse rounded-lg bg-white/10" />
            ) : (
              <p className="mt-6 text-4xl font-black tabular-nums text-[#F7F0E7]">{formatNumber(card.value)}</p>
            )}
          </div>
        ))}
      </section>

      <section>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-lg font-black text-[#F7F0E7]">الأقسام الرئيسية</h2>
          <span className="text-xs text-[#8E7C70]">{shortcuts.length} أقسام إدارية</span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 xl:grid-cols-5">
          {shortcuts.map((item) => (
            <Link key={item.href} href={item.href} className="group flex min-h-[170px] flex-col justify-between rounded-2xl border border-white/10 bg-[#1A1213] p-5 transition hover:border-[#C49A52]/40 hover:bg-[#211617]">
              <div className="flex items-start justify-between">
                <span className="grid h-11 w-11 place-items-center rounded-xl border border-[#C49A52]/20 bg-[#C49A52]/10 text-[#D6B16E]"><item.icon className="h-5 w-5" /></span>
                <ArrowLeft className="h-4 w-4 text-[#8E7C70] transition group-hover:-translate-x-1 group-hover:text-[#D6B16E]" />
              </div>
              <div className="mt-4">
                <h3 className="text-sm font-black text-[#F7F0E7]">{item.label}</h3>
                <p className="mt-2 text-xs leading-6 text-[#A99789]">{item.description}</p>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <footer className="rounded-2xl border border-white/5 bg-[#171011] px-5 py-4 text-xs leading-6 text-[#9B887A]">
        تعرض لوحة الإطلاق بيانات إدارة المنصة فقط. تفاصيل مبيعات المنشآت وبياناتها التشغيلية ليست جزءًا من لوحة مسؤول المنصة.
      </footer>
    </div>
  );
}
