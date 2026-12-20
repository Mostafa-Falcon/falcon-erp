'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/core/supabase/supabase_client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { formatNumber } from '@/lib/format';
import { Search, RefreshCw, UserPlus, ShieldCheck, Building2, ChevronDown, ChevronUp, Ban, CheckCircle2, Users, KeyRound, X, Trash2, AlertTriangle, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

type Account = {
  id: string; email: string | null; displayName: string | null; createdAt: string;
  lastSignInAt: string | null; bannedUntil: string | null;
  platformAdmin: { displayName: string | null; isActive: boolean; createdAt: string } | null;
  tenantUser: {
    id: string; orgId: string; branchId: string | null; username: string; fullName: string;
    email: string | null; phone: string | null; role: string; isActive: boolean;
    organization: { id: string; name: string; activity_type: string | null; is_active: boolean; subscription_status: string | null } | null;
    branch: { id: string; name: string; code: string | null; is_active: boolean } | null;
  } | null;
};
type Result = { accounts: Account[]; pagination: { page: number; perPage: number; hasMore: boolean }; summary: { returned: number; platformAdmins: number; tenantUsers: number } };

const roleLabels: Record<string, string> = {
  owner: 'مالك المنشأة', admin: 'مدير', manager: 'مدير فرع', accountant: 'محاسب',
  cashier: 'كاشير', employee: 'موظف', warehouse_keeper: 'أمين مخزن',
  supervisor: 'مشرف', delivery: 'مندوب توصيل',
};
const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString('ar-EG') : 'لم يسجل دخولًا بعد';

export default function PlatformAccountsPage() {
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Account | null>(null);
  const [deleteMode, setDeleteMode] = useState<'archive' | 'purge'>('archive');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);

  const token = useCallback(async () => {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session?.access_token) throw new Error('انتهت جلسة مسؤول المنصة. سجّل الدخول مجددًا.');
    return data.session.access_token;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const accessToken = await token();
      const response = await fetch(`/api/platform-admin/accounts?page=${page}`, {
        headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store',
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'تعذر تحميل الحسابات.');
      setResult(body as Result);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تحميل الحسابات.');
      setResult(null);
    } finally { setLoading(false); }
  }, [page, token]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return (result?.accounts || []).filter((account) => !term || [
      account.email, account.displayName, account.tenantUser?.fullName,
      account.tenantUser?.organization?.name, account.tenantUser?.branch?.name,
      account.tenantUser?.role,
    ].some((value) => String(value || '').toLocaleLowerCase().includes(term)));
  }, [query, result]);

  const patch = async (account: Account, body: Record<string, unknown>) => {
    if (body.isActive === false && !window.confirm('تأكيد إيقاف الحساب أو الصلاحية؟ سيُمنع الحساب من الوصول بعد تحديث الجلسة.')) return;
    if (body.action === 'set_tenant_role' && account.tenantUser?.role === 'owner' && body.role !== 'owner' &&
        !window.confirm('أنت تغيّر صلاحية مالك المنشأة. تأكد من وجود مالك نشط آخر قبل المتابعة.')) return;
    setBusy(account.id);
    try {
      const accessToken = await token();
      const response = await fetch('/api/platform-admin/accounts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ userId: body.action === 'set_platform_admin_status' ? account.id : (account.tenantUser?.id || account.id), ...body }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'تعذر تحديث الحساب.');
      toast.success('تم تحديث الصلاحية بنجاح.');
      await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'تعذر تحديث الحساب.'); }
    finally { setBusy(null); }
  };

  const createPlatformAdmin = async () => {
    if (password.length < 12) { toast.error('كلمة المرور يجب ألا تقل عن 12 حرفًا.'); return; }
    setCreating(true);
    try {
      const accessToken = await token();
      const response = await fetch('/api/platform-admin/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ action: 'create_platform_admin', email, displayName, password }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'تعذر إنشاء الحساب.');
      toast.success('تم إنشاء حساب مسؤول المنصة.');
      setEmail(''); setDisplayName(''); setPassword(''); setShowCreate(false);
      await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'تعذر إنشاء الحساب.'); }
    finally { setCreating(false); }
  };

  const removeAccount = async () => {
    const account = deleteTarget;
    if (!account) return;
    if (deleteMode === 'purge' && deleteConfirm.trim().toLowerCase() !== String(account.email || '').trim().toLowerCase()) {
      toast.error('البريد المكتوب غير مطابق لبريد الحساب.');
      return;
    }
    setDeleting(true);
    try {
      const accessToken = await token();
      const response = await fetch('/api/platform-admin/accounts', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({
          userId: account.tenantUser?.id || account.id,
          authId: account.id,
          email: account.email,
          mode: deleteMode,
          confirmEmail: deleteConfirm,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'تعذر حذف الحساب.');
      toast.success(deleteMode === 'purge' ? 'تم حذف الحساب نهائيًا.' : 'تم أرشفة الحساب وإيقاف دخوله مع الحفاظ على سجلاته.');
      setDeleteTarget(null);
      setDeleteConfirm('');
      setExpanded(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر حذف الحساب.');
    } finally { setDeleting(false); }
  };

  return <div className="mx-auto w-full max-w-[1500px] space-y-7">
    <header className="flex flex-col gap-4 rounded-2xl border border-[#C49A52]/20 bg-gradient-to-l from-[#28191A] via-[#1B1213] to-[#171011] p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
      <div className="min-w-0">
        <div className="mb-2 flex items-center gap-2 text-xs font-bold tracking-wide text-[#D6B16E]"><Users className="h-4 w-4"/> إدارة الهوية والصلاحيات</div>
        <h1 className="text-xl font-black text-[#FFF7EC] sm:text-2xl">الحسابات والمستخدمون</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-[#BBAA9B]">مراجعة حسابات الدخول، ارتباطها بالمنشآت والفروع، وضبط الصلاحيات دون كشف كلمات المرور أو بيانات الدخول السرية.</p>
      </div>
      <div className="flex flex-wrap gap-2"><Link href="/register" className="inline-flex h-10 items-center justify-center rounded-lg border border-[#C49A52]/25 px-4 text-sm font-semibold text-[#E8D7BD] transition hover:bg-white/5">تسجيل منشأة جديدة</Link><Button onClick={() => setShowCreate((value) => !value)} className="shrink-0 bg-[#9A2634] text-white hover:bg-[#B23845]">
        {showCreate ? <X className="ml-2 h-4 w-4"/> : <UserPlus className="ml-2 h-4 w-4"/>}
        {showCreate ? 'إغلاق النموذج' : 'إضافة مسؤول منصة'}
      </Button></div>
    </header>

    {showCreate && <section className="rounded-2xl border border-[#C49A52]/25 bg-[#1A1213] p-5">
      <div className="mb-4 flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-[#D6B16E]"/><h2 className="font-black">إنشاء حساب مسؤول منصة جديد</h2></div>
      <p className="mb-4 text-xs leading-6 text-[#A99789]">هذه الصلاحية تمنح وصولًا إداريًا شاملًا لبيانات إدارة المنصة. لا تستخدمها لحساب موظف أو مالك منشأة.</p>
      <div className="grid gap-3 md:grid-cols-3">
        <label className="space-y-2 text-sm text-[#E8D7BD]"><span>الاسم</span><Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="اسم المسؤول" className="border-white/10 bg-[#100B0C] text-white"/></label>
        <label className="space-y-2 text-sm text-[#E8D7BD]"><span>البريد الإلكتروني</span><Input type="email" dir="ltr" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="admin@example.com" className="border-white/10 bg-[#100B0C] text-white"/></label>
        <label className="space-y-2 text-sm text-[#E8D7BD]"><span>كلمة مرور مؤقتة (12 حرفًا على الأقل)</span><Input type="password" dir="ltr" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="••••••••••••" className="border-white/10 bg-[#100B0C] text-white"/></label>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><span className="text-xs text-amber-200">امنح هذه الصلاحية لأشخاص موثوقين فقط.</span><Button onClick={() => void createPlatformAdmin()} disabled={creating || !email.trim() || !displayName.trim() || password.length < 12} className="bg-[#9A2634] text-white">{creating ? 'جارٍ الإنشاء...' : 'إنشاء الحساب وتفعيل الصلاحية'}</Button></div>
    </section>}

    <section className="grid gap-3 sm:grid-cols-3">
      {[
        { label: 'الحسابات المعروضة', value: result?.summary.returned ?? 0, icon: Users },
        { label: 'مسؤولو المنصة النشطون في الصفحة', value: result?.summary.platformAdmins ?? 0, icon: ShieldCheck },
        { label: 'ملفات مستخدمي المنشآت في الصفحة', value: result?.summary.tenantUsers ?? 0, icon: Building2 },
      ].map((item) => <div key={item.label} className="rounded-2xl border border-white/10 bg-[#1A1213] p-4 sm:p-5"><div className="flex items-center justify-between gap-3 text-sm text-[#BBAA9B]"><span>{item.label}</span><item.icon className="h-5 w-5 text-[#D6B16E]"/></div><p className="mt-3 text-3xl font-black tabular-nums text-[#FFF7EC]">{loading ? '—' : formatNumber(item.value)}</p></div>)}
    </section>

    <section className="overflow-hidden rounded-2xl border border-white/10 bg-[#1A1213]">
      <div className="flex flex-col gap-3 border-b border-white/10 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div><h2 className="font-black text-[#FFF7EC]">دليل الحسابات</h2><p className="mt-1 text-xs text-[#9B887A]">تظهر الحسابات حسب صفحات Auth، بحد أقصى 50 حسابًا في الصفحة.</p></div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <div className="relative min-w-0 sm:w-72"><Search className="absolute right-3 top-3 h-4 w-4 text-[#8E7C70]"/><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ابحث بالاسم أو البريد أو المنشأة..." className="border-white/10 bg-[#100B0C] pr-9 text-white placeholder:text-[#82736A]"/></div>
          <Button variant="outline" onClick={() => void load()} disabled={loading} className="border-[#C49A52]/25 bg-transparent text-[#E8D7BD]"><RefreshCw className={`ml-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`}/> تحديث</Button>
        </div>
      </div>
      {loading ? <div className="p-12 text-center text-sm text-[#BBAA9B]">جارٍ تحميل الحسابات من قاعدة البيانات...</div> : !result ? <div className="p-10 text-center text-sm text-red-200">تعذر تحميل الحسابات. راجع اتصال قاعدة البيانات وصلاحيات المنصة.</div> : filtered.length === 0 ? <div className="p-10 text-center text-sm text-[#BBAA9B]">لا توجد حسابات مطابقة.</div> :
        <div className="divide-y divide-white/5">{filtered.map((account) => {
          const tenant = account.tenantUser;
          const platform = account.platformAdmin;
          const isExpanded = expanded === account.id;
          return <article key={account.id} className="p-4 transition hover:bg-white/[0.02] sm:p-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex min-w-0 items-start gap-3">
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-[#C49A52]/20 bg-[#2A1A1A] text-[#D6B16E]">{platform?.isActive ? <ShieldCheck className="h-5 w-5"/> : <Users className="h-5 w-5"/>}</div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><h3 className="break-all font-bold text-[#FFF7EC]">{account.displayName || tenant?.fullName || 'حساب بدون اسم'}</h3>
                    {platform && <Badge className={platform.isActive ? 'border-[#C49A52]/30 bg-[#C49A52]/10 text-[#E7C77F]' : 'border-red-400/20 bg-red-500/10 text-red-200'}>{platform.isActive ? 'مسؤول منصة' : 'صلاحية منصة موقوفة'}</Badge>}
                    {tenant && <Badge className={tenant.isActive ? 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200' : 'border-red-400/20 bg-red-500/10 text-red-200'}>{tenant.isActive ? 'مستخدم منشأة نشط' : 'مستخدم موقوف'}</Badge>}
                    {!tenant && !platform && <Badge className="border-white/10 bg-white/5 text-[#BBAA9B]">حساب دخول غير مرتبط بملف منشأة</Badge>}
                  </div>
                  <p className="mt-1 break-all text-sm text-[#BBAA9B]" dir="ltr">{account.email || 'بدون بريد'}</p>
                  <p className="mt-1 text-xs text-[#8E7C70]">{tenant ? `${tenant.organization?.name || 'منشأة غير محددة'} · ${tenant.branch?.name || 'فرع غير محدد'} · ${roleLabels[tenant.role] || tenant.role}` : platform ? 'وصول إدارة المنصة فقط' : 'لا يوجد ملف مستخدم مرتبط'}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                <span className="text-xs text-[#8E7C70]">آخر دخول: {account.lastSignInAt ? new Date(account.lastSignInAt).toLocaleDateString('ar-EG') : '—'}</span>
                <Button variant="outline" size="sm" onClick={() => setExpanded(isExpanded ? null : account.id)} className="border-white/10 bg-transparent text-[#E8D7BD]">{isExpanded ? 'إخفاء التفاصيل' : 'عرض التفاصيل'}{isExpanded ? <ChevronUp className="mr-2 h-4 w-4"/> : <ChevronDown className="mr-2 h-4 w-4"/>}</Button>
              </div>
            </div>
            {isExpanded && <div className="mt-5 grid gap-4 rounded-xl border border-white/10 bg-[#110C0D] p-4 xl:grid-cols-2">
              <div className="space-y-2 text-sm">
                <h4 className="mb-3 flex items-center gap-2 font-black text-[#E8D7BD]"><KeyRound className="h-4 w-4 text-[#D6B16E]"/> بيانات الحساب</h4>
                <p className="break-all text-[#BBAA9B]">Auth UID: <span className="font-mono text-xs" dir="ltr">{account.id}</span></p>
                <p className="text-[#BBAA9B]">تاريخ الإنشاء: {new Date(account.createdAt).toLocaleString('ar-EG')}</p>
                <p className="text-[#BBAA9B]">آخر دخول: {dateLabel(account.lastSignInAt)}</p>
                {account.bannedUntil && <p className="text-red-200">إيقاف Auth حتى: {new Date(account.bannedUntil).toLocaleString('ar-EG')}</p>}
                {tenant && <><p className="text-[#BBAA9B]">الهاتف: {tenant.phone || '—'}</p><p className="text-[#BBAA9B]">اسم المستخدم: {tenant.username || '—'}</p><p className="break-all text-[#BBAA9B]">Tenant User ID: <span className="font-mono text-xs" dir="ltr">{tenant.id}</span></p><p className="text-[#BBAA9B]">نوع النشاط: {tenant.organization?.activity_type || '—'}</p><p className="text-[#BBAA9B]">حالة المنشأة: {tenant.organization?.is_active === false ? 'موقوفة' : 'نشطة'}</p></>}
              </div>
              <div className="space-y-4">
                {tenant && <div className="rounded-lg border border-white/5 p-3">
                  <h4 className="mb-3 font-bold text-[#E8D7BD]">إدارة صلاحية مستخدم المنشأة</h4>
                  <label className="mb-2 block text-xs text-[#9B887A]">الدور داخل المنشأة</label>
                  <Select value={tenant.role} disabled={busy === account.id} onValueChange={(role) => void patch(account, { action: 'set_tenant_role', role })} dir="rtl">
                    <SelectTrigger className="h-11 w-full rounded-xl border-white/10 bg-[#100B0C] text-sm text-white"><SelectValue placeholder="اختر الصلاحية" /></SelectTrigger>
                    <SelectContent className="rounded-xl border-[#C49A52]/20 bg-[#1A1213] text-white">
                      {Object.entries(roleLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" disabled={busy === account.id || !tenant.isActive} onClick={() => void patch(account, { action: 'set_tenant_status', isActive: false })} className="border-red-400/25 bg-transparent text-red-200"><Ban className="ml-1 h-3.5 w-3.5"/> إيقاف الحساب</Button>
                    <Button size="sm" variant="outline" disabled={busy === account.id || tenant.isActive} onClick={() => void patch(account, { action: 'set_tenant_status', isActive: true })} className="border-emerald-400/25 bg-transparent text-emerald-200"><CheckCircle2 className="ml-1 h-3.5 w-3.5"/> إعادة التفعيل</Button>
                  </div>
                </div>}
                {platform && <div className="rounded-lg border border-[#C49A52]/20 p-3">
                  <h4 className="mb-2 font-bold text-[#E8D7BD]">صلاحية إدارة المنصة</h4>
                  <p className="mb-3 text-xs text-[#9B887A]">إيقاف الصلاحية يمنع هذا الحساب من فتح لوحة Logixa، ولا يحذف حساب Auth.</p>
                  {platform.isActive ? <Button size="sm" variant="outline" disabled={busy === account.id} onClick={() => void patch(account, { action: 'set_platform_admin_status', isActive: false })} className="border-red-400/25 bg-transparent text-red-200"><Ban className="ml-1 h-3.5 w-3.5"/> إلغاء صلاحية مسؤول المنصة</Button> : <Button size="sm" variant="outline" disabled={busy === account.id} onClick={() => void patch(account, { action: 'set_platform_admin_status', isActive: true })} className="border-emerald-400/25 bg-transparent text-emerald-200"><CheckCircle2 className="ml-1 h-3.5 w-3.5"/> إعادة صلاحية المنصة</Button>}
                </div>}
                <div className="rounded-xl border border-rose-400/20 bg-rose-500/5 p-3">
                  <h4 className="mb-1 flex items-center gap-2 text-sm font-black text-rose-200"><Trash2 className="h-4 w-4" /> إدارة حذف الحساب</h4>
                  <p className="mb-3 text-[11px] leading-5 text-[#9B887A]">الأرشفة توقف الدخول وتحافظ على كل السجلات ويمكن التراجع عنها. الحذف النهائي لا يمكن التراجع عنه ويُرفض إذا كان للحساب سجلات مالية.</p>
                  <Button size="sm" variant="outline" disabled={busy === account.id} onClick={() => { setDeleteTarget(account); setDeleteMode('archive'); setDeleteConfirm(''); }} className="border-rose-400/25 bg-transparent text-rose-200 hover:bg-rose-500/10"><Trash2 className="ml-1 h-3.5 w-3.5" /> حذف / أرشفة الحساب</Button>
                </div>
                {!tenant && !platform && <p className="text-xs leading-6 text-amber-200">هذا الحساب موجود في Supabase Auth لكنه غير مرتبط بملف منشأة أو بصلاحية منصة. راجع مصدر إنشائه قبل ربطه بأي منشأة.</p>}
              </div>
            </div>}
          </article>;
        })}</div>}
      <footer className="flex flex-col gap-3 border-t border-white/10 px-4 py-3 text-xs text-[#9B887A] sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <span>الصفحة {page} · النتائج الحالية {filtered.length}</span>
        <div className="flex gap-2"><Button size="sm" variant="outline" disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))} className="border-white/10 bg-transparent text-[#E8D7BD]">السابق</Button><Button size="sm" variant="outline" disabled={!result?.pagination.hasMore || loading} onClick={() => setPage((value) => value + 1)} className="border-white/10 bg-transparent text-[#E8D7BD]">التالي</Button></div>
      </footer>
    </section>
    <p className="text-xs leading-6 text-[#8E7C70]">الحذف النهائي محجوب لأي حساب له سجلات مالية أو تدقيق؛ استخدم الأرشفة في هذه الحالة. لا تعرض اللوحة كلمات المرور أو PIN أو مفاتيح الجلسات.</p>

    <Dialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open) { setDeleteTarget(null); setDeleteConfirm(''); } }}>
      <DialogContent dir="rtl" className="max-w-lg rounded-2xl border border-[#C49A52]/25 bg-[#171011] text-[#F7F0E7]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-right text-lg font-black"><AlertTriangle className="h-5 w-5 text-amber-400" /> حذف حساب مسؤول المنصة</DialogTitle>
          <DialogDescription className="text-right text-xs leading-6 text-[#BBAA9B]">
            الحساب: <span className="font-bold text-white">{deleteTarget?.displayName || deleteTarget?.tenantUser?.fullName || deleteTarget?.email}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <button type="button" onClick={() => setDeleteMode('archive')} className={`w-full rounded-xl border p-4 text-right transition ${deleteMode === 'archive' ? 'border-[#C49A52]/50 bg-[#C49A52]/10' : 'border-white/10 hover:bg-white/5'}`}>
            <span className="block text-sm font-black">أرشفة الحساب (موصى به)</span>
            <span className="mt-1 block text-[11px] leading-5 text-[#A99789]">إيقاف الدخول وإلغاء الصلاحيات مع الاحتفاظ بكل الفواتير والقيود وسجل التدقيق. قابل للتراجع.</span>
          </button>
          <button type="button" onClick={() => setDeleteMode('purge')} className={`w-full rounded-xl border p-4 text-right transition ${deleteMode === 'purge' ? 'border-rose-400/50 bg-rose-500/10' : 'border-white/10 hover:bg-white/5'}`}>
            <span className="block text-sm font-black text-rose-200">حذف نهائي مع البيانات</span>
            <span className="mt-1 block text-[11px] leading-5 text-[#A99789]">يمسح الحساب وبياناته ولا يمكن التراجع. يُرفض تلقائيًا إذا كان للحساب أي سجل مالي أو تدقيق.</span>
          </button>
          {deleteMode === 'purge' && (
            <label className="block space-y-2">
              <span className="text-[11px] font-bold text-rose-200">اكتب بريد الحساب لتأكيد الحذف النهائي:</span>
              <span className="block font-mono text-xs text-[#8E7C70]" dir="ltr">{deleteTarget?.email || '—'}</span>
              <Input dir="ltr" value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)} placeholder="email@example.com" className="border-white/10 bg-[#100B0C] text-white" />
            </label>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => { setDeleteTarget(null); setDeleteConfirm(''); }} className="border-white/10 bg-transparent text-[#E8D7BD]">إلغاء</Button>
          <Button onClick={() => void removeAccount()} disabled={deleting || (deleteMode === 'purge' && !deleteConfirm.trim())} className={deleteMode === 'purge' ? 'bg-rose-600 text-white hover:bg-rose-700' : 'bg-[#9A2634] text-white hover:bg-[#B23845]'}>
            {deleting && <Loader2 className="ml-2 h-4 w-4 animate-spin" />}
            {deleteMode === 'purge' ? 'تأكيد الحذف النهائي' : 'تأكيد الأرشفة'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
