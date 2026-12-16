'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/core/supabase/supabase_client';
import { Activity, AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert, Database } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';

type Check = { key: string; ok: boolean; count: number | string | null; error: string | null };
type Health = { checkedAt: string; status: string; checks: Check[]; warnings: string[] };
const labels: Record<string, string> = {
  organizations: 'جدول المنشآت', users: 'مستخدمي المنشآت', tenant_super_admin: 'حسابات super_admin داخل users',
  platform_admins: 'مسؤولو المنصة', organization_subscriptions: 'اشتراكات المنشآت',
  subscription_payments: 'مدفوعات الاشتراكات', platform_audit_logs: 'سجل التدقيق', supabase_auth: 'خدمة Supabase Auth',
};

export default function PlatformHealthPage() {
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session?.access_token) throw new Error('انتهت جلسة مسؤول المنصة.');
      const response = await fetch('/api/platform-admin/health', {
        headers: { Authorization: `Bearer ${data.session.access_token}` }, cache: 'no-store',
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'تعذر فحص المنصة.');
      setHealth(payload as Health);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر فحص المنصة.');
      setHealth(null);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return <div className="mx-auto w-full max-w-[1500px] space-y-6 px-4 py-5 sm:px-6 lg:px-8">
    <header className="flex flex-col gap-4 rounded-2xl border border-[#C49A52]/20 bg-gradient-to-l from-[#28191A] via-[#1B1213] to-[#171011] p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
      <div><div className="mb-2 flex items-center gap-2 text-xs font-bold tracking-wide text-[#D6B16E]"><Activity className="h-4 w-4"/> مراقبة وتشخيص</div><h1 className="text-xl font-black text-[#FFF7EC] sm:text-2xl">صحة المنصة والتنبيهات</h1><p className="mt-2 text-sm leading-6 text-[#BBAA9B]">فحص اتصال قاعدة البيانات وخدمات المصادقة وجداول الاشتراكات والتدقيق ومؤشرات الصلاحيات.</p></div>
      <Button variant="outline" onClick={() => void load()} disabled={loading} className="border-[#C49A52]/30 bg-transparent text-[#E8D7BD]"><RefreshCw className={`ml-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`}/> إعادة الفحص</Button>
    </header>
    {loading ? <div className="rounded-2xl border border-white/10 bg-[#1A1213] p-12 text-center text-sm text-[#BBAA9B]">جارٍ فحص خدمات المنصة...</div> : !health ? <div className="rounded-2xl border border-red-400/20 bg-red-500/5 p-6 text-sm text-red-200">لم تكتمل عملية الفحص.</div> : <>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#1A1213] p-4 sm:p-5">
        <div className="flex items-center gap-3"><span className={`grid h-11 w-11 place-items-center rounded-xl ${health.status === 'healthy' ? 'bg-emerald-500/10 text-emerald-300' : 'bg-amber-500/10 text-amber-200'}`}>{health.status === 'healthy' ? <CheckCircle2/> : <ShieldAlert/>}</span><div><p className="font-black text-[#FFF7EC]">{health.status === 'healthy' ? 'الفحوص الأساسية سليمة' : 'توجد نقاط تحتاج مراجعة'}</p><p className="mt-1 text-xs text-[#9B887A]">آخر فحص: {new Date(health.checkedAt).toLocaleString('ar-EG')}</p></div></div>
        <span className="text-xs text-[#9B887A]">الفحص لا يعد بديلًا عن اختبارات RLS أو مراجعة السجلات الحية.</span>
      </div>
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{health.checks.map((check) => <article key={check.key} className="rounded-2xl border border-white/10 bg-[#1A1213] p-4">
        <div className="flex items-start justify-between gap-3"><div className="flex items-center gap-2 text-sm font-bold text-[#E8D7BD]"><Database className="h-4 w-4 text-[#D6B16E]"/>{labels[check.key] || check.key}</div>{check.ok ? <CheckCircle2 className="h-4 w-4 text-emerald-300"/> : <AlertTriangle className="h-4 w-4 text-red-300"/>}</div>
        <p className="mt-4 text-2xl font-black tabular-nums text-[#FFF7EC]">{check.count ?? '—'}</p>
        {check.error && <p className="mt-2 break-words text-xs text-red-200">{check.error}</p>}
      </article>)}</section>
      <section className="rounded-2xl border border-amber-400/20 bg-amber-500/5 p-5">
        <div className="mb-4 flex items-center gap-2"><AlertTriangle className="h-5 w-5 text-amber-200"/><h2 className="font-black text-[#FFF0D5]">تنبيهات وحدود الفحص</h2></div>
        <ul className="space-y-3">{health.warnings.map((warning, index) => <li key={index} className="flex items-start gap-2 text-sm leading-6 text-[#D7C3A7]"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300"/>{warning}</li>)}</ul>
      </section>
    </>}
  </div>;
}
