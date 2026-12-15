'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ContactsRepository } from '@/modules/contacts/contacts_repository';
import type { Contact, ContactType } from '@/types';
import { ArrowRight, Landmark, Save, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

type FinancialContactType = Extract<ContactType, 'lender' | 'borrower'>;

export function FinancialContactForm({ orgId, kind, initial }: { orgId: string; kind: FinancialContactType; initial?: Contact | null }) {
  const router = useRouter();
  const isEdit = Boolean(initial);
  const isLender = kind === 'lender';
  const title = isLender ? 'قارض' : 'مقترض';
  const returnPath = isLender ? '/contacts/lenders' : '/contacts/borrowers';
  const [name, setName] = useState(initial?.name || '');
  const [phone, setPhone] = useState(initial?.phone || '');
  const [mobile, setMobile] = useState(initial?.mobile || '');
  const [email, setEmail] = useState(initial?.email || '');
  const [address, setAddress] = useState(initial?.address || '');
  const [notes, setNotes] = useState(initial?.notes || '');
  const [openingBalance, setOpeningBalance] = useState(String(Math.abs(initial?.current_balance || 0)));
  const [active, setActive] = useState(initial?.is_active ?? true);
  const [saving, setSaving] = useState(false);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return toast.error('أدخل اسم الشخص أو الجهة.');
    const amount = Number(openingBalance || 0);
    if (!Number.isFinite(amount) || amount < 0) return toast.error('قيمة الرصيد الافتتاحي غير صالحة.');
    setSaving(true);
    try {
      if (initial) {
        const updated = await ContactsRepository.updateContact(initial.id, {
          name: name.trim(), phone: phone.trim() || undefined, mobile: mobile.trim() || undefined,
          email: email.trim() || undefined, address: address.trim() || undefined,
          notes: notes.trim() || undefined, is_active: active, type: kind,
        }, orgId);
        if (!updated) throw new Error('تعذر تحديث جهة الاتصال.');
        toast.success(`تم تحديث بيانات ${title} بنجاح.`);
      } else {
        // Positive balance = contact owes the business; negative = business owes the contact.
        const opening = amount === 0 ? 0 : isLender ? -amount : amount;
        await ContactsRepository.createContact({
          org_id: orgId, name: name.trim(), type: kind,
          phone: phone.trim() || undefined, mobile: mobile.trim() || undefined,
          email: email.trim() || undefined, address: address.trim() || undefined,
          notes: notes.trim() || undefined, credit_limit: 0, is_active: active,
        }, opening);
        toast.success(`تم تسجيل ${title} بنجاح.`);
      }
      router.push(returnPath);
    } catch (error) {
      console.error(`[FinancialContactForm:${kind}]`, error);
      toast.error(error instanceof Error ? error.message : `تعذر حفظ بيانات ${title}.`);
    } finally {
      setSaving(false);
    }
  };

  return <form onSubmit={save} className="mx-auto max-w-5xl space-y-5" dir="rtl">
    <div className="flex flex-wrap items-center justify-between gap-3"><Button type="button" variant="outline" onClick={() => router.push(returnPath)} className="gap-2"><ArrowRight className="h-4 w-4"/> رجوع</Button><Button type="submit" disabled={saving} className="gap-2">{saving ? <Loader2 className="h-4 w-4 animate-spin"/> : <Save className="h-4 w-4"/>}{isEdit ? 'حفظ التعديلات' : `حفظ ${title}`}</Button></div>
    <Card className="overflow-hidden rounded-2xl"><CardHeader className="border-b border-border bg-gradient-to-l from-primary/10 to-transparent"><div className="flex items-center gap-3"><div className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary"><Landmark className="h-5 w-5"/></div><div><CardTitle>{isEdit ? `تعديل بيانات ${title}` : `إضافة ${title} جديد`}</CardTitle><CardDescription>{isLender ? 'شخص أو جهة أقرضت المنشأة أموالًا، وتُسجل المديونية المستحقة له.' : 'شخص أو جهة أقرضتها المنشأة أموالًا، وتُسجل المبالغ المستحقة للتحصيل.'}</CardDescription></div></div></CardHeader>
      <CardContent className="grid gap-4 p-5 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2"><Label>اسم الشخص / الجهة *</Label><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={160} placeholder="الاسم بالكامل"/></div>
        <div className="space-y-2"><Label>رقم الهاتف</Label><Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel"/></div>
        <div className="space-y-2"><Label>رقم بديل</Label><Input value={mobile} onChange={(e) => setMobile(e.target.value)} inputMode="tel"/></div>
        <div className="space-y-2"><Label>البريد الإلكتروني</Label><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr"/></div>
        <div className="space-y-2"><Label>العنوان</Label><Input value={address} onChange={(e) => setAddress(e.target.value)}/></div>
        {!isEdit && <div className="space-y-2 sm:col-span-2"><Label>الرصيد الافتتاحي (ج.م)</Label><Input type="number" min="0" step="0.01" value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)}/><p className="text-xs text-muted-foreground">{isLender ? 'سيُسجل كرصيد دائن: المنشأة مدينة لهذا القارض.' : 'سيُسجل كرصيد مدين: هذا المقترض مدين للمنشأة.'}</p></div>}
        <div className="space-y-2 sm:col-span-2"><Label>ملاحظات</Label><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={2000}/></div>
        <div className="flex items-center justify-between rounded-xl border border-border p-3 sm:col-span-2"><div><p className="text-sm font-bold">حالة الجهة</p><p className="text-xs text-muted-foreground">تعطيل الجهة يمنع اختيارها في العمليات الجديدة.</p></div><Switch checked={active} onCheckedChange={setActive}/></div>
      </CardContent>
    </Card>
  </form>;
}
