import { v4 as uuidv4 } from'uuid';
import { db } from'@/core/db/app_database';
import { SyncQueueManager } from'@/core/sync/sync_queue_manager';
import { TreasuryRepository } from'@/modules/treasury/treasury_repository';
import { AccountingRepository, NATIVE_ACCOUNT_CODES } from '@/modules/accounting/accounting_repository';
import { DocumentNumberService } from '@/core/sync/document_number_service';
import { roundMoney } from '@/lib/decimal';
import type { EmployeeAdvance, Expense, ExpenseCategory, EmployeeAdvanceStatus, EmployeeAdvanceType } from'@/types';

/** Adjustment types that actually move cash out of a treasury when paid. */
const CASH_OUT_TYPES: EmployeeAdvanceType[] = ['advance_salary','loan','bonus','allowance'];

/**
 * Falcon ERP — employee advances and payroll adjustments.
 * Loans/advances move cash and post to employee receivables; bonuses/allowances post to payroll expense; deductions are applied in payroll.
 */
export class EmployeeAdvanceRepository {
 public static async getByOrg(orgId: string): Promise<EmployeeAdvance[]> {
 return await db.employee_advances.where('org_id').equals(orgId).toArray();
 }

 public static async getByEmployee(employeeId: string): Promise<EmployeeAdvance[]> {
 return await db.employee_advances.where('employee_id').equals(employeeId).toArray();
 }

 /**
 * Sum of approved-but-not-yet-deducted advances for an employee.
 * Used by the payroll generator to fill`loan_deduction`.
 */
 public static async getPendingDeductionTotal(employeeId: string): Promise<number> {
  const records = await db.employee_advances
   .where('employee_id')
   .equals(employeeId)
   .toArray();
  const eligible = records.filter((advance) =>
   advance.status === 'paid' && (advance.adjustment_type === 'advance_salary' || advance.adjustment_type === 'loan')
  );
  return roundMoney(eligible.reduce((sum, advance) => sum + Math.max(0, advance.remaining_amount ?? advance.amount), 0));
 }

 public static async getPendingPayrollDeductionTotal(employeeId: string): Promise<number> {
  const records = await db.employee_advances.where('employee_id').equals(employeeId).toArray();
  return roundMoney(records
   .filter((advance) => advance.status === 'approved' && advance.adjustment_type === 'deduction')
   .reduce((sum, advance) => sum + Math.max(0, advance.remaining_amount ?? advance.amount), 0));
 }

 public static async addAdvance(params: {
 orgId: string;
 branchId?: string | null;
 employeeId: string;
 adjustmentType: EmployeeAdvanceType;
 amount: number;
 reason?: string;
 createdBy?: string | null;
 }): Promise<EmployeeAdvance> {
 if (!(params.amount > 0)) {
 throw new Error('قيمة السلفة أو المكافأة يجب أن تكون أكبر من صفر.');
 }

 const now = new Date().toISOString();
 const id = uuidv4();
 const record: EmployeeAdvance = {
 id,
 org_id: params.orgId,
 branch_id: params.branchId ?? null,
 employee_id: params.employeeId,
 adjustment_type: params.adjustmentType,
 amount: roundMoney(params.amount),
 remaining_amount: ['advance_salary', 'loan', 'deduction'].includes(params.adjustmentType) ? roundMoney(params.amount) : 0,
 deducted_amount: 0,
 reason: params.reason,
 status:'pending',
 approved_by: null,
 salary_statement_id: null,
 created_by: params.createdBy ?? null,
 created_at: now,
 updated_at: now,
 sync_status:'pending',
 };

 await db.transaction('rw', [db.employee_advances, db.sync_queue], async () => {
 await db.employee_advances.put(record);
 await SyncQueueManager.enqueue('employee_advances', id,'insert', record);
 });

 return record;
 }

 public static async updateStatus(
 id: string,
 status: EmployeeAdvanceStatus,
 approvedBy?: string
 ): Promise<void> {
 const now = new Date().toISOString();
 await db.transaction('rw', [db.employee_advances, db.sync_queue], async () => {
 await db.employee_advances.update(id, {
 status,
 approved_by: approvedBy ?? null,
 updated_at: now,
 sync_status:'pending',
 });
 const record = await db.employee_advances.get(id);
 if (record) {
 await SyncQueueManager.enqueue('employee_advances', id,'update', record);
 }
 });
 }

 /**
 * Pays an approved cash-out advance: records the expense, moves the treasury
 * balance and posts the accounting entry. Non cash-out types just flip state.
 */
 public static async markPaid(
  id: string,
  treasuryId?: string,
  userId?: string | null
 ): Promise<{ success: boolean; error?: string }> {
  const advance = await db.employee_advances.get(id);
  if (!advance) return { success: false, error: 'السلفة غير موجودة.' };
  if (advance.status === 'paid') return { success: false, error: 'تم صرف هذا المستحق بالفعل.' };
  if (advance.status !== 'approved') return { success: false, error: 'يجب اعتماد الطلب قبل الصرف.' };
  if (advance.adjustment_type === 'deduction') {
   return { success: false, error: 'هذا خصم على الموظف ولا يُصرف من الخزينة؛ سيتم تطبيقه في مسير الراتب.' };
  }
  if (!CASH_OUT_TYPES.includes(advance.adjustment_type)) {
   return { success: false, error: 'نوع الحركة لا يدعم الصرف النقدي.' };
  }
  if (!treasuryId) return { success: false, error: 'يجب اختيار الخزينة التي سيتم الصرف منها.' };

  const amount = roundMoney(advance.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { success: false, error: 'قيمة الحركة غير صالحة.' };
  const treasury = await db.treasuries.get(treasuryId);
  if (!treasury || treasury.org_id !== advance.org_id || !treasury.is_active) {
   return { success: false, error: 'الخزينة المختارة غير صالحة لهذه المنشأة.' };
  }
  if (advance.branch_id && treasury.branch_id && advance.branch_id !== treasury.branch_id) {
   return { success: false, error: 'لا يمكن صرف مستحق الموظف من خزينة فرع آخر.' };
  }

  const isReceivableAdvance = advance.adjustment_type === 'advance_salary' || advance.adjustment_type === 'loan';
  let salaryCategory: ExpenseCategory | undefined;
  if (!isReceivableAdvance) {
   const categories = await db.expense_categories.where('org_id').equals(advance.org_id).toArray();
   salaryCategory = categories.find((category) => category.code === 'EXP-03' && category.is_active)
    ?? categories.find((category) => category.is_active && category.name.includes('رواتب'));
   if (!salaryCategory) return { success: false, error: 'أضف فئة مصروفات «رواتب وأجور» قبل صرف المكافآت والبدلات.' };
  }

  const now = new Date().toISOString();
  const branchId = advance.branch_id || treasury.branch_id || null;
  const actorId = userId || advance.created_by || advance.employee_id;
  try {
   await AccountingRepository.ensureDefaultChartOfAccounts(advance.org_id);
   const cashAccountId = await AccountingRepository.resolveTreasuryAccountId(advance.org_id, treasury);
   const debitAccountId = await AccountingRepository.nativeAccountId(
    advance.org_id,
    isReceivableAdvance ? NATIVE_ACCOUNT_CODES.EMPLOYEE_ADVANCES : NATIVE_ACCOUNT_CODES.PAYROLL_SALARIES
   );
   if (!cashAccountId || !debitAccountId) throw new Error('تعذر تحديد الحساب المحاسبي للخزينة أو الحركة.');
   const voucherNo = await DocumentNumberService.nextVoucherNumber(advance.org_id, branchId || advance.org_id);
   const expenseId = uuidv4();

   await db.transaction('rw', [
    db.employee_advances, db.sync_queue, db.treasuries, db.expenses,
    db.financial_vouchers, db.journal_entries, db.journal_entry_lines,
    db.accounts, db.app_settings,
   ], async () => {
    const current = await db.employee_advances.get(id);
    if (!current || current.status !== 'approved') throw new Error('تغيرت حالة طلب الموظف؛ أعد تحميل الصفحة.');
    const priorEntry = await db.journal_entries.where('org_id').equals(current.org_id)
     .filter((entry) => entry.reference_type === 'advance' && entry.reference_id === id && !entry.is_reversed).first();
    if (priorEntry) throw new Error('يوجد قيد صرف سابق لهذا الطلب؛ تم إيقاف العملية لمنع التكرار.');

    if (!isReceivableAdvance && salaryCategory) {
     const expense: Expense = {
      id: expenseId,
      org_id: current.org_id,
      branch_id: branchId,
      category_id: salaryCategory!.id,
      treasury_id: treasuryId,
      amount,
      description: `صرف ${current.adjustment_type === 'bonus' ? 'مكافأة' : 'بدل'} للموظف`,
      created_by: actorId,
      created_at: now,
      sync_status: 'pending',
     };
     await db.expenses.add(expense);
     await SyncQueueManager.enqueue('expenses', expenseId, 'insert', expense);
    }

    await TreasuryRepository.adjustBalance(treasuryId, -amount);
    const voucher = await TreasuryRepository.registerVoucherOnlyInline({
     orgId: current.org_id,
     branchId,
     type: 'payment',
     treasuryId,
     amount,
     description: `صرف ${current.adjustment_type === 'loan' ? 'قرض موظف' : current.adjustment_type === 'advance_salary' ? 'سلفة راتب' : current.adjustment_type === 'bonus' ? 'مكافأة موظف' : 'بدل موظف'}`,
     referenceNo: `ADV-${current.id}`,
     voucherNo,
     userId: actorId,
    });

    await AccountingRepository.journalizeInline({
     org_id: current.org_id,
     branch_id: branchId,
     type: 'payroll',
     entry_date: now,
     description: `صرف مستحق موظف — ${current.adjustment_type}`,
     reference_type: 'advance',
     reference_id: current.id,
     lines: [
      { account_id: debitAccountId, debit: amount, credit: 0 },
      { account_id: cashAccountId, debit: 0, credit: amount },
     ],
     created_by: actorId,
    });

    await db.employee_advances.update(id, {
     status: 'paid',
     paid_at: now,
     remaining_amount: isReceivableAdvance ? amount : 0,
     deducted_amount: 0,
     updated_at: now,
     sync_status: 'pending',
    });
    const updated = await db.employee_advances.get(id);
    if (updated) await SyncQueueManager.enqueue('employee_advances', id, 'update', updated);
   });
   return { success: true };
  } catch (error) {
   return { success: false, error: error instanceof Error ? error.message : 'خطأ أثناء صرف المستحق.' };
  }
 }

 public static async deleteAdvance(id: string): Promise<void> {
 await db.transaction('rw', [db.employee_advances, db.sync_queue], async () => {
 const record = await db.employee_advances.get(id);
 if (record && ['approved', 'paid', 'deducted_from_salary'].includes(record.status)) throw new Error('لا يمكن حذف طلب معتمد أو مصروف أو مخصوم من الراتب.');
 await db.employee_advances.delete(id);
 await SyncQueueManager.enqueue('employee_advances', id,'delete', { id });
 });
 }
}