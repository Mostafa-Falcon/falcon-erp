'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { db } from '@/core/db/app_database';
import { useSessionStore } from '@/core/state/useSessionStore';
import { ContactsRepository } from '@/modules/contacts/contacts_repository';
import { formatNumber } from '@/lib/format';
import type { Contact, ContactTransaction, PurchaseInvoice, SalesInvoice, FinancialVoucher, OwnerLoan } from '@/types';
import { ArrowRight, Building2, CalendarDays, FileText, Wallet, Phone, Mail, MapPin, RefreshCw, UserRound, ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { toast } from 'sonner';

const TYPE_LABEL: Record<string, string> = {
  customer: 'عميل', supplier: 'مورد', both: 'عميل / مورد', lender: 'قارض', borrower: 'مقترض', owner: 'صاحب المنشأة',
};
const REF_LABEL: Record<string, string> = {
  sale_invoice: 'فاتورة مبيعات', sale_return: 'مرتجع مبيعات', purchase_invoice: 'فاتورة مشتريات',
  purchase_return: 'مرتجع مشتريات', receipt_voucher: 'سند قبض', payment_voucher: 'سند صرف',
  opening_balance: 'رصيد افتتاحي', owner_loan: 'قرض', owner_draw: 'سحب صاحب المنشأة', manual: 'تسوية يدوية',
  installment_plan: 'خطة تقسيط', installment_schedule: 'قسط', maintenance_ticket: 'أمر صيانة',
};
const money = (value: number) => `${formatNumber(value || 0)} ج.م`;

export default function ContactProfilePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { currentUser } = useSessionStore();
  const contactId = params.id;
  const orgId = currentUser?.org_id || '';
  const [contact, setContact] = useState<Contact | null>(null);
  const [transactions, setTransactions] = useState<ContactTransaction[]>([]);
  const [sales, setSales] = useState<SalesInvoice[]>([]);
  const [purchases, setPurchases] = useState<PurchaseInvoice[]>([]);
  const [vouchers, setVouchers] = useState<FinancialVoucher[]>([]);
  const [loans, setLoans] = useState<OwnerLoan[]>([]);
  const [loading, setLoading] = useState(true);
  const [docTab, setDocTab] = useState<'sales' | 'purchases' | 'vouchers' | 'loans'>('sales');

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!orgId || !contactId) return;
      setLoading(true);
      try {
        const found = await ContactsRepository.getById(contactId, orgId);
        // Never trust an identifier alone: the contact must belong to the active tenant.
        if (!found || found.org_id !== orgId) {
          if (active) {
            setContact(null);
            toast.error('جهة الاتصال غير موجودة أو غير متاحة لهذا الحساب.');
          }
          return;
        }
        const [statement, salesRows, purchaseRows, voucherRows, loanRows] = await Promise.all([
          ContactsRepository.getStatement(contactId, orgId),
          db.sales_invoices.where('customer_id').equals(contactId).toArray(),
          db.purchase_invoices.where('supplier_id').equals(contactId).toArray(),
          db.financial_vouchers.where('contact_id').equals(contactId).toArray(),
          Promise.all([
            db.owner_loans.where('lender_id').equals(contactId).toArray(),
            db.owner_loans.where('payee_contact_id').equals(contactId).toArray(),
          ]).then(([asLender, asPayee]) => [...asLender, ...asPayee.filter((loan) => !asLender.some((item) => item.id === loan.id))]),
        ]);
        if (!active) return;
        setContact(found);
        setTransactions(statement.filter((row) => row.org_id === orgId).sort((a, b) => a.created_at.localeCompare(b.created_at)));
        setSales(salesRows.filter((row) => row.org_id === orgId && !row.is_deleted && row.status !== 'cancelled'));
        setPurchases(purchaseRows.filter((row) => row.org_id === orgId && !row.is_deleted && row.status !== 'cancelled'));
        setVouchers(voucherRows.filter((row) => row.org_id === orgId && !row.is_reversed));
        setLoans(loanRows.filter((row) => row.org_id === orgId && !row.is_reversed));
      } catch (error) {
        console.error('[ContactProfile] load failed:', error);
        if (active) toast.error('تعذر تحميل سجل جهة الاتصال.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [contactId, orgId]);

  const totalSales = useMemo(() => sales.reduce((sum, row) => sum + (row.total || 0), 0), [sales]);
  const totalPurchases = useMemo(() => purchases.reduce((sum, row) => sum + (row.total || 0), 0), [purchases]);
  const timeline = useMemo(() => transactions.map((row) => ({
    id: row.id, date: row.created_at, title: REF_LABEL[row.reference_type] || row.reference_type,
    detail: row.notes || 'حركة مالية مسجلة', debit: row.debit || 0, credit: row.credit || 0,
    balance: row.balance_after || 0, referenceType: row.reference_type, referenceId: row.reference_id,
  })), [transactions]);

  return (
    <AppShell
      title="ملف جهة الاتصال"
      subtitle="البيانات الأساسية، الرصيد، والفواتير والحركات المالية بالتاريخ"
      actions={<Button variant="outline" onClick={() => router.back()} className="gap-2"><ArrowRight className="h-4 w-4"/> رجوع</Button>}
    >
      {loading ? (
        <div className="grid min-h-64 place-items-center rounded-2xl border border-border bg-surface text-sm font-bold text-muted-foreground"><RefreshCw className="mb-3 h-6 w-6 animate-spin"/> جارٍ تحميل الملف المالي...</div>
      ) : !contact ? (
        <div className="rounded-2xl border border-border bg-surface p-10 text-center"><UserRound className="mx-auto mb-3 h-8 w-8 text-muted-foreground"/><h2 className="font-black">جهة الاتصال غير متاحة</h2><p className="mt-2 text-sm text-muted-foreground">تحقق من المنشأة الحالية أو ارجع إلى دليل جهات الاتصال.</p><Button className="mt-4" onClick={() => router.push('/contacts/customers')}>العودة إلى جهات الاتصال</Button></div>
      ) : (
        <div className="space-y-6" dir="rtl">
          <section className="relative overflow-hidden rounded-3xl border border-[#C49A52]/20 bg-gradient-to-l from-[#2A1719] via-[#1A1213] to-[#100B0C] p-6 shadow-sm sm:p-8">
            <div className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-[#C49A52]/10 blur-3xl" />
            <div className="relative flex flex-col justify-between gap-6 md:flex-row md:items-start">
              <div className="flex min-w-0 items-start gap-4">
                <div className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl border border-[#C49A52]/35 bg-[#C49A52]/10 text-[#D6B16E] shadow-inner">
                  <Building2 className="h-7 w-7" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-2xl font-black text-[#F7F0E7]">{contact.name}</h2>
                    <Badge variant="outline" className="border-[#C49A52]/40 text-[#E8C98C]">{TYPE_LABEL[contact.type] || 'جهة اتصال'}</Badge>
                    <Badge variant={contact.is_active ? 'default' : 'secondary'}>{contact.is_active ? 'نشط' : 'غير نشط'}</Badge>
                  </div>
                  <p className="mt-2 text-xs text-[#B9A89A]">كود الجهة: {contact.code || 'غير محدد'} · تاريخ الإضافة: {new Date(contact.created_at).toLocaleDateString('ar-EG')}</p>
                  <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[#C8B7A7]">
                    {contact.phone || contact.mobile ? <span className="flex items-center gap-1.5"><Phone className="h-3.5 w-3.5 text-[#D6B16E]" />{contact.phone || contact.mobile}</span> : null}
                    {contact.email ? <span className="flex items-center gap-1.5"><Mail className="h-3.5 w-3.5 text-[#D6B16E]" />{contact.email}</span> : null}
                    {contact.address ? <span className="flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5 text-[#D6B16E]" />{contact.address}</span> : null}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button variant="outline" onClick={() => router.push(`/accounts/vouchers?contact=${contact.id}&type=receipt`)} className="border-emerald-400/30 text-emerald-300 hover:bg-emerald-500/10">سند قبض</Button>
                <Button variant="outline" onClick={() => router.push(`/accounts/vouchers?contact=${contact.id}&type=payment`)} className="border-rose-400/30 text-rose-300 hover:bg-rose-500/10">سند صرف</Button>
                <Button onClick={() => router.push(`/contacts/new?edit=${contact.id}`)} className="bg-[#9A2634] text-white hover:bg-[#B23845]">تعديل بيانات الجهة</Button>
              </div>
            </div>
          </section>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { label: 'الرصيد الحالي', value: money(Math.abs(contact.current_balance)), note: contact.current_balance > 0 ? 'مدين — مستحق للمنشأة' : contact.current_balance < 0 ? 'دائن — مستحق للجهة' : 'الحساب متزن', icon: Wallet, tone: contact.current_balance > 0 ? 'text-rose-600' : 'text-emerald-600' },
              { label: 'إجمالي المبيعات', value: money(totalSales), note: `${sales.length} فاتورة غير ملغاة`, icon: ArrowUpRight, tone: 'text-emerald-600' },
              { label: 'إجمالي المشتريات', value: money(totalPurchases), note: `${purchases.length} فاتورة غير ملغاة`, icon: ArrowDownLeft, tone: 'text-rose-600' },
              { label: 'حركات الحساب', value: formatNumber(transactions.length), note: 'حركة دفترية مسجلة', icon: CalendarDays, tone: 'text-[#D6B16E]' },
            ].map((item) => (
              <Card key={item.label} className="border-border bg-surface shadow-sm">
                <CardContent className="p-5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-bold text-muted-foreground">{item.label}</span>
                    <span className={`grid h-9 w-9 place-items-center rounded-xl bg-muted/50 ${item.tone}`}><item.icon className="h-4 w-4" /></span>
                  </div>
                  <p className={`mt-4 text-2xl font-black tabular-nums ${item.tone}`}>{item.value}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">{item.note}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <div className="grid gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <Card className="overflow-hidden border-border bg-surface shadow-sm">
              <div className="flex items-start justify-between gap-3 border-b border-border p-5">
                <div><h3 className="text-base font-black">السجل الزمني للحساب</h3><p className="mt-1 text-xs text-muted-foreground">كل حركة مسجلة بترتيبها الزمني ورصيدها بعدها</p></div>
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#C49A52]/10 text-[#D6B16E]"><CalendarDays className="h-5 w-5" /></span>
              </div>
              <CardContent className="p-0">
                <div className="divide-y divide-border">
                  {timeline.length === 0 ? (
                    <p className="p-8 text-center text-sm text-muted-foreground">لا توجد حركات مالية مسجلة لهذه الجهة.</p>
                  ) : [...timeline].reverse().map((row) => (
                    <div key={row.id} className="grid gap-3 p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-black">{row.title}</span>
                          <span className="text-[11px] text-muted-foreground">{new Date(row.date).toLocaleString('ar-EG')}</span>
                        </div>
                        <p className="mt-1 truncate text-xs text-muted-foreground">{row.detail}</p>
                        <p className="mt-1 text-[10px] font-mono text-muted-foreground">مرجع: {row.referenceId}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                        {row.debit > 0 ? <span className="rounded-lg bg-rose-500/10 px-2 py-1 font-bold text-rose-600">مدين {money(row.debit)}</span> : null}
                        {row.credit > 0 ? <span className="rounded-lg bg-emerald-500/10 px-2 py-1 font-bold text-emerald-600">دائن {money(row.credit)}</span> : null}
                        <span className="rounded-lg bg-muted/50 px-2 py-1 font-black">الرصيد {money(Math.abs(row.balance))}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Card className="overflow-hidden border-border bg-surface shadow-sm">
              <div className="flex items-start justify-between gap-3 border-b border-border p-5">
                <div><h3 className="text-base font-black">المستندات المرتبطة</h3><p className="mt-1 text-xs text-muted-foreground">الفواتير والسندات والقروض المرتبطة بالجهة</p></div>
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#C49A52]/10 text-[#D6B16E]"><FileText className="h-5 w-5" /></span>
              </div>
              <div className="flex flex-wrap gap-2 border-b border-border px-4 py-3">
                {([
                  ['sales', 'المبيعات', sales.length],
                  ['purchases', 'المشتريات', purchases.length],
                  ['vouchers', 'السندات', vouchers.length],
                  ['loans', 'القروض', loans.length],
                ] as const).map(([key, label, count]) => (
                  <button key={key} type="button" onClick={() => setDocTab(key)} className={`rounded-xl px-3 py-2 text-xs font-bold transition ${docTab === key ? 'bg-[#9A2634] text-white' : 'bg-muted/50 text-muted-foreground hover:bg-muted'}`}>
                    {label} <span className="mr-1 opacity-70">{count}</span>
                  </button>
                ))}
              </div>
              <CardContent className="space-y-3 p-4">
                {docTab === 'sales' && sales.map((row) => (
                  <button key={row.id} onClick={() => router.push('/sales/invoices')} className="flex w-full items-center justify-between gap-3 rounded-xl border border-border p-3 text-right transition hover:border-[#C49A52]/40 hover:bg-muted/40">
                    <span className="min-w-0"><span className="block truncate text-xs font-black">مبيعات {row.invoice_number}</span><span className="mt-1 block text-[11px] text-muted-foreground">{new Date(row.invoice_date).toLocaleDateString('ar-EG')}</span></span>
                    <span className="shrink-0 text-xs font-black tabular-nums text-emerald-600">{money(row.total)}</span>
                  </button>
                ))}
                {docTab === 'purchases' && purchases.map((row) => (
                  <button key={row.id} onClick={() => router.push('/purchases/invoices')} className="flex w-full items-center justify-between gap-3 rounded-xl border border-border p-3 text-right transition hover:border-[#C49A52]/40 hover:bg-muted/40">
                    <span className="min-w-0"><span className="block truncate text-xs font-black">مشتريات {row.system_invoice_number}</span><span className="mt-1 block text-[11px] text-muted-foreground">{new Date(row.invoice_date).toLocaleDateString('ar-EG')}</span></span>
                    <span className="shrink-0 text-xs font-black tabular-nums text-rose-600">{money(row.total)}</span>
                  </button>
                ))}
                {docTab === 'vouchers' && vouchers.map((row) => (
                  <div key={row.id} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3">
                    <span className="flex min-w-0 items-center gap-2 text-xs font-bold">
                      <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${row.type === 'receipt' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-rose-500/10 text-rose-600'}`}>{row.type === 'receipt' ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}</span>
                      <span className="truncate">{row.type === 'receipt' ? 'سند قبض' : 'سند صرف'} · {row.voucher_no}</span>
                    </span>
                    <strong className="shrink-0 text-xs tabular-nums">{money(row.amount)}</strong>
                  </div>
                ))}
                {docTab === 'loans' && loans.map((row) => (
                  <div key={row.id} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3">
                    <span className="flex min-w-0 items-center gap-2 text-xs font-bold">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-amber-500/10 text-amber-600"><Wallet className="h-4 w-4" /></span>
                      <span className="truncate">قرض {row.loan_number || ''} · {new Date(row.loan_date).toLocaleDateString('ar-EG')}</span>
                    </span>
                    <strong className="shrink-0 text-xs tabular-nums">{money(row.amount)}</strong>
                  </div>
                ))}
                {docTab === 'sales' && sales.length === 0 || docTab === 'purchases' && purchases.length === 0 || docTab === 'vouchers' && vouchers.length === 0 || docTab === 'loans' && loans.length === 0 ? (
                  <div className="py-8 text-center text-xs text-muted-foreground"><FileText className="mx-auto mb-2 h-6 w-6" />لا توجد مستندات في هذا القسم.</div>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </AppShell>
  );
}
