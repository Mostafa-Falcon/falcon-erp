import { v4 as uuidv4 } from 'uuid';
import { db } from '@/core/db/app_database';
import { SyncQueueManager } from '@/core/sync/sync_queue_manager';
import { DocumentNumberService } from '@/core/sync/document_number_service';
import { AccountingRepository, NATIVE_ACCOUNT_CODES } from '@/modules/accounting/accounting_repository';
import { ContactsRepository } from '@/modules/contacts/contacts_repository';
import { TreasuryRepository } from '@/modules/treasury/treasury_repository';
import { roundMoney } from '@/lib/decimal';
import type { Contact, OwnerLoan, Treasury } from '@/types';

export interface CreateOwnerLoanParams {
	orgId: string;
	branchId?: string | null;
	lenderId: string;
	amount: number;
	loanDate?: string;
	/** الخزينة المستلمة للمبلغ، أو الخزينة التي سُحب منها سحب صاحب المنشأة. */
	treasuryId?: string | null;
	/** مورد دُفع له المبلغ مباشرةً — في هذه الحالة لا يُودع المبلغ بالخزينة. */
	payeeContactId?: string | null;
	/** جهة «صاحب المنشأة» التي يُرحّل عليها السحب. تُستنتج تلقائيًا إن لم تُمرَّر. */
	ownerContactId?: string | null;
	ownerWithdrawalAmount?: number;
	notes?: string;
	loanNumber?: string;
	createdBy?: string | null;
}

/**
 * 🦅 Falcon ERP — Loans from third parties / owner (استلافات من الغير)
 *
 * One document produces, in a single Dexie transaction:
 *  1. owner_loans row + sync queue entry
 *  2. lender credit (company owes the lender) + owner debit (owner owes the company)
 *  3. treasury delta (only actual cash in/out)
 *  4. a balanced double-entry journal (suppliers / cash / owner receivable vs lender liability)
 */
export class OwnerLoanRepository {
	public static async getByOrg(orgId: string): Promise<OwnerLoan[]> {
		const rows = await db.owner_loans.where('org_id').equals(orgId).toArray();
		return rows.sort((a, b) => String(b.loan_date).localeCompare(String(a.loan_date)));
	}

	public static async getById(id: string): Promise<OwnerLoan | undefined> {
		return db.owner_loans.get(id);
	}

	/** Finds the contact flagged as the business owner for the organization. */
	public static async findOwnerContact(orgId: string): Promise<Contact | undefined> {
		return db.contacts
			.where('org_id')
			.equals(orgId)
			.and((c) => c.is_active && c.type === 'owner')
			.first();
	}

	public static async createOwnerLoan(params: CreateOwnerLoanParams): Promise<OwnerLoan> {
		const amount = roundMoney(params.amount);
		const withdrawal = roundMoney(params.ownerWithdrawalAmount ?? 0);

		if (!(amount > 0)) {
			throw new Error('مبلغ الاستلاف يجب أن يكون أكبر من صفر.');
		}
		if (withdrawal < 0) {
			throw new Error('مبلغ سحب صاحب المنشأة لا يمكن أن يكون سالبًا.');
		}
		if (!params.treasuryId && !params.payeeContactId) {
			throw new Error('يجب تحديد الخزينة المستلمة أو الجهة التي دُفع لها المبلغ مباشرةً.');
		}
		if (withdrawal > 0 && !params.treasuryId) {
			throw new Error('سحب صاحب المنشأة يتطلب تحديد الخزينة التي سُحب منها المبلغ.');
		}

		const lender = await db.contacts.get(params.lenderId);
		if (!lender || lender.org_id !== params.orgId || lender.type !== 'lender' || !lender.is_active) {
			throw new Error('جهة الإقراض يجب أن تكون جهة نشطة من نوع «قارض» داخل المنشأة الحالية.');
		}
		if (params.payeeContactId) {
			const payee = await db.contacts.get(params.payeeContactId);
			if (!payee || payee.org_id !== params.orgId || !payee.is_active || !['supplier', 'both'].includes(payee.type)) {
				throw new Error('الجهة المدفوع لها مباشرةً يجب أن تكون موردًا نشطًا داخل المنشأة الحالية.');
			}
		}
		let treasury: Treasury | undefined;
		if (params.treasuryId) {
			treasury = await db.treasuries.get(params.treasuryId);
			if (!treasury || treasury.org_id !== params.orgId) {
				throw new Error('الخزينة المحددة غير موجودة.');
			}
		}

		const ownerContactId =
			params.ownerContactId ?? (withdrawal > 0 ? (await this.findOwnerContact(params.orgId))?.id ?? null : null);
		if (withdrawal > 0 && !ownerContactId) {
			throw new Error('لا توجد جهة بنوع «صاحب المنشأة» لتسجيل السحب. أنشئ جهة من نوع صاحب المنشأة أولًا.');
		}
		if (ownerContactId) {
			const ownerContact = await db.contacts.get(ownerContactId);
			if (!ownerContact || ownerContact.org_id !== params.orgId || ownerContact.type !== 'owner' || !ownerContact.is_active) {
				throw new Error('جهة صاحب المنشأة المحددة غير صالحة أو لا تتبع المنشأة الحالية.');
			}
		}

		// Existing organizations receive the two new native accounts without
		// touching any already-posted balance.
		await AccountingRepository.ensureDefaultChartOfAccounts(params.orgId);
		const [suppliersId, cashId, ownerReceivableId, lenderPayableId] = await Promise.all([
			AccountingRepository.findAccountId(params.orgId, NATIVE_ACCOUNT_CODES.SUPPLIERS),
			AccountingRepository.findAccountId(params.orgId, NATIVE_ACCOUNT_CODES.CASH),
			AccountingRepository.findAccountId(params.orgId, NATIVE_ACCOUNT_CODES.OWNER_RECEIVABLE),
			AccountingRepository.findAccountId(params.orgId, NATIVE_ACCOUNT_CODES.OWNER_LOANS_PAYABLE)
		]);
		if (!suppliersId || !cashId || !ownerReceivableId || !lenderPayableId) {
			throw new Error('شجرة الحسابات غير مكتملة؛ تعذّر ترحيل قيد الاستلاف.');
		}

		const loanNumber =
			params.loanNumber?.trim() ||
			(await DocumentNumberService.nextOwnerLoanNumber(params.orgId, params.branchId || params.orgId));
		const now = new Date().toISOString();
		const id = uuidv4();
		const loanDate = params.loanDate || now;
		const record: OwnerLoan = {
			id,
			org_id: params.orgId,
			branch_id: params.branchId ?? null,
			lender_id: params.lenderId,
			loan_number: loanNumber,
			amount,
			loan_date: loanDate,
			treasury_id: params.treasuryId ?? null,
			payee_contact_id: params.payeeContactId ?? null,
			owner_contact_id: ownerContactId ?? null,
			owner_withdrawal_amount: withdrawal,
			notes: params.notes?.trim() || undefined,
			created_by: params.createdBy ?? null,
			created_at: now,
			updated_at: now,
			is_reversed: false,
			sync_status: 'pending'
		};

		// Cash is credited to the treasury ONLY when it actually arrives there.
		// A direct supplier payment never adds the loan amount to the treasury;
		// the owner withdrawal always takes cash OUT of the selected treasury.
		const cashIn = !params.payeeContactId && params.treasuryId ? amount : 0;
		const cashOut = params.treasuryId ? withdrawal : 0;
		const treasuryDelta = roundMoney(cashIn - cashOut);

		await db.transaction(
			'rw',
			[
				db.owner_loans,
				db.contacts,
				db.contact_transactions,
				db.treasuries,
				db.journal_entries,
				db.journal_entry_lines,
				db.accounts,
				db.app_settings,
				db.sync_queue
			],
			async () => {
				await db.owner_loans.put(record);
				await SyncQueueManager.enqueue('owner_loans', id, 'insert', record);

				// الشركة مدينة للمُقرض بالمبلغ كاملًا.
				await ContactsRepository.adjustBalance({
					orgId: params.orgId,
					contactId: params.lenderId,
					referenceType: 'owner_loan',
					referenceId: id,
					debit: 0,
					credit: amount,
					notes: `استلاف رقم ${loanNumber}`
				});

				// صاحب المنشأة مدين للشركة بالمبلغ المسحوب من الخزينة.
				if (withdrawal > 0 && ownerContactId) {
					await ContactsRepository.adjustBalance({
						orgId: params.orgId,
						contactId: ownerContactId,
						referenceType: 'owner_draw',
						referenceId: id,
						debit: withdrawal,
						credit: 0,
						notes: `سحب صاحب المنشأة من استلاف رقم ${loanNumber}`
					});
				}

				if (params.treasuryId && treasuryDelta !== 0 && treasury) {
					await TreasuryRepository.adjustBalance(params.treasuryId, treasuryDelta);
				}

				const lines: Array<{
					account_id: string;
					debit?: number;
					credit?: number;
					description?: string;
				}> = [];

				if (params.payeeContactId) {
					const payee = await db.contacts.get(params.payeeContactId);
					lines.push({
						account_id: suppliersId,
						debit: amount,
						description: `سداد مباشر للمورد ${payee?.name ?? ''} من استلاف ${loanNumber}`
					});
				}
				if (cashIn > 0) {
					lines.push({
						account_id: cashId,
						debit: cashIn,
						description: `إيداع قيمة الاستلاف ${loanNumber} بالخزينة ${treasury?.name ?? ''}`
					});
				}
				if (withdrawal > 0) {
					lines.push({
						account_id: ownerReceivableId,
						debit: withdrawal,
						description: `مديونية صاحب المنشأة — سحب من استلاف ${loanNumber}`
					});
				}
				if (cashOut > 0) {
					lines.push({
						account_id: cashId,
						credit: cashOut,
						description: `سحب صاحب المنشأة من الخزينة ${treasury?.name ?? ''}`
					});
				}
				lines.push({
					account_id: lenderPayableId,
					credit: amount,
					description: `قرض مستحق للغير — ${lender.name} (${loanNumber})`
				});

				await AccountingRepository.journalizeInline({
					org_id: params.orgId,
					branch_id: params.branchId ?? null,
					entry_date: loanDate,
					type: 'general',
					description: `قيد استلاف من ${lender.name} رقم ${loanNumber}`,
					reference_type: 'owner_loan',
					reference_id: id,
					lines,
					created_by: params.createdBy ?? null
				});
			}
		);

		return record;
	}
}
