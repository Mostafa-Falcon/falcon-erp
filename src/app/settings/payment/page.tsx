'use client';

import React, { useEffect, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSessionStore } from '@/core/state/useSessionStore';
import { SettingsRepository } from '@/modules/settings/settings_repository';
import { db } from '@/core/db/app_database';
import type { Organization } from '@/types';
import { MessageCircle, Save, ShieldCheck, Smartphone, Wallet } from 'lucide-react';
import { toast } from 'sonner';

const WHATSAPP_NUMBER = '01034145441';
const DEFAULT_VODAFONE = '01034145441';
const DEFAULT_INSTAPAY = 'mostafamossa200@instapay';

export default function PaymentActivationPage() {
  const { currentUser } = useSessionStore();
  const orgId = currentUser?.org_id || '';
  const isOwner = currentUser?.role === 'owner' || currentUser?.role === 'super_admin';
  const [org, setOrg] = useState<Organization | null>(null);
  const [method, setMethod] = useState<'vodafone' | 'instapay'>('vodafone');
  const [plan, setPlan] = useState<'monthly' | 'annual'>('monthly');
  const [vodafone, setVodafone] = useState(DEFAULT_VODAFONE);
  const [instapay, setInstapay] = useState(DEFAULT_INSTAPAY);
  const [accountName, setAccountName] = useState('شركه الكميلي للتوريدات العموميه');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!orgId) return;
    void (async () => {
      const organization = await db.organizations.get(orgId);
      if (organization) {
        setOrg(organization);
        setAccountName(organization.name || accountName);
      }
      const [m, v, i, p] = await Promise.all([
        SettingsRepository.getSetting('payment_method'),
        SettingsRepository.getSetting('payment_vodafone_number'),
        SettingsRepository.getSetting('payment_instapay_handle'),
        SettingsRepository.getSetting('subscription_plan'),
      ]);
      if (m?.value === 'instapay' || m?.value === 'vodafone') setMethod(m.value);
      if (p?.value === 'annual' || p?.value === 'monthly') setPlan(p.value);
      if (v?.value) setVodafone(String(v.value));
      if (i?.value) setInstapay(String(i.value));
    })();
  }, [orgId]);

  const save = async () => {
    if (!orgId || !isOwner) return;
    setSaving(true);
    try {
      await Promise.all([
        SettingsRepository.setSetting(orgId, 'payment_method', method, 'طريقة الدفع المفضلة للتفعيل'),
        SettingsRepository.setSetting(orgId, 'payment_vodafone_number', vodafone, 'رقم فودافون كاش'),
        SettingsRepository.setSetting(orgId, 'payment_instapay_handle', instapay, 'معرف إنستا بي'),
        SettingsRepository.setSetting(orgId, 'subscription_plan', plan, 'نوع الاشتراك المختار'),
      ]);
      toast.success('تم حفظ إعدادات الدفع للمنشأة.');
    } catch {
      toast.error('تعذر حفظ إعدادات الدفع.');
    } finally {
      setSaving(false);
    }
  };

  const share = () => {
    const details = method === 'instapay'
      ? `إنستا بي: ${instapay}`
      : `فودافون كاش: ${vodafone}`;
    const planText = plan === 'annual' ? 'اشتراك سنوي — 3,000 ج.م' : 'اشتراك شهري — 200 ج.م';
    const message = `طلب تفعيل / تجديد اشتراك\nالمنشأة: ${accountName}\nنوع الاشتراك: ${planText}\nطريقة الدفع: ${details}\nحالة الحساب: ${org?.subscription_status === 'lifetime' ? 'مفعّل مدى الحياة' : org?.subscription_status === 'active' ? 'نشط' : 'تجريبي'}\nالرجاء تأكيد التحويل وإتمام التفعيل.`;
    window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
  };

  const statusLabel = org?.subscription_status === 'lifetime' ? 'مفعّل مدى الحياة'
    : org?.subscription_status === 'active' ? 'اشتراك نشط'
    : org?.subscription_status === 'suspended' ? 'موقوف'
    : 'فترة تجريبية';

  if (org?.subscription_status === 'lifetime') {
    return (
      <AppShell title="الدفع والتفعيل" subtitle="حالة الحساب">
        <div className="mx-auto w-full max-w-2xl" dir="rtl">
          <div className="rounded-2xl border border-emerald-400/25 bg-emerald-500/10 p-8 text-center">
            <ShieldCheck className="mx-auto mb-3 h-10 w-10 text-emerald-500" />
            <h2 className="text-xl font-black text-emerald-700 dark:text-emerald-300">حسابك مفعّل مدى الحياة</h2>
            <p className="mt-2 text-sm text-[#A99789]">لا يوجد اشتراك مستحق للدفع. يمكنك مراجعة باقي الإعدادات من القائمة.</p>
          </div>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell title="الدفع والتفعيل" subtitle="اختر طريقة الدفع، وأرسل بيانات التحويل لتفعيل حساب المنشأة">
      <div className="mx-auto w-full max-w-4xl space-y-6" dir="rtl">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#C49A52]/20 bg-gradient-to-l from-[#211617] to-[#171011] p-5">
          <div>
            <p className="text-xs font-bold text-[#BBAA9B]">حالة الاشتراك</p>
            <h2 className="mt-1 text-xl font-black text-[#F7F0E7]">{statusLabel}</h2>
            <p className="mt-1 text-xs text-[#A99789]">
              {org?.trial_ends_at ? `ينتهي في ${new Date(org.trial_ends_at).toLocaleDateString('ar-EG')}` : 'لا يوجد تاريخ انتهاء مسجل'}
            </p>
          </div>
          <Button onClick={share} className="bg-[#25D366] text-white hover:bg-[#1EBE57]">
            <MessageCircle className="ml-2 h-4 w-4" /> إرسال بيانات الدفع على واتساب
          </Button>
        </div>

        <section className="rounded-2xl border border-border bg-surface p-5">
          <h3 className="text-base font-black">نوع الاشتراك</h3>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <button type="button" disabled={!isOwner} onClick={() => setPlan('monthly')} className={`rounded-xl border p-4 text-right transition ${plan === 'monthly' ? 'border-[#C49A52]/50 bg-[#C49A52]/10' : 'border-border hover:bg-muted/40'}`}>
              <span className="block text-sm font-black">اشتراك شهري</span>
              <span className="mt-1 block text-2xl font-black tabular-nums text-[#B8863E]">200 ج.م</span>
              <span className="mt-1 block text-xs text-muted-foreground">تجديد كل شهر</span>
            </button>
            <button type="button" disabled={!isOwner} onClick={() => setPlan('annual')} className={`rounded-xl border p-4 text-right transition ${plan === 'annual' ? 'border-[#C49A52]/50 bg-[#C49A52]/10' : 'border-border hover:bg-muted/40'}`}>
              <span className="block text-sm font-black">اشتراك سنوي</span>
              <span className="mt-1 block text-2xl font-black tabular-nums text-[#B8863E]">3,000 ج.م</span>
              <span className="mt-1 block text-xs text-muted-foreground">تجديد كل سنة</span>
            </button>
          </div>

          <h3 className="mt-6 text-base font-black">طريقة الدفع المفضلة</h3>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <button type="button" disabled={!isOwner} onClick={() => setMethod('vodafone')} className={`flex items-center gap-3 rounded-xl border p-4 text-right transition ${method === 'vodafone' ? 'border-[#C49A52]/50 bg-[#C49A52]/10' : 'border-border hover:bg-muted/40'}`}>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-red-500/10 text-red-500"><Wallet className="h-5 w-5" /></span>
              <span><span className="block text-sm font-black">فودافون كاش</span><span className="mt-1 block text-xs text-muted-foreground">تحويل بنكي عبر رقم الهاتف</span></span>
            </button>
            <button type="button" disabled={!isOwner} onClick={() => setMethod('instapay')} className={`flex items-center gap-3 rounded-xl border p-4 text-right transition ${method === 'instapay' ? 'border-[#C49A52]/50 bg-[#C49A52]/10' : 'border-border hover:bg-muted/40'}`}>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-violet-500/10 text-violet-500"><Smartphone className="h-5 w-5" /></span>
              <span><span className="block text-sm font-black">إنستا بي</span><span className="mt-1 block text-xs text-muted-foreground">تحويل عبر معرف InstaPay</span></span>
            </button>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className="space-y-2 text-sm font-bold">
              <span>اسم الحساب / المنشأة</span>
              <Input value={accountName} onChange={(e) => setAccountName(e.target.value)} disabled={!isOwner} />
            </label>
            <label className="space-y-2 text-sm font-bold">
              <span>{method === 'instapay' ? 'معرف إنستا بي' : 'رقم فودافون كاش'}</span>
              <Input dir="ltr" value={method === 'instapay' ? instapay : vodafone} onChange={(e) => method === 'instapay' ? setInstapay(e.target.value) : setVodafone(e.target.value)} disabled={!isOwner} />
            </label>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button onClick={() => void save()} disabled={!isOwner || saving} className="bg-[#9A2634] text-white hover:bg-[#B23845]">
              <Save className="ml-2 h-4 w-4" /> حفظ الإعدادات
            </Button>
            <span className="text-xs text-muted-foreground">الرسالة تُرسل إلى رقم التفعيل الرسمي: {WHATSAPP_NUMBER}</span>
          </div>
        </section>

        <p className="rounded-xl border border-white/5 bg-[#171011] px-4 py-3 text-xs leading-6 text-[#9B887A]">
          يتم إتمام التفعيل بواسطة مسؤول المنصة بعد التحقق من التحويل. هذه الصفحة لا تُفعّل الحساب تلقائيًا.
        </p>
      </div>
    </AppShell>
  );
}
