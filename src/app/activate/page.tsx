'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MessageCircle, Check, ArrowLeft, ShieldCheck, PhoneCall } from 'lucide-react';

const WHATSAPP_NUMBER = '201034145441';

export default function ActivatePage() {
  const [orgName, setOrgName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [activity, setActivity] = useState('');
  const [sent, setSent] = useState(false);
  const [plan, setPlan] = useState<'monthly' | 'annual'>('monthly');

  const message = [
    'طلب تفعيل حساب Falcon ERP',
    '',
    `المنشأة: ${orgName || '—'}`,
    `البريد الإلكتروني: ${email || '—'}`,
    `رقم التواصل: ${phone || '—'}`,
    `مجال النشاط: ${activity || '—'}`,
    '',
    `الباقة المختارة: ${plan === 'monthly' ? 'شهري — 900 جنيه رسوم تفعيل أول مرة ثم 200 جنيه شهريًا' : 'سنوي — 3,000 جنيه مقدمًا لمدة 12 شهرًا ثم 3,000 جنيه عند التجديد السنوي'}.`,
    'أرجو استكمال إجراءات تفعيل الحساب.'
  ].join('\n');

  const href = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;

  return (
    <main className="min-h-screen bg-[#120C0D] px-5 py-14 text-[#F7F0E7]" dir="rtl">
      <div className="mx-auto max-w-3xl">
        <div className="mb-8 flex items-center justify-between">
          <Link href="/" className="text-sm text-slate-400 hover:text-white">← العودة للرئيسية</Link>
          <div className="flex items-center gap-2 text-sm font-bold text-[#D6B16E]"><ShieldCheck className="h-4 w-4" /> تفعيل آمن</div>
        </div>

        <div className="rounded-3xl border border-white/10 bg-white/5 p-7 sm:p-10">
          <h1 className="text-3xl font-black">تفعيل حسابك</h1>
          <p className="mt-3 leading-relaxed text-slate-300">
            أرسل بيانات المنشأة والحساب عبر واتساب، وسيتواصل معك فريق Logixa Digital Systems لإتمام التفعيل بعد انتهاء فترة التجربة المجانية.
          </p>

          <div className="mt-7 grid gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label className="text-slate-300">اسم المنشأة</Label>
              <Input value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="مثال: شركة فارس للتوريدات" className="bg-white/5 text-white placeholder:text-slate-600" />
            </div>
            <div className="space-y-2">
              <Label className="text-slate-300">البريد الإلكتروني للحساب</Label>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" className="bg-white/5 text-white placeholder:text-slate-600" />
            </div>
            <div className="space-y-2">
              <Label className="text-slate-300">رقم التواصل</Label>
              <Input dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="01xxxxxxxxx" className="bg-white/5 text-left text-white placeholder:text-slate-600" />
            </div>
            <div className="space-y-2">
              <Label className="text-slate-300">مجال النشاط</Label>
              <Input value={activity} onChange={(e) => setActivity(e.target.value)} placeholder="محل موبايل / سوبر ماركت / ورشة..." className="bg-white/5 text-white placeholder:text-slate-600" />
            </div>
          </div>

          <div className="mt-7 space-y-3">
            <div className="text-sm font-bold text-slate-200">اختر نظام الاشتراك</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <button type="button" onClick={() => { setPlan('monthly'); setSent(false); }} aria-pressed={plan === 'monthly'} className={`rounded-2xl border p-5 text-right transition ${plan === 'monthly' ? 'border-[#C49A52] bg-[#9A2634]/20 ring-1 ring-[#C49A52]/40' : 'border-white/10 bg-white/5 hover:border-[#C49A52]/40'}`}>
                <span className="text-sm font-bold text-[#E7C987]">الاشتراك الشهري</span>
                <span className="mt-2 block text-2xl font-black text-white">900 ج.م</span>
                <span className="mt-1 block text-xs text-slate-300">رسوم التفعيل لأول مرة</span>
                <span className="mt-3 block border-t border-white/10 pt-3 text-lg font-black text-white">200 ج.م / شهر</span>
                <span className="mt-1 block text-xs text-slate-400">تجديد شهري</span>
              </button>
              <button type="button" onClick={() => { setPlan('annual'); setSent(false); }} aria-pressed={plan === 'annual'} className={`rounded-2xl border p-5 text-right transition ${plan === 'annual' ? 'border-[#C49A52] bg-[#C49A52]/15 ring-1 ring-[#C49A52]/40' : 'border-white/10 bg-white/5 hover:border-[#C49A52]/40'}`}>
                <span className="text-sm font-bold text-[#E7C987]">الاشتراك السنوي</span>
                <span className="mt-2 block text-2xl font-black text-white">3,000 ج.م</span>
                <span className="mt-1 block text-xs text-slate-300">مقدمًا لمدة 12 شهرًا</span>
                <span className="mt-3 block border-t border-white/10 pt-3 text-lg font-black text-white">3,000 ج.م / سنة</span>
                <span className="mt-1 block text-xs text-slate-400">تجديد سنوي</span>
              </button>
            </div>
            <div className="rounded-2xl border border-emerald-400/20 bg-emerald-500/10 p-4">
              <PhoneCall className="h-5 w-5 text-emerald-300" />
              <div className="mt-2 text-sm text-slate-300">رقم التفعيل والدفع — واتساب وفودافون كاش</div>
              <div dir="ltr" className="mt-1 text-xl font-black tracking-wider text-emerald-300">01034145441</div>
            </div>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-4">
            <a href={href} target="_blank" rel="noreferrer" onClick={() => setSent(true)}>
              <Button size="lg" className="h-12 gap-2 bg-emerald-600 hover:bg-emerald-500">
                <MessageCircle className="h-5 w-5" /> إرسال طلب التفعيل عبر واتساب
              </Button>
            </a>
            {sent && <span className="flex items-center gap-2 text-sm text-emerald-300"><Check className="h-4 w-4" /> تم فتح واتساب برسالتك جاهزة</span>}
          </div>
          <p className="mt-4 text-xs text-slate-500">بياناتك تُرسل فقط إلى رقم الشركة الرسمي ولا تُخزن في أي مكان آخر.</p>
        </div>

        <div className="mt-6 flex flex-wrap gap-6 text-sm text-slate-400">
          <Link href="/login" className="hover:text-white">تسجيل الدخول</Link>
          <Link href="/register" className="hover:text-white">إنشاء حساب جديد</Link>
          <Link href="/" className="hover:text-white">عن المنظومة</Link>
        </div>
      </div>
    </main>
  );
}
