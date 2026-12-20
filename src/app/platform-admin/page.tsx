'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/core/supabase/supabase_client';
import { formatDateTime, formatNumber } from '@/lib/format';
import {
  Building2, CheckCircle2, Clock3, Ban, ArrowLeft, Users, Settings2,
  ClipboardList, Activity, RefreshCw, Loader2, ShieldCheck, AlertTriangle,
  CalendarClock, History,
} from 'lucide-react';

type OrganizationRow = {
  id: string;
  name: string;
  is_active: boolean;
  subscription_status?: string | null;
  subscription_tier?: string | null;
  subscription_expires_at?: string | null;
  trial_ends_at?: string | null;
  created_at: string;
};
type AuditLog = {
  id: string;
  action: string;
  org_id: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
};
type Overview = {
  summary: { total: number; active: number; trials: number; suspended: number };
  organizations?: OrganizationRow[];
  auditLogs?: AuditLog[];
};

const AUDIT_LABELS: Record<string, string> = {
  platform_admin_created: 'إنشاء مسؤول منصة',
  tenant_user_role_changed: 'تغيير دور مستخدم منشأة',
  tenant_user_activated: 'تفعيل مستخدم منشأة',
  tenant_user_suspended: 'إيقاف مستخدم منشأة',
  platform_admin_activated: 'تفعيل صلاحية مسؤول منصة',
  platform_admin_revoked: 'إلغاء صلاحية مسؤول منصة',
  public_site_settings_updated: 'تحديث إعدادات الموقع العام',
  platform_account_archived: 'أرشفة حساب منصة',
  platform_account_purged: 'حذف نهائي لحساب منصة',
  subscription_activated: 'تفعيل اشتراك منشأة',
  subscription_renewed: 'تجديد اشتراك منشأة',
  organization_activated: 'تفعيل منشأة',
  organization_suspended: 'إيقاف منشأة',
  organization_lifetime_granted: 'منح تفعيل مدى الحياة',
};

const STATUS_META: Record<string, { label: string; color: string; bar: string }> = {
  lifetime: { label: 'مدى الحياة', color: 'text-[#D6B16E]', bar: 'bg-[#C49A52]' },
  active: { label: 'اشتراك نشط', color: 'text-emerald-400', bar: 'bg-emerald-500' },
  trial: { label: 'فترة تجريبية', color: 'text-amber-400', bar: 'bg-amber-500' },
  suspended: { label: 'موقوفة', color: 'text-rose-400', bar: 'bg-rose-500' },
  other: { label: 'غير محددة', color: 'text-slate-400', bar: 'bg-slate-500' },
};

function statusOf(org: OrganizationRow): keyof typeof STATUS_META {
  if (!org.is_active || org.subscription_status === 'suspended' || org.subscription_status === 'cancelled') return 'suspended';
  if (org.subscription_status === 'lifetime') return 'lifetime';
  if (org.subscription_status === 'active') return 'active';
  if (org.subscription_tier === 'trial' || org.subscription_status === 'trial' || !org.subscription_status) return 'trial';
  return 'other';
}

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
    { label: 'إجمالي المنشآت', value: data?.summary.total ?? 0, icon: Building2, tone: 'text-[#D6B16E]', ring: 'border-[#C49A52]/25 bg-[#C49A52]/10' },
    { label: 'اشتراكات نشطة', value: data?.summary.active ?? 0, icon: CheckCircle2, tone: 'text-emerald-400', ring: 'border-emerald-400/20 bg-emerald-500/10' },
    { label: 'حسابات تجريبية', value: data?.summary.trials ?? 0, icon: Clock3, tone: 'text-amber-400', ring: 'border-amber-400/20 bg-amber-500/10' },
    { label: 'منشآت معلقة', value: data?.summary.suspended ?? 0, icon: Ban, tone: 'text-rose-400', ring: 'border-rose-400/20 bg-rose-500/10' },
  ];

  const shortcuts = [
    { href: '/platform-admin/organizations', label: 'المنشآت والاشتراكات', description: 'الحسابات، التفعيل، التجديد، التعليق.', icon: Building2 },
    { href: '/platform-admin/accounts', label: 'الحسابات والصلاحيات', description: 'الأدوار، حالات الحسابات، مسؤولو المنصة.', icon: Users },
    { href: '/platform-admin/health', label: 'صحة النظام', description: 'فحص الخدمات ومؤشرات الصلاحيات.', icon: Activity },
    { href: '/platform-admin/settings', label: 'إعدادات الموقع', description: 'الأرقام التسويقية وروابط التواصل.', icon: Settings2 },
    { href: '/platform-admin/audit', label: 'سجل التدقيق', description: 'الإجراءات الإدارية وتوقيتها.', icon: ClipboardList },
  ];

  const organizations = data?.organizations || [];

  const distribution = useMemo(() => {
    const counts: Record<string, number> = { lifetime: 0, active: 0, trial: 0, suspended: 0, other: 0 };
    for (const org of organizations) counts[statusOf(org)] += 1;
    const total = organizations.length || 1;
    return (Object.keys(STATUS_META) as (keyof typeof STATUS_META)[])
      .map((key) => ({ key, count: counts[key], percent: Math.round((counts[key] / total) * 100), ...STATUS_META[key] }))
      .filter((row) => row.count > 0);
  }, [organizations]);

  const attention = useMemo(() => {
    const now = Date.now();
    return organizations
      .map((org) => {
        const status = statusOf(org);
        if (status === 'lifetime' || status === 'suspended') return null;
        const date = status === 'trial' ? (org.trial_ends_at || org.subscription_expires_at) : org.subscription_expires_at;
        if (!date) return null;
        const days = Math.ceil((new Date(date).getTime() - now) / 86_400_000);
        if (days > 14) return null;
        return { org, days };
      })
      .filter((row): row is { org: OrganizationRow; days: number } => Boolean(row))
      .sort((a, b) => a.days - b.days)
      .slice(0, 6);
  }, [organizations]);

  const recentActivity = (data?.auditLogs || []).slice(0, 6);
  const orgName = (orgId: string | null) => organizations.find((org) => org.id === orgId)?.name || null;

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-col items-stretch gap-5 rounded-3xl border border-[#C49A52]/20 bg-gradient-to-l from-[#2A1719] via-[#1B1213] to-[#171011] p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between">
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
          <div key={card.label} className="rounded-2xl border border-[#C49A52]/15 bg-[#1A1213] p-5 shadow-sm transition hover:border-[#C49A52]/35">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-bold text-[#BBAA9B]">{card.label}</span>
              <span className={`grid h-10 w-10 place-items-center rounded-xl border ${card.ring} ${card.tone}`}><card.icon className="h-5 w-5" /></span>
            </div>
            {loading ? (
              <div className="mt-5 h-10 w-20 animate-pulse rounded-lg bg-white/10" />
            ) : (
              <p className="mt-5 text-4xl font-black tabular-nums text-[#F7F0E7]">{formatNumber(card.value)}</p>
            )}
          </div>
        ))}
      </section>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <section className="rounded-2xl border border-[#C49A52]/15 bg-[#1A1213] p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-black text-[#F7F0E7]">اختصارات الإدارة</h2>
              <p className="mt-1 text-[11px] text-[#8E7C70]">أقسام التحكم الرئيسية في المنصة</p>
            </div>
            <span className="rounded-full border border-[#C49A52]/20 bg-[#C49A52]/10 px-2.5 py-1 text-[10px] font-black text-[#D6B16E]">{shortcuts.length} أقسام</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {shortcuts.map((item) => (
              <Link key={item.href} href={item.href} className="group flex items-center gap-3 rounded-xl border border-white/10 bg-[#100B0C] p-4 transition hover:border-[#C49A52]/40 hover:bg-[#211617]">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-[#C49A52]/20 bg-[#C49A52]/10 text-[#D6B16E]"><item.icon className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-black text-[#F7F0E7]">{item.label}</span>
                  <span className="mt-1 block truncate text-[11px] text-[#A99789]">{item.description}</span>
                </span>
                <ArrowLeft className="h-4 w-4 shrink-0 text-[#8E7C70] transition group-hover:-translate-x-1 group-hover:text-[#D6B16E]" />
              </Link>
            ))}
          </div>
        </section>

        <div className="space-y-5">
          <section className="rounded-2xl border border-[#C49A52]/15 bg-[#1A1213] p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 className="text-base font-black text-[#F7F0E7]">توزيع الاشتراكات</h2>
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-[#C49A52]/10 text-[#D6B16E]"><Activity className="h-4 w-4" /></span>
            </div>
            {loading ? (
              <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-8 animate-pulse rounded-lg bg-white/5" />)}</div>
            ) : distribution.length === 0 ? (
              <p className="py-4 text-center text-xs text-[#8E7C70]">لا توجد منشآت مسجلة بعد.</p>
            ) : (
              <div className="space-y-3">
                <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/5">
                  {distribution.map((row) => <span key={row.key} className={row.bar} style={{ width: `${row.percent}%` }} title={`${row.label}: ${row.count}`} />)}
                </div>
                {distribution.map((row) => (
                  <div key={row.key} className="flex items-center justify-between gap-3 text-xs">
                    <span className="flex items-center gap-2 font-bold text-[#C8B7A7]"><span className={`h-2 w-2 rounded-full ${row.bar}`} />{row.label}</span>
                    <span className="flex items-center gap-2 tabular-nums">
                      <span className="text-[#8E7C70]">{row.percent}%</span>
                      <span className={`font-black ${row.color}`}>{formatNumber(row.count)}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-[#C49A52]/15 bg-[#1A1213] p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 className="text-base font-black text-[#F7F0E7]">آخر الإجراءات الإدارية</h2>
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-[#C49A52]/10 text-[#D6B16E]"><History className="h-4 w-4" /></span>
            </div>
            {loading ? (
              <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-white/5" />)}</div>
            ) : recentActivity.length === 0 ? (
              <p className="py-4 text-center text-xs text-[#8E7C70]">لا توجد إجراءات مسجلة بعد.</p>
            ) : (
              <ol className="space-y-3">
                {recentActivity.map((log) => (
                  <li key={log.id} className="flex items-start gap-3">
                    <span className="mt-1 grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-[#C49A52]/15 bg-[#C49A52]/10 text-[#D6B16E]"><ClipboardList className="h-3.5 w-3.5" /></span>
                    <div className="min-w-0 flex-1 border-b border-white/5 pb-3 last:border-0 last:pb-0">
                      <p className="truncate text-xs font-black text-[#E8D7BD]">{AUDIT_LABELS[log.action] || log.action}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-[#8E7C70]">
                        <span>{formatDateTime(log.created_at)}</span>
                        {orgName(log.org_id) && <span className="text-[#A99789]">· {orgName(log.org_id)}</span>}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="rounded-2xl border border-[#C49A52]/15 bg-[#1A1213] p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 className="text-base font-black text-[#F7F0E7]">تحتاج متابعة</h2>
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-amber-500/10 text-amber-400"><AlertTriangle className="h-4 w-4" /></span>
            </div>
            {loading ? (
              <div className="h-10 animate-pulse rounded-lg bg-white/5" />
            ) : attention.length === 0 ? (
              <p className="flex items-center gap-2 py-2 text-xs font-bold text-emerald-400"><CheckCircle2 className="h-4 w-4" /> لا توجد اشتراكات قاربت على الانتهاء خلال 14 يومًا.</p>
            ) : (
              <ul className="space-y-2.5">
                {attention.map(({ org, days }) => (
                  <li key={org.id} className="flex items-center justify-between gap-3 rounded-xl border border-white/5 bg-[#100B0C] px-3 py-2.5">
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-black text-[#E8D7BD]">{org.name}</span>
                      <span className="mt-0.5 block text-[10px] text-[#8E7C70]">{STATUS_META[statusOf(org)].label}</span>
                    </span>
                    <span className={`shrink-0 rounded-lg px-2 py-1 text-[10px] font-black ${days < 0 ? 'bg-rose-500/10 text-rose-300' : 'bg-amber-500/10 text-amber-300'}`}>
                      {days < 0 ? `منتهي منذ ${Math.abs(days)} يوم` : days === 0 ? 'ينتهي اليوم' : `باقي ${days} يوم`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Link href="/platform-admin/organizations" className="mt-4 inline-flex items-center gap-1.5 text-[11px] font-black text-[#D6B16E] hover:text-[#F0D8A9]">
              <CalendarClock className="h-3.5 w-3.5" /> مراجعة كل المنشآت والاشتراكات <ArrowLeft className="h-3.5 w-3.5" />
            </Link>
          </section>
        </div>
      </div>
    </div>
  );
}
