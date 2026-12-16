'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/core/supabase/supabase_client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RefreshCw, Search, Wallet, Ban, CheckCircle2, CalendarClock, AlertTriangle, Infinity as InfinityIcon } from 'lucide-react';
import { toast } from 'sonner';

type OrganizationRow = {
  id: string; name: string; email?: string | null; phone?: string | null; activity_type?: string | null;
  subscription_tier?: string | null; subscription_status?: string | null; subscription_expires_at?: string | null;
  trial_ends_at?: string | null; is_active: boolean; created_at: string;
  latest_subscription?: { plan_code: 'monthly' | 'annual'; payment_type: string; period_end: string } | null;
  latest_payment?: { amount: number; payment_reference?: string | null; received_at: string } | null;
  owner?: { id: string; full_name: string; email: string | null; phone: string | null } | null;
  users_count?: number; active_users_count?: number; branches_count?: number; active_branches_count?: number;
  branches?: { id: string; name: string; is_main: boolean; is_active: boolean }[];
};
type DashboardData = { organizations: OrganizationRow[]; pagination?: { offset: number; pageSize: number; total: number } };
const money = (value: number) => new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 }).format(value);
const date = (value?: string | null) => value ? new Date(value).toLocaleDateString('ar-EG') : '—';

export default function PlatformOrganizationsPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyOrg, setBusyOrg] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [plan, setPlan] = useState<'monthly' | 'annual'>('monthly');
  const [paymentType, setPaymentType] = useState<'activation' | 'renewal'>('activation');
  const [paymentReference, setPaymentReference] = useState('');

  const getToken = useCallback(async () => {
    const { data: sessionData, error } = await supabase.auth.getSession();
    if (error || !sessionData.session?.access_token) throw new Error('سجل الدخول بحساب مسؤول منصة Logixa أولاً.');
    return sessionData.session.access_token;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken();
      const response = await fetch(`/api/platform-admin?offset=${page * 250}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر تحميل المنشآت.');
      setData(result as DashboardData);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تحميل المنشآت.');
      setData(null);
    } finally { setLoading(false); }
  }, [getToken, page]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (data?.organizations || []).filter((org) => !term ||
      [org.name, org.email, org.phone, org.activity_type].some((value) => String(value || '').toLowerCase().includes(term)));
  }, [data, query]);

  const activate = async (org: OrganizationRow) => {
    const amount = plan === 'annual' ? 3000 : paymentType === 'activation' ? 900 : 200;
    setBusyOrg(org.id);
    try {
      const token = await getToken();
      const response = await fetch('/api/platform-admin', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'activate_subscription', orgId: org.id, planCode: plan, paymentType, amount, paymentReference }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر تفعيل الاشتراك.');
      toast.success(`تم تفعيل الاشتراك حتى ${date(result.data?.period_end)}.`);
      setPaymentReference(''); await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'تعذر تفعيل الاشتراك.'); }
    finally { setBusyOrg(null); }
  };

  const grantLifetime = async (org: OrganizationRow) => {
    if (!window.confirm(`منح "${org.name}" تفعيل مدى الحياة؟ هذا إجراء داخلي لشركة Logixa فقط ولا يظهر في عروض الموقع.`)) return;
    setBusyOrg(org.id);
    try {
      const token = await getToken();
      const response = await fetch('/api/platform-admin', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ action: 'set_lifetime', orgId: org.id, reason: 'منح تفعيل مدى الحياة — استخدام داخلي' }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || 'تعذر منح التفعيل.');
      toast.success('تم منح التفعيل مدى الحياة.'); await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'تعذر منح التفعيل.'); }
    finally { setBusyOrg(null); }
  };

  const setStatus = async (org: OrganizationRow, suspended: boolean) => {
    const reason = suspended ? window.prompt('سبب تعليق المنشأة (سيُسجل في سجل التدقيق):') : 'إعادة تفعيل بواسطة مسؤول المنصة';
    const cleanReason = (reason || '').trim();
    if (suspended && !cleanReason) { toast.error('سبب التعليق مطلوب.'); return; }
    setBusyOrg(org.id);
    try {
      const token = await getToken();
      const response = await fetch('/api/platform-admin', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ action: 'set_status', orgId: org.id, isActive: !suspended, status: suspended ? 'suspended' : 'active', reason: cleanReason }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || 'تعذر تحديث الحالة.');
      toast.success(suspended ? 'تم تعليق المنشأة.' : 'تمت إعادة تفعيل المنشأة.'); await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'تعذر تحديث الحالة.'); }
    finally { setBusyOrg(null); }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-2xl font-black">إدارة المنشآت والاشتراكات</h1><p className="mt-1 text-sm text-[#BBAA9B]">ملفات المنشآت، التفعيل، التجديد، والتعليق مع تسجيل الإجراءات.</p></div>
        <Button variant="outline" onClick={() => void load()} disabled={loading} className="border-[#C49A52]/30 bg-transparent text-[#E8D7BD]"><RefreshCw className={`ml-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> تحديث القائمة</Button>
      </div>
      <section className="rounded-2xl border border-[#C49A52]/20 bg-[#1A1213] p-5">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-black">المنشآت المسجلة</h2><p className="mt-1 text-sm text-[#BBAA9B]">ابحث داخل الصفحة الحالية بالاسم أو البريد أو الهاتف أو النشاط.</p></div><div className="relative w-full max-w-sm"><Search className="absolute right-3 top-3 h-4 w-4 text-[#9E8D80]"/><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="بحث في المنشآت..." className="border-white/10 bg-[#100B0C] pr-9 text-white placeholder:text-[#82736A]"/></div></div>
        {loading ? <div className="py-14 text-center text-[#BBAA9B]">جارٍ تحميل بيانات المنصة...</div> : !data ? <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 text-sm text-amber-200"><AlertTriangle className="mb-2 h-5 w-5"/> تعذر الوصول إلى بيانات المنشآت. تحقق من صلاحية مسؤول المنصة.</div> : filtered.length === 0 ? <div className="py-12 text-center text-[#BBAA9B]">لا توجد منشآت مطابقة.</div> : <div className="space-y-3">{filtered.map((org) => {
          const isLifetime = org.is_active && org.subscription_status === 'lifetime';
          const isActive = org.is_active && org.subscription_status === 'active';
          const isTrial = org.subscription_tier === 'trial';
          return <article key={org.id} className="grid gap-4 rounded-xl border border-white/10 bg-[#120D0E] p-4 xl:grid-cols-[1.2fr_.9fr_1.3fr] xl:items-center">
            <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="font-black">{org.name || 'منشأة بدون اسم'}</h3><Badge className={isLifetime ? 'border-[#C49A52]/50 bg-[#C49A52]/10 text-[#D6B16E]' : isActive ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300' : isTrial ? 'border-amber-400/30 bg-amber-500/10 text-amber-200' : 'border-red-400/30 bg-red-500/10 text-red-200'}>{isLifetime ? 'مدى الحياة' : isActive ? 'نشط' : isTrial ? 'تجريبي' : 'موقوف / يحتاج مراجعة'}</Badge></div><p className="mt-1 truncate text-xs text-[#A99789]">{org.email || '—'} · {org.phone || '—'}</p><p className="mt-1 text-xs text-[#8E7C70]">{org.activity_type || 'نشاط غير محدد'} · تاريخ التسجيل {date(org.created_at)}</p><p className="mt-2 text-xs text-[#C9B9A8]">المالك: {org.owner?.full_name || 'غير مرتبط'} · {org.owner?.email || 'لا يوجد بريد'}</p><div className="mt-2 flex flex-wrap gap-2 text-[11px] text-[#9B887A]"><span className="rounded-md bg-white/5 px-2 py-1">{org.active_users_count ?? org.users_count ?? 0} مستخدم نشط</span><span className="rounded-md bg-white/5 px-2 py-1">{org.active_branches_count ?? org.branches_count ?? 0} فرع نشط</span></div><p className="mt-1 break-all text-[10px] text-[#74645B]">{org.id}</p></div>
            <div className="space-y-1 text-sm"><p className="flex items-center gap-2 text-[#D8C9B8]"><CalendarClock className="h-4 w-4 text-[#C49A52]"/> الانتهاء: {date(org.subscription_expires_at || org.trial_ends_at)}</p><p className="flex items-center gap-2 text-[#A99789]"><Wallet className="h-4 w-4"/> آخر دفعة: {org.latest_payment ? `${money(Number(org.latest_payment.amount))} ج.م` : 'لا توجد'}</p><p className="text-xs text-[#8E7C70]">الباقة: {org.latest_subscription?.plan_code === 'annual' ? 'سنوي' : org.latest_subscription?.plan_code === 'monthly' ? 'شهري' : 'غير مسجل'}</p></div>
            <div className="space-y-3"><div className="grid grid-cols-2 gap-2"><Select value={plan} onValueChange={(value) => setPlan(value as 'monthly' | 'annual')}><SelectTrigger className="border-white/10 bg-[#1C1415] text-white"><SelectValue placeholder="الباقة"/></SelectTrigger><SelectContent><SelectItem value="monthly">شهري</SelectItem><SelectItem value="annual">سنوي</SelectItem></SelectContent></Select><Select value={paymentType} onValueChange={(value) => setPaymentType(value as 'activation' | 'renewal')}><SelectTrigger className="border-white/10 bg-[#1C1415] text-white"><SelectValue placeholder="نوع الدفع"/></SelectTrigger><SelectContent><SelectItem value="activation">تفعيل أول مرة</SelectItem><SelectItem value="renewal">تجديد</SelectItem></SelectContent></Select></div>
              <div className="flex flex-wrap items-center gap-2"><Input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="مرجع تحويل فودافون كاش (اختياري)" className="min-w-0 flex-1 border-white/10 bg-[#100B0C] text-white placeholder:text-[#82736A]"/><Button onClick={() => void activate(org)} disabled={busyOrg === org.id} className="bg-[#9A2634] text-white hover:bg-[#B23845]">{busyOrg === org.id ? 'جارٍ...' : `تفعيل ${money(plan === 'annual' ? 3000 : paymentType === 'activation' ? 900 : 200)} ج.م`}</Button></div>
              <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busyOrg === org.id} onClick={() => void setStatus(org, true)} className="border-red-400/25 bg-transparent text-red-200 hover:bg-red-500/10"><Ban className="ml-1 h-3.5 w-3.5"/> تعليق</Button><Button size="sm" variant="outline" disabled={busyOrg === org.id} onClick={() => void setStatus(org, false)} className="border-emerald-400/25 bg-transparent text-emerald-200 hover:bg-emerald-500/10"><CheckCircle2 className="ml-1 h-3.5 w-3.5"/> إعادة تفعيل</Button><Button size="sm" variant="outline" disabled={busyOrg === org.id || isLifetime} onClick={() => void grantLifetime(org)} className="border-[#C49A52]/40 bg-transparent text-[#D6B16E] hover:bg-[#C49A52]/10"><InfinityIcon className="ml-1 h-3.5 w-3.5"/> تفعيل مدى الحياة</Button></div>
            </div>
          </article>;
        })}</div>}
      </section>
      {data?.pagination ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#1A1213] px-4 py-3 text-sm text-[#BBAA9B]">
        <span>عرض {data.pagination.total === 0 ? 0 : data.pagination.offset + 1}–{Math.min(data.pagination.offset + data.organizations.length, data.pagination.total)} من {money(data.pagination.total)} منشأة</span>
        <div className="flex gap-2"><Button size="sm" variant="outline" disabled={page === 0 || loading} onClick={() => setPage((current) => Math.max(0, current - 1))} className="border-white/10 bg-transparent text-[#E8D7BD]">السابق</Button><Button size="sm" variant="outline" disabled={loading || data.pagination.offset + data.pagination.pageSize >= data.pagination.total} onClick={() => setPage((current) => current + 1)} className="border-white/10 bg-transparent text-[#E8D7BD]">التالي</Button></div>
      </div> : null}
      <p className="text-xs leading-6 text-[#8E7C70]">لا يتم تنفيذ تحويل مالي تلقائي؛ موظف Logixa يؤكد استلام التحويل يدويًا. إجراءات التفعيل والتعليق تُسجل في سجل التدقيق.</p>
    </div>
  );
}
