'use client';

import React, { useEffect, useMemo, useState, Suspense } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { KpiCard } from '@/components/ui/kpi-card';
import { useSessionStore } from '@/core/state/useSessionStore';
import { ContactsRepository } from '@/modules/contacts/contacts_repository';
import { OwnerLoanRepository } from '@/modules/finance/owner_loan_repository';
import { TreasuryRepository } from '@/modules/treasury/treasury_repository';
import { formatNumber } from '@/lib/format';
import { toast } from 'sonner';
import {
	Plus,
	RefreshCw,
	Search,
	X,
	HandCoins,
	UserPlus,
	Landmark,
	Building2,
	Wallet,
} from 'lucide-react';
import type { Contact, OwnerLoan, Treasury } from '@/types';

function todayInputValue(): string {
	return new Date().toISOString().slice(0, 10);
}

function OwnerLoansContent() {
	const { currentUser } = useSessionStore();
	const orgId = currentUser?.org_id || '';

	const [loans, setLoans] = useState<OwnerLoan[]>([]);
	const [contacts, setContacts] = useState<Contact[]>([]);
	const [treasuries, setTreasuries] = useState<Treasury[]>([]);
	const [isLoading, setIsLoading] = useState(true);
	const [isBusy, setIsBusy] = useState(false);
	const [searchQuery, setSearchQuery] = useState('');
	const [isFormOpen, setIsFormOpen] = useState(false);
	const [isContactOpen, setIsContactOpen] = useState(false);

	// Create form state
	const [lenderId, setLenderId] = useState('');
	const [amount, setAmount] = useState('');
	const [loanDate, setLoanDate] = useState(todayInputValue);
	const [treasuryId, setTreasuryId] = useState('');
	const [payeeContactId, setPayeeContactId] = useState('');
	const [ownerContactId, setOwnerContactId] = useState('');
	const [withdrawal, setWithdrawal] = useState('');
	const [notes, setNotes] = useState('');

	// Quick-contact form state
	const [newContactName, setNewContactName] = useState('');
	const [newContactType, setNewContactType] = useState<'lender' | 'owner'>('lender');
	const [newContactPhone, setNewContactPhone] = useState('');

	const lenders = useMemo(
		() => contacts.filter((c) => c.is_active && c.type === 'lender'),
		[contacts]
	);
	const owners = useMemo(
		() => contacts.filter((c) => c.is_active && c.type === 'owner'),
		[contacts]
	);
	const suppliers = useMemo(
		() => contacts.filter((c) => c.is_active && (c.type === 'supplier' || c.type === 'both')),
		[contacts]
	);

	const contactName = (id?: string | null) =>
		id ? contacts.find((c) => c.id === id)?.name || '—' : '—';
	const treasuryName = (id?: string | null) =>
		id ? treasuries.find((t) => t.id === id)?.name || '—' : '—';

	const loadData = async () => {
		if (!orgId) return;
		try {
			setIsLoading(true);
			const { db } = await import('@/core/db/app_database');
			const [rows, cts, trs] = await Promise.all([
				OwnerLoanRepository.getByOrg(orgId),
				db.contacts.where('org_id').equals(orgId).toArray(),
				TreasuryRepository.getTreasuries(orgId),
			]);
			setLoans(rows);
			setContacts(cts);
			setTreasuries(trs);
			if (!treasuryId && trs.length > 0) {
				setTreasuryId(trs.find((t) => t.is_default)?.id || trs[0].id);
			}
		} catch (err) {
			console.error('Load owner loans error:', err);
			toast.error('حدث خطأ أثناء تحميل الاستلافات');
		} finally {
			setIsLoading(false);
		}
	};

	useEffect(() => {
		loadData();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [orgId]);

	const stats = useMemo(() => {
		const active = loans.filter((l) => !l.is_reversed);
		return {
			count: active.length,
			total: active.reduce((s, l) => s + l.amount, 0),
			withdrawals: active.reduce((s, l) => s + l.owner_withdrawal_amount, 0),
		};
	}, [loans]);

	const filteredLoans = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q) return loans;
		return loans.filter((l) =>
			[l.loan_number || '', contactName(l.lender_id), contactName(l.payee_contact_id), l.notes || '']
				.join(' ')
				.toLowerCase()
				.includes(q)
		);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [loans, searchQuery, contacts]);

	const resetForm = () => {
		setLenderId('');
		setAmount('');
		setLoanDate(todayInputValue());
		setPayeeContactId('');
		setOwnerContactId('');
		setWithdrawal('');
		setNotes('');
	};

	const handleCreate = async () => {
		if (!currentUser) return;
		const value = Number(amount);
		const drawn = Number(withdrawal || 0);
		if (!lenderId) {
			toast.error('يرجى اختيار جهة الإقراض (المُقرض).');
			return;
		}
		if (!(value > 0)) {
			toast.error('يرجى إدخال مبلغ استلاف صحيح.');
			return;
		}
		if (!loanDate) {
			toast.error('يرجى تحديد تاريخ الاستلاف.');
			return;
		}
		if (!treasuryId && !payeeContactId) {
			toast.error('يرجى تحديد الخزينة المستلمة أو الجهة المدفوع لها مباشرةً.');
			return;
		}
		if (drawn > 0 && !treasuryId) {
			toast.error('سحب صاحب المنشأة يتطلب تحديد الخزينة التي سُحب منها.');
			return;
		}
		if (drawn > 0 && !ownerContactId && owners.length === 0) {
			toast.error('أنشئ جهة من نوع «صاحب المنشأة» أولًا لتسجيل السحب.');
			return;
		}

		setIsBusy(true);
		try {
			await OwnerLoanRepository.createOwnerLoan({
				orgId,
				branchId: currentUser.branch_id ?? null,
				lenderId,
				amount: value,
				loanDate: new Date(loanDate).toISOString(),
				treasuryId: treasuryId || null,
				payeeContactId: payeeContactId || null,
				ownerContactId: ownerContactId || null,
				ownerWithdrawalAmount: drawn,
				notes,
				createdBy: currentUser.id,
			});
			toast.success('تم تسجيل الاستلاف وترحيل القيود المحاسبية بنجاح');
			setIsFormOpen(false);
			resetForm();
			await loadData();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'حدث خطأ أثناء حفظ الاستلاف');
		} finally {
			setIsBusy(false);
		}
	};

	const handleCreateContact = async () => {
		if (!currentUser || !newContactName.trim()) {
			toast.error('يرجى إدخال اسم الجهة.');
			return;
		}
		setIsBusy(true);
		try {
			const created = await ContactsRepository.createContact({
				org_id: orgId,
				name: newContactName.trim(),
				type: newContactType,
				credit_limit: 0,
				phone: newContactPhone.trim() || undefined,
				is_active: true,
				notes: newContactType === 'lender' ? 'مُقرض / استلافات' : 'صاحب المنشأة',
			});
			toast.success(`تمت إضافة ${created.name} بنجاح`);
			if (newContactType === 'lender') setLenderId(created.id);
			else setOwnerContactId(created.id);
			setNewContactName('');
			setNewContactPhone('');
			setIsContactOpen(false);
			await loadData();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'تعذر إنشاء الجهة');
		} finally {
			setIsBusy(false);
		}
	};

	return (
		<AppShell
			title="استلافات من الغير"
			subtitle="تسجيل قروض المُقرضين وسحوبات صاحب المنشأة مع الترحيل المحاسبي و حركة الخزينة"
			actions={
				<Button
					onClick={() => setIsFormOpen(true)}
					className="h-10 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl flex items-center gap-2 shadow-xs transition-all cursor-pointer"
				>
					<Plus className="w-4 h-4" />
					<span>استلاف جديد</span>
				</Button>
			}
		>
			<div className="space-y-5 text-right" dir="rtl">
				<div className="grid grid-cols-1 md:grid-cols-3 gap-4">
					<KpiCard
						label="إجمالي الاستلافات"
						value={formatNumber(stats.total)}
						unit="ج.م"
						variant="emerald"
						icon={<HandCoins className="w-5 h-5" />}
					/>
					<KpiCard
						label="سحوبات صاحب المنشأة"
						value={formatNumber(stats.withdrawals)}
						unit="ج.م"
						variant="rose"
						icon={<Wallet className="w-5 h-5" />}
					/>
					<KpiCard
						label="عدد العمليات"
						value={formatNumber(stats.count)}
						variant="blue"
						icon={<Landmark className="w-5 h-5" />}
					/>
				</div>

				<div className="flex flex-wrap items-center justify-between gap-3 bg-surface border border-slate-200/80 dark:border-slate-800/80 p-3.5 rounded-2xl shadow-2xs">
					<div className="relative flex-1 max-w-sm">
						<Input
							value={searchQuery}
							onChange={(e) => setSearchQuery(e.target.value)}
							placeholder="بحث برقم الاستلاف أو اسم المُقرض..."
							className="h-10 pr-9 bg-slate-50/70 dark:bg-slate-900/70 text-xs font-semibold rounded-xl"
						/>
						<Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
					</div>
					<div className="flex items-center gap-2">
						<Button
							variant="outline"
							size="icon"
							onClick={loadData}
							className="h-10 w-10 rounded-xl cursor-pointer"
							title="تحديث البيانات"
						>
							<RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
						</Button>
						<Button
							variant="outline"
							onClick={() => setIsContactOpen(true)}
							className="h-10 px-3 rounded-xl text-xs font-bold cursor-pointer flex items-center gap-2"
						>
							<UserPlus className="w-4 h-4" />
							جهة جديدة (مُقرض / صاحب منشأة)
						</Button>
					</div>
				</div>

				<Card className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-surface overflow-hidden shadow-2xs">
					<CardContent className="p-0">
						{isLoading ? (
							<div className="py-16 text-center text-xs font-bold text-slate-400">
								جارٍ تحميل الاستلافات...
							</div>
						) : filteredLoans.length === 0 ? (
							<EmptyState
								icon={<HandCoins className="w-7 h-7 text-slate-400" />}
								title="لا توجد استلافات مسجلة"
								description="سجل أول استلاف من مُقرض أو صاحب المنشأة لبدء تتبع الالتزامات وسحوبات المالك."
								action={{
									label: 'استلاف جديد',
									onClick: () => setIsFormOpen(true),
									icon: <Plus className="w-4 h-4" />,
								}}
								className="border-none bg-transparent py-16"
							/>
						) : (
							<div className="overflow-x-auto">
								<Table className="w-full text-right">
									<TableHeader>
										<TableRow>
											<TableHead className="py-3.5 pr-5">رقم الاستلاف</TableHead>
											<TableHead className="py-3.5">التاريخ</TableHead>
											<TableHead className="py-3.5">المُقرض</TableHead>
											<TableHead className="py-3.5">الدفع / الخزينة</TableHead>
											<TableHead className="py-3.5 text-left">المبلغ</TableHead>
											<TableHead className="py-3.5 text-left">سحب المالك</TableHead>
											<TableHead className="py-3.5 text-center">الحالة</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{filteredLoans.map((loan) => (
											<TableRow key={loan.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
												<TableCell className="py-3.5 pr-5 font-black font-mono text-xs text-slate-900 dark:text-white">
													#{loan.loan_number || '—'}
												</TableCell>
												<TableCell className="py-3.5 text-xs font-semibold text-slate-500">
													{new Date(loan.loan_date).toLocaleDateString('ar-EG')}
												</TableCell>
												<TableCell className="py-3.5 text-xs font-bold text-slate-800 dark:text-slate-200">
													{contactName(loan.lender_id)}
												</TableCell>
												<TableCell className="py-3.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
													{loan.payee_contact_id ? (
														<span className="flex items-center gap-1">
															<Building2 className="w-3.5 h-3.5 text-indigo-500" />
															{contactName(loan.payee_contact_id)} (دفع مباشر)
														</span>
													) : (
														<span className="flex items-center gap-1">
															<Landmark className="w-3.5 h-3.5 text-emerald-500" />
															{treasuryName(loan.treasury_id)}
														</span>
													)}
												</TableCell>
												<TableCell className="py-3.5 text-left font-black text-xs text-emerald-600 tabular-nums">
													{formatNumber(loan.amount)} <span className="text-3xs font-semibold text-slate-400">ج.م</span>
												</TableCell>
												<TableCell className="py-3.5 text-left font-black text-xs text-rose-600 tabular-nums">
													{formatNumber(loan.owner_withdrawal_amount)}
												</TableCell>
												<TableCell className="py-3.5 text-center">
													<Badge
														variant="outline"
														className="text-3xs font-extrabold rounded-lg px-2.5 py-0.5 bg-emerald-50 text-emerald-700 border-emerald-200/80"
													>
														{loan.is_reversed ? 'معكوس' : 'سارٍ'}
													</Badge>
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							</div>
						)}
					</CardContent>
				</Card>

				{/* Modal: create owner loan */}
				<Dialog open={isFormOpen} onOpenChange={setIsFormOpen}>
					<DialogContent className="sm:max-w-[560px] p-6 rounded-2xl bg-surface border border-slate-200/80 dark:border-slate-800 shadow-xl" dir="rtl">
						<div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
							<div className="flex items-center gap-3">
								<div className="w-9 h-9 rounded-xl flex items-center justify-center bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600">
									<HandCoins className="w-4 h-4" />
								</div>
								<div>
									<h3 className="text-sm font-black text-slate-900 dark:text-white">تسجيل استلاف جديد</h3>
									<p className="text-2xs text-muted-foreground">قرض من الغير مع ترحيل حركة الخزينة والقيود المحاسبية</p>
								</div>
							</div>
							<button
								onClick={() => setIsFormOpen(false)}
								className="p-1 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
							>
								<X className="w-4 h-4" />
							</button>
						</div>

						<div className="space-y-4 pt-2">
							<div className="space-y-1.5">
								<Label className="text-xs font-bold">جهة الإقراض (المُقرض)</Label>
								<div className="flex items-center gap-2">
									<Select value={lenderId || 'none'} onValueChange={(v) => setLenderId(v === 'none' ? '' : v)}>
										<SelectTrigger className="h-10 flex-1 rounded-xl text-xs font-bold">
											<SelectValue placeholder="اختر المُقرض" />
										</SelectTrigger>
										<SelectContent className="max-h-72">
											<SelectItem value="none">— بدون —</SelectItem>
											{lenders.map((c) => (
												<SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
											))}
										</SelectContent>
									</Select>
									<Button
										variant="outline"
										size="icon"
										title="إضافة مُقرض جديد"
										className="h-10 w-10 rounded-xl cursor-pointer"
										onClick={() => {
											setNewContactType('lender');
											setIsContactOpen(true);
										}}
									>
										<UserPlus className="w-4 h-4" />
									</Button>
								</div>
							</div>

							<div className="grid grid-cols-2 gap-3">
								<div className="space-y-1.5">
									<Label className="text-xs font-bold">المبلغ (ج.م)</Label>
									<Input
										type="number"
										value={amount}
										onChange={(e) => setAmount(e.target.value)}
										placeholder="0.00"
										className="h-10 rounded-xl font-bold"
									/>
								</div>
								<div className="space-y-1.5">
									<Label className="text-xs font-bold">التاريخ</Label>
									<Input
										type="date"
										value={loanDate}
										onChange={(e) => setLoanDate(e.target.value)}
										className="h-10 rounded-xl font-bold"
									/>
								</div>
							</div>

							<div className="grid grid-cols-2 gap-3">
								<div className="space-y-1.5">
									<Label className="text-xs font-bold">الخزينة</Label>
									<Select value={treasuryId || 'none'} onValueChange={(v) => setTreasuryId(v === 'none' ? '' : v)}>
										<SelectTrigger className="h-10 rounded-xl text-xs font-bold">
											<SelectValue placeholder="بدون خزينة" />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="none">بدون خزينة</SelectItem>
											{treasuries.map((t) => (
												<SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
								<div className="space-y-1.5">
									<Label className="text-xs font-bold">دفع مباشر لمورد (اختياري)</Label>
									<Select value={payeeContactId || 'none'} onValueChange={(v) => setPayeeContactId(v === 'none' ? '' : v)}>
										<SelectTrigger className="h-10 rounded-xl text-xs font-bold">
											<SelectValue placeholder="لا يوجد دفع مباشر" />
										</SelectTrigger>
										<SelectContent className="max-h-72">
											<SelectItem value="none">لا يوجد دفع مباشر</SelectItem>
											{suppliers.map((c) => (
												<SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
							</div>

							<div className="grid grid-cols-2 gap-3">
								<div className="space-y-1.5">
									<Label className="text-xs font-bold">سحب صاحب المنشأة (ج.م)</Label>
									<Input
										type="number"
										value={withdrawal}
										onChange={(e) => setWithdrawal(e.target.value)}
										placeholder="0.00"
										className="h-10 rounded-xl font-bold"
									/>
								</div>
								<div className="space-y-1.5">
									<Label className="text-xs font-bold">جهة صاحب المنشأة</Label>
									<div className="flex items-center gap-2">
										<Select value={ownerContactId || 'none'} onValueChange={(v) => setOwnerContactId(v === 'none' ? '' : v)}>
											<SelectTrigger className="h-10 flex-1 rounded-xl text-xs font-bold">
												<SelectValue placeholder="اختياري" />
											</SelectTrigger>
											<SelectContent className="max-h-72">
												<SelectItem value="none">اختياري</SelectItem>
												{owners.map((c) => (
													<SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
												))}
											</SelectContent>
										</Select>
										<Button
											variant="outline"
											size="icon"
											title="إضافة صاحب منشأة جديد"
											className="h-10 w-10 rounded-xl cursor-pointer"
											onClick={() => {
												setNewContactType('owner');
												setIsContactOpen(true);
											}}
										>
											<UserPlus className="w-4 h-4" />
										</Button>
									</div>
								</div>
							</div>

							<div className="space-y-1.5">
								<Label className="text-xs font-bold">ملاحظات</Label>
								<textarea
									value={notes}
									onChange={(e) => setNotes(e.target.value)}
									placeholder="بيان الاستلاف أو السحب..."
									className="w-full min-h-[70px] p-3 rounded-xl bg-surface border border-slate-200 dark:border-slate-800 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-primary"
								/>
							</div>

							<div className="flex items-center gap-2.5 pt-2">
								<Button
									onClick={handleCreate}
									disabled={isBusy}
									className="flex-1 h-10 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl cursor-pointer"
								>
									{isBusy ? 'جاري الحفظ...' : 'حفظ وترحيل الاستلاف'}
								</Button>
								<Button
									variant="outline"
									onClick={() => setIsFormOpen(false)}
									className="h-10 px-4 text-xs font-bold rounded-xl cursor-pointer"
								>
									إلغاء
								</Button>
							</div>
						</div>
					</DialogContent>
				</Dialog>

				{/* Modal: quick contact creation */}
				<Dialog open={isContactOpen} onOpenChange={setIsContactOpen}>
					<DialogContent className="sm:max-w-[420px] p-6 rounded-2xl bg-surface border border-slate-200/80 dark:border-slate-800 shadow-xl" dir="rtl">
						<div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
							<h3 className="text-sm font-black text-slate-900 dark:text-white">إضافة جهة جديدة</h3>
							<button
								onClick={() => setIsContactOpen(false)}
								className="p-1 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
							>
								<X className="w-4 h-4" />
							</button>
						</div>
						<div className="space-y-4 pt-2">
							<div className="space-y-1.5">
								<Label className="text-xs font-bold">النوع</Label>
								<Select
									value={newContactType}
									onValueChange={(v) => setNewContactType(v as 'lender' | 'owner')}
								>
									<SelectTrigger className="h-10 rounded-xl text-xs font-bold">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="lender">مُقرض (استلافات من الغير)</SelectItem>
										<SelectItem value="owner">صاحب المنشأة</SelectItem>
									</SelectContent>
								</Select>
							</div>
							<div className="space-y-1.5">
								<Label className="text-xs font-bold">الاسم</Label>
								<Input
									value={newContactName}
									onChange={(e) => setNewContactName(e.target.value)}
									placeholder="مثال: زياد حسني"
									className="h-10 rounded-xl font-bold"
								/>
							</div>
							<div className="space-y-1.5">
								<Label className="text-xs font-bold">الهاتف (اختياري)</Label>
								<Input
									value={newContactPhone}
									onChange={(e) => setNewContactPhone(e.target.value)}
									className="h-10 rounded-xl"
								/>
							</div>
							<div className="flex items-center gap-2.5 pt-2">
								<Button
									onClick={handleCreateContact}
									disabled={isBusy}
									className="flex-1 h-10 bg-primary text-white font-bold text-xs rounded-xl cursor-pointer"
								>
									حفظ الجهة
								</Button>
								<Button
									variant="outline"
									onClick={() => setIsContactOpen(false)}
									className="h-10 px-4 text-xs font-bold rounded-xl cursor-pointer"
								>
									إلغاء
								</Button>
							</div>
						</div>
					</DialogContent>
				</Dialog>
			</div>
		</AppShell>
	);
}

export default function OwnerLoansPage() {
	return (
		<Suspense fallback={<div />}>
			<OwnerLoansContent />
		</Suspense>
	);
}
