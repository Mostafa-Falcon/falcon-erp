'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/core/supabase/supabase_client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Building2, RefreshCw, Search, ShieldCheck, Wallet, Clock3, Ban, CheckCircle2,
  CalendarClock, ExternalLink, LogOut, AlertTriangle, Infinity as InfinityIcon
} from 'lucide-react';
import { toast } from 'sonner';

type OrganizationRow = {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  activity_type?: string | null;
  subscription_tier?: string | null;
  subscription_status?: string | null;
  subscription_expires_at?: string | null;
  trial_ends_at?: string | null;
  is_active: boolean;
  created_at: string;
  latest_subscription?: { plan_code: 'monthly' | 'annual'; payment_type: string; period_end: string } | null;
  latest_payment?: { amount: number; payment_reference?: string | null; received_at: string } | null;
};

type DashboardData = {
  organizations: OrganizationRow[];
  auditLogs?: { id: string; actor_user_id: string | null; action: string; org_id: string | null; details: Record<string, unknown>; created_at: string }[];
  summary: { total: number; active: number; trials: number; suspended: number };
  publicSettings?: { displayed_user_count: number; facebook_page_url: string | null; public_likes_enabled: boolean };
};

const money = (value: number) => new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 }).format(value);
const date = (value?: string | null) => value ? new Date(value).toLocaleDateString('ar-EG') : '—';

export default function PlatformAdminPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyOrg, setBusyOrg] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [plan, setPlan] = useState<'monthly' | 'annual'>('monthly');
  const [paymentType, setPaymentType] = useState<'activation' | 'renewal'>('activation');
  const [paymentReference, setPaymentReference] = useState('');
  const [displayedUserCount, setDisplayedUserCount] = useState('0');
  const [facebookPageUrl, setFacebookPageUrl] = useState('');
  const [publicLikesEnabled, setPublicLikesEnabled] = useState(true);
  const [savingPublicSettings, setSavingPublicSettings] = useState(false);

  const getToken = useCallback(async () => {
    const { data: sessionData, error } = await supabase.auth.getSession();
    if (error || !sessionData.session?.access_token) throw new Error('سجل الدخول بحساب مسؤول منصة Logixa أولاً.');
    return sessionData.session.access_token;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken();
      const response = await fetch('/api/platform-admin', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر تحميل لوحة الإدارة.');
      setData(result as DashboardData);
      setDisplayedUserCount(String(result.publicSettings?.displayed_user_count ?? 0));
      setFacebookPageUrl(result.publicSettings?.facebook_page_url ?? '');
      setPublicLikesEnabled(result.publicSettings?.public_likes_enabled ?? true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تحميل لوحة الإدارة.');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (data?.organizations || []).filter((org) => !term ||
      [org.name, org.email, org.phone, org.activity_type].some((value) => String(value || '').toLowerCase().includes(term)));
  }, [data, query]);

  const savePublicSettings = async () => {
    const count = Number(displayedUserCount);
    if (!Number.isInteger(count) || count < 0 || count > 50_000_000) {
      toast.error('أدخل عددًا صحيحًا بين صفر و50 مليون.');
      return;
    }
    setSavingPublicSettings(true);
    try {
      const token = await getToken();
      const response = await fetch('/api/platform-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: 'save_public_site_settings',
          displayedUserCount: count,
          facebookPageUrl: facebookPageUrl.trim() || null,
          publicLikesEnabled,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ إعدادات الموقع.');
      toast.success('تم حفظ إعدادات الموقع الخارجي.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر حفظ إعدادات الموقع.');
    } finally {
      setSavingPublicSettings(false);
    }
  };

  const activate = async (org: OrganizationRow) => {
    const amount = plan === 'annual' ? 3000 : paymentType === 'activation' ? 900 : 200;
    setBusyOrg(org.id);
    try {
      const token = await getToken();
      const response = await fetch('/api/platform-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'activate_subscription', orgId: org.id, planCode: plan, paymentType, amount, paymentReference }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر تفعيل الاشتراك.');
      toast.success(`تم تفعيل الاشتراك حتى ${date(result.data?.period_end)}.`);
      setPaymentReference('');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تفعيل الاشتراك.');
    } finally {
      setBusyOrg(null);
    }
  };

  const grantLifetime = async (org: OrganizationRow) => {
    if (!window.confirm(`منح "${org.name}" تفعيل مدى الحياة؟ هذا إجراء داخلي لشركة Logixa فقط ولا يظهر في عروض الموقع.`)) return;
    setBusyOrg(org.id);
    try {
      const token = await getToken();
      const response = await fetch('/api/platform-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'set_lifetime', orgId: org.id, reason: 'منح تفعيل مدى الحياة — استخدام داخلي' }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر منح تفعيل مدى الحياة.');
      toast.success('تم منح تفعيل مدى الحياة لهذه المنشأة.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر منح تفعيل مدى الحياة.');
    } finally {
      setBusyOrg(null);
    }
  };

  const setStatus = async (org: OrganizationRow, suspended: boolean) => {
    const reason = suspended ? window.prompt('سبب تعليق المنشأة (سيُسجل في سجل التدقيق):') : 'إعادة تفعيل بواسطة مسؤول المنصة';
    if (suspended && reason === null) return;
    setBusyOrg(org.id);
    try {
      const token = await getToken();
      const response = await fetch('/api/platform-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'set_status', orgId: org.id, isActive: !suspended, status: suspended ? 'suspended' : 'active', reason }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر تحديث حالة المنشأة.');
      toast.success(suspended ? 'تم تعليق المنشأة.' : 'تمت إعادة تفعيل المنشأة.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تحديث الحالة.');
    } finally {
      setBusyOrg(null);
    }
  };

  return (
    <main dir="rtl" className="min-h-screen bg-[#100B0C] text-[#F7F0E7]">
      <header className="border-b border-[#C49A52]/20 bg-[#170F10]">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5 sm:py-5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-[#C49A52]/40 bg-[#2A1719]"><ShieldCheck className="h-5 w-5 text-[#D6B16E]" /></div>
            <div><h1 className="text-base font-black sm:text-xl">Logixa Platform Control</h1><p className="text-xs text-[#B9A89A]">إدارة حسابات ومنشآت Falcon ERP</p></div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => void load()} disabled={loading} className="border-[#C49A52]/30 bg-transparent text-[#E8D7BD] hover:bg-[#2B1B1D]"><RefreshCw className={`ml-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> تحديث</Button>
            <Link href="/dashboard" className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-[#D8C9B8] hover:bg-white/5"><ExternalLink className="h-4 w-4"/> النظام</Link>
            <Button variant="ghost" onClick={() => void supabase.auth.signOut()} className="text-[#D8C9B8] hover:bg-white/5"><LogOut className="ml-2 h-4 w-4"/> خروج</Button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl space-y-7 px-5 py-8">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[
            { label: 'إجمالي المنشآت', value: data?.summary.total ?? 0, icon: Building2 },
            { label: 'اشتراكات نشطة', value: data?.summary.active ?? 0, icon: CheckCircle2 },
            { label: 'حسابات تجريبية', value: data?.summary.trials ?? 0, icon: Clock3 },
            { label: 'منشآت معلقة', value: data?.summary.suspended ?? 0, icon: Ban },
          ].map((item) => <div key={item.label} className="rounded-2xl border border-[#C49A52]/15 bg-[#1A1213] p-5"><div className="flex items-center justify-between text-sm text-[#BBAA9B]"><span>{item.label}</span><item.icon className="h-5 w-5 text-[#D6B16E]"/></div><div className="mt-3 text-3xl font-black tabular-nums">{money(item.value)}</div></div>)}
        </div>

        <section className="rounded-2xl border border-[#C49A52]/25 bg-gradient-to-br from-[#211617] to-[#171011] p-5 shadow-[0_18px_55px_rgba(0,0,0,.2)]">
          <div className="mb-5 flex items-start justify-between gap-3">
            <div><h2 className="text-lg font-black">إعدادات الموقع الخارجي</h2><p className="mt-1 text-sm text-[#BBAA9B]">تحكم في الرقم التسويقي الظاهر ورابط صفحة Facebook دون تعديل الكود.</p></div>
            <div className="grid h-10 w-10 place-items-center rounded-xl border border-[#C49A52]/25 bg-[#C49A52]/10 text-[#D6B16E]"><Building2 className="h-5 w-5"/></div>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-2 text-sm font-bold text-[#E8D7BD]">
              <span>عدد المستخدمين الذي تريد عرضه على الموقع</span>
              <Input type="number" min="0" max="50000000" step="1" value={displayedUserCount} onChange={(event) => setDisplayedUserCount(event.target.value)} className="border-white/10 bg-[#100B0C] text-white"/>
              <span className="block text-xs font-normal text-[#9B887A]">رقم يدوي تدخله أنت، ويظهر للزوار بصيغة (العدد +). لا يتم احتسابه آليًا من قاعدة البيانات.</span>
            </label>
            <label className="space-y-2 text-sm font-bold text-[#E8D7BD]">
              <span>رابط صفحة Facebook الرسمية</span>
              <Input type="url" value={facebookPageUrl} onChange={(event) => setFacebookPageUrl(event.target.value)} placeholder="https://www.facebook.com/YourPage" className="border-white/10 bg-[#100B0C] text-white placeholder:text-[#82736A]" dir="ltr"/>
              <span className="block text-xs font-normal text-[#9B887A]">يجب أن يبدأ الرابط بـ https://facebook.com/ أو https://fb.com/.</span>
            </label>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/5 bg-black/15 p-3">
            <div><p className="text-sm font-bold text-[#E8D7BD]">إظهار رابط متابعة صفحة Facebook</p><p className="mt-1 text-xs text-[#9B887A]">يظهر للزائر زر لزيارة الصفحة والتفاعل معها.</p></div>
            <Switch checked={publicLikesEnabled} onCheckedChange={setPublicLikesEnabled}/>
          </div>
          <div className="mt-4 flex justify-end">
            <Button onClick={() => void savePublicSettings()} disabled={savingPublicSettings} className="bg-[#9A2634] text-white hover:bg-[#B23845]">{savingPublicSettings ? 'جارٍ الحفظ...' : 'حفظ إعدادات الموقع'}</Button>
          </div>
        </section>

        <section className="rounded-2xl border border-[#C49A52]/20 bg-[#1A1213] p-5">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-black">المنشآت والاشتراكات</h2><p className="mt-1 text-sm text-[#BBAA9B]">التفعيل المالي وتسجيل الدفع وتعليق الحسابات.</p></div><div className="relative w-full max-w-sm"><Search className="absolute right-3 top-3 h-4 w-4 text-[#9E8D80]"/><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="بحث بالمنشأة أو البريد أو الهاتف" className="border-white/10 bg-[#100B0C] pr-9 text-white placeholder:text-[#82736A]"/></div></div>

          {loading ? <div className="py-14 text-center text-[#BBAA9B]">جارٍ تحميل بيانات المنصة...</div> : !data ? <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 text-sm text-amber-200"><AlertTriangle className="mb-2 h-5 w-5"/> تعذر الوصول إلى لوحة الإدارة. تأكد من تسجيل الدخول وإضافة حسابك إلى platform_admins.</div> : filtered.length === 0 ? <div className="py-12 text-center text-[#BBAA9B]">لا توجد منشآت مطابقة.</div> : <div className="space-y-3">{filtered.map((org) => {
            const isLifetime = org.is_active && org.subscription_status === 'lifetime';
            const isActive = org.is_active && org.subscription_status === 'active';
            const isTrial = org.subscription_tier === 'trial';
            return <article key={org.id} className="grid gap-4 rounded-xl border border-white/10 bg-[#120D0E] p-4 xl:grid-cols-[1.2fr_.9fr_1.3fr] xl:items-center">
              <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="font-black">{org.name || 'منشأة بدون اسم'}</h3><Badge className={isLifetime ? 'border-[#C49A52]/50 bg-[#C49A52]/10 text-[#D6B16E]' : isActive ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300' : isTrial ? 'border-amber-400/30 bg-amber-500/10 text-amber-200' : 'border-red-400/30 bg-red-500/10 text-red-200'}>{isLifetime ? 'مدى الحياة' : isActive ? 'نشط' : isTrial ? 'تجريبي' : 'موقوف / يحتاج مراجعة'}</Badge></div><p className="mt-1 truncate text-xs text-[#A99789]">{org.email || '—'} · {org.phone || '—'}</p><p className="mt-1 text-xs text-[#8E7C70]">{org.activity_type || 'نشاط غير محدد'} · تاريخ التسجيل {date(org.created_at)}</p><p className="mt-1 break-all text-[10px] text-[#74645B]">{org.id}</p></div>
              <div className="space-y-1 text-sm"><p className="flex items-center gap-2 text-[#D8C9B8]"><CalendarClock className="h-4 w-4 text-[#C49A52]"/> الانتهاء: {date(org.subscription_expires_at || org.trial_ends_at)}</p><p className="flex items-center gap-2 text-[#A99789]"><Wallet className="h-4 w-4"/> آخر دفعة: {org.latest_payment ? `${money(Number(org.latest_payment.amount))} ج.م` : 'لا توجد'}</p><p className="text-xs text-[#8E7C70]">الباقة: {org.latest_subscription?.plan_code === 'annual' ? 'سنوي' : org.latest_subscription?.plan_code === 'monthly' ? 'شهري' : 'غير مسجل'}</p></div>
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2"><Select value={plan} onValueChange={(value) => setPlan(value as 'monthly' | 'annual')}><SelectTrigger className="border-white/10 bg-[#1C1415] text-white"><SelectValue placeholder="الباقة"/></SelectTrigger><SelectContent><SelectItem value="monthly">شهري</SelectItem><SelectItem value="annual">سنوي</SelectItem></SelectContent></Select><Select value={paymentType} onValueChange={(value) => setPaymentType(value as 'activation' | 'renewal')}><SelectTrigger className="border-white/10 bg-[#1C1415] text-white"><SelectValue placeholder="نوع الدفع"/></SelectTrigger><SelectContent><SelectItem value="activation">تفعيل أول مرة</SelectItem><SelectItem value="renewal">تجديد</SelectItem></SelectContent></Select></div>
                <div className="flex flex-wrap items-center gap-2"><Input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="مرجع تحويل فودافون كاش (اختياري)" className="min-w-0 flex-1 border-white/10 bg-[#100B0C] text-white placeholder:text-[#82736A]"/><Button onClick={() => void activate(org)} disabled={busyOrg === org.id} className="bg-[#9A2634] text-white hover:bg-[#B23845]">{busyOrg === org.id ? 'جارٍ...' : `تفعيل ${money(plan === 'annual' ? 3000 : paymentType === 'activation' ? 900 : 200)} ج.م`}</Button></div>
                <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busyOrg === org.id} onClick={() => void setStatus(org, true)} className="border-red-400/25 bg-transparent text-red-200 hover:bg-red-500/10"><Ban className="ml-1 h-3.5 w-3.5"/> تعليق</Button><Button size="sm" variant="outline" disabled={busyOrg === org.id} onClick={() => void setStatus(org, false)} className="border-emerald-400/25 bg-transparent text-emerald-200 hover:bg-emerald-500/10"><CheckCircle2 className="ml-1 h-3.5 w-3.5"/> إعادة تفعيل</Button><Button size="sm" variant="outline" disabled={busyOrg === org.id || isLifetime} onClick={() => void grantLifetime(org)} className="border-[#C49A52]/40 bg-transparent text-[#D6B16E] hover:bg-[#C49A52]/10"><InfinityIcon className="ml-1 h-3.5 w-3.5"/> تفعيل مدى الحياة</Button></div>
              </div>
            </article>;
          })}</div>}
        </section>
        <section className="rounded-2xl border border-[#C49A52]/20 bg-[#1A1213] p-5">
          <div className="mb-4 flex items-center justify-between gap-3"><div><h2 className="text-lg font-black">سجل تدقيق المنصة</h2><p className="mt-1 text-sm text-[#BBAA9B]">آخر الإجراءات الإدارية المسجلة.</p></div><ShieldCheck className="h-5 w-5 text-[#C49A52]"/></div>
          {!data?.auditLogs?.length ? <p className="py-5 text-center text-sm text-[#9B887A]">لا توجد إجراءات مسجلة حتى الآن.</p> : <div className="space-y-2">{data.auditLogs.map((log) => <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/5 bg-[#120D0E] px-3 py-3 text-sm"><div><p className="font-bold text-[#E8D7BD]">{log.action}</p><p className="mt-1 text-[10px] text-[#8E7C70]">المنشأة: {log.org_id || '—'} · المسؤول: {log.actor_user_id || '—'}</p></div><time className="text-xs text-[#9B887A]">{date(log.created_at)}</time></div>)}</div>}
        </section>

        <p className="text-xs leading-6 text-[#8E7C70]">تنبيه: هذه لوحة تحكم داخلية. الوصول يتطلب جلسة Supabase وحسابًا مسجلًا في جدول platform_admins. كل تفعيل أو تعليق يسجل في سجل تدقيق مركزي. لا يتم تنفيذ أي تحويل مالي تلقائي؛ موظف Logixa يؤكد استلام التحويل يدويًا.</p>
      </div>
    </main>
  );
}
