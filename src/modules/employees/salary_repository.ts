import { v4 as uuidv4 } from'uuid';
import { db } from'@/core/db/app_database';
import { SyncQueueManager } from'@/core/sync/sync_queue_manager';
import { TreasuryRepository } from'@/modules/treasury/treasury_repository';
import { AccountingRepository } from'@/modules/accounting/accounting_repository';
import { EmployeeAdvanceRepository } from'@/modules/employees/employee_advance_repository';
import { DocumentNumberService } from '@/core/sync/document_number_service';
import { roundMoney } from '@/lib/decimal';
import type { EmployeeSalaryStatement, Expense } from'@/types';

export class SalaryRepository {
 public static async getByMonth(orgId: string, month: string): Promise<EmployeeSalaryStatement[]> {
 return await db.salary_statements
 .where('org_id')
 .equals(orgId)
 .filter(s => s.month === month)
 .toArray();
 }

 public static async generateDrafts(orgId: string, month: string): Promise<void> {
 const employees = await db.users.where('org_id').equals(orgId).and(u => u.is_active).toArray();
 const existing = await this.getByMonth(orgId, month);
 const existingEmpIds = new Set(existing.map(s => s.employee_id));

 const now = new Date().toISOString();
 const newStatements: EmployeeSalaryStatement[] = [];

 // جلب الحضور لهذا الشهر لحساب الخصومات إن وجد
 const attendance = await db.employee_attendance
 .where('org_id').equals(orgId)
 .filter(a => a.date.startsWith(month))
 .toArray();

 for (const emp of employees) {
 if (existingEmpIds.has(emp.id)) continue;

 const basic = emp.basic_salary || 0;
 const allowances = emp.allowances || 0;
 const staticDeductions = emp.deductions || 0;

 // حساب خصم الغياب (تبسيطي: راتب اليوم = الراتب / 30)
 const dayRate = basic / 30;
 const absentDays = attendance.filter(a => a.employee_id === emp.id && a.status ==='absent').length;
 const attendanceDeduction = roundMoney(absentDays * dayRate);

 const totalDeductions = roundMoney(staticDeductions + attendanceDeduction);

 // Apply approved-and-unpaid advances/loans as loan deductions for the month.
 const pendingAdvances = await EmployeeAdvanceRepository.getPendingDeductionTotal(emp.id);
 const pendingEmployeeDeductions = await EmployeeAdvanceRepository.getPendingPayrollDeductionTotal(emp.id);
 const totalDeductionsWithEmployee = roundMoney(totalDeductions + pendingEmployeeDeductions);
 const grossBeforeLoan = roundMoney(basic + allowances - totalDeductionsWithEmployee);
 const loanDeduction = roundMoney(Math.min(pendingAdvances, Math.max(0, grossBeforeLoan)));
 const net = roundMoney(grossBeforeLoan - loanDeduction);
 if ([basic, allowances, staticDeductions, pendingAdvances].some((value) => !Number.isFinite(value) || value < 0)) {
  throw new Error(`بيانات راتب الموظف ${emp.full_name} تحتوي على قيمة غير صالحة.`);
 }
 if (net < 0) throw new Error(`خصومات الموظف ${emp.full_name} أكبر من إجمالي مستحقاته.`);

 const id = uuidv4();
 const statement: EmployeeSalaryStatement = {
 id,
 org_id: orgId,
 branch_id: emp.branch_id ?? null,
 employee_id: emp.id,
 month,
 basic_salary: basic,
 allowances,
 bonus: 0,
 overtime: 0,
 deductions: totalDeductionsWithEmployee,
 loan_deduction: loanDeduction,
 employee_deduction_amount: pendingEmployeeDeductions,
 net_salary: net,
 status:'draft',
 created_at: now,
 updated_at: now,
 sync_status:'pending'
 };
 newStatements.push(statement);
 }

 if (newStatements.length > 0) {
 await db.transaction('rw', [db.salary_statements, db.sync_queue], async () => {
 await db.salary_statements.bulkPut(newStatements);
 for (const s of newStatements) {
 await SyncQueueManager.enqueue('salary_statements', s.id,'insert', s);
 }
 });
 }
 }

 public static async updateStatement(id: string, updates: Partial<EmployeeSalaryStatement>): Promise<void> {
 const now = new Date().toISOString();

 await db.transaction('rw', [db.salary_statements, db.employee_advances, db.sync_queue], async () => {
 const current = await db.salary_statements.get(id);
 if (!current) return;

 if (current.status !== 'draft') throw new Error('لا يمكن تعديل مسير تم اعتماده أو صرفه.');
 const merged = { ...current, ...updates };
 const components = [merged.basic_salary, merged.allowances, merged.bonus ?? 0, merged.overtime ?? 0, merged.deductions, merged.loan_deduction ?? 0];
 if (components.some((value) => !Number.isFinite(value) || value < 0)) {
  throw new Error('قيم الراتب والبدلات والخصومات يجب أن تكون أرقامًا صحيحة غير سالبة.');
 }
 // Recalculate in currency minor units and prevent negative net pay.
 const net = roundMoney((merged.basic_salary || 0) + (merged.allowances || 0) + (merged.bonus || 0) + (merged.overtime || 0)
 - (merged.deductions || 0) - (merged.loan_deduction || 0));
 if (net < 0) throw new Error('لا يمكن أن يكون صافي الراتب بالسالب.');
 if (roundMoney(merged.employee_deduction_amount || 0) > roundMoney(merged.deductions || 0)) throw new Error('خصومات الموظف المعتمدة لا يمكن أن تتجاوز إجمالي الخصومات.');
 const pendingAdvanceBalance = await EmployeeAdvanceRepository.getPendingDeductionTotal(current.employee_id);
 const pendingEmployeeDeductions = await EmployeeAdvanceRepository.getPendingPayrollDeductionTotal(current.employee_id);
 if (roundMoney(merged.loan_deduction || 0) > pendingAdvanceBalance) throw new Error('خصم السلف يتجاوز الرصيد المتبقي للسلف والقروض.');
 if (roundMoney(current.employee_deduction_amount || 0) > pendingEmployeeDeductions) throw new Error('خصم الموظف المعتمد يتجاوز الطلبات المعتمدة المتبقية.');

 const finalUpdates = {
 ...updates,
 net_salary: net,
 updated_at: now,
 sync_status:'pending'as const
 };

 await db.salary_statements.update(id, finalUpdates);
 const record = await db.salary_statements.get(id);
 if (record) {
 await SyncQueueManager.enqueue('salary_statements', id,'update', record);
 }
 });
 }

 public static async approveStatement(id: string, approvedBy?: string): Promise<void> {
  const now = new Date().toISOString();
  await db.transaction('rw', [db.salary_statements, db.employee_advances, db.sync_queue], async () => {
   const statement = await db.salary_statements.get(id);
   if (!statement) throw new Error('مسير الراتب غير موجود.');
   if (statement.status !== 'draft') throw new Error('يمكن اعتماد المسودة فقط.');
   const net = roundMoney((statement.basic_salary || 0) + (statement.allowances || 0) + (statement.bonus || 0) + (statement.overtime || 0)
    - (statement.deductions || 0) - (statement.loan_deduction || 0));
   if (!Number.isFinite(net) || net < 0) throw new Error('صافي الراتب غير صالح ولا يمكن اعتماده.');
   if (roundMoney(statement.employee_deduction_amount || 0) > roundMoney(statement.deductions || 0)) throw new Error('خصومات الموظف المعتمدة لا يمكن أن تتجاوز إجمالي الخصومات.');
   const pendingAdvanceBalance = await EmployeeAdvanceRepository.getPendingDeductionTotal(statement.employee_id);
   const pendingEmployeeDeductions = await EmployeeAdvanceRepository.getPendingPayrollDeductionTotal(statement.employee_id);
   if (roundMoney(statement.loan_deduction || 0) > pendingAdvanceBalance) throw new Error('خصم السلف يتجاوز الرصيد المتبقي للسلف والقروض.');
   if (roundMoney(statement.employee_deduction_amount || 0) > pendingEmployeeDeductions) throw new Error('خصم الموظف المعتمد يتجاوز الطلبات المعتمدة المتبقية.');
   await db.salary_statements.update(id, {
    status: 'approved',
    net_salary: net,
    approved_by: approvedBy || null,
    approved_at: now,
    updated_at: now,
    sync_status: 'pending',
   });
   const updated = await db.salary_statements.get(id);
   if (updated) await SyncQueueManager.enqueue('salary_statements', id, 'update', updated);
  });
 }

 public static async markPaid(id: string, treasuryId?: string): Promise<void> {
 const now = new Date().toISOString();
 const statement = await db.salary_statements.get(id);
 if (!statement) throw new Error('مسير الراتب غير موجود.');
 if (statement.status === 'paid') throw new Error('تم صرف هذا الراتب بالفعل.');
 if (statement.status !== 'approved') throw new Error('يجب اعتماد مسير الراتب قبل الصرف.');
 if (!treasuryId) throw new Error('يجب اختيار الخزينة التي سيتم الصرف منها.');
 const amount = roundMoney(statement.net_salary);
 if (!Number.isFinite(amount) || amount <= 0) throw new Error('صافي الراتب يجب أن يكون أكبر من صفر.');

 const treasury = await db.treasuries.get(treasuryId);
 if (!treasury || treasury.org_id !== statement.org_id || !treasury.is_active) {
  throw new Error('الخزينة المختارة غير صالحة أو لا تتبع المنشأة الحالية.');
 }
 if (statement.branch_id && treasury.branch_id && statement.branch_id !== treasury.branch_id) {
  throw new Error('لا يمكن صرف راتب هذا الفرع من خزينة فرع آخر.');
 }

 const categories = await db.expense_categories.where('org_id').equals(statement.org_id).toArray();
 const salaryCategory = categories.find((category) => category.code === 'EXP-03' && category.is_active)
  ?? categories.find((category) => category.is_active && category.name.includes('رواتب'));
 if (!salaryCategory) throw new Error('لم يتم العثور على فئة مصروفات رواتب فعالة. أضف فئة «رواتب وأجور» أولاً.');

 await AccountingRepository.ensureDefaultChartOfAccounts(statement.org_id);
 const cashAccountId = await AccountingRepository.resolveTreasuryAccountId(statement.org_id, treasury);
 const salaryAccountId = await AccountingRepository.nativeAccountId(statement.org_id, '5301');
 const loanDeduction = roundMoney(statement.loan_deduction || 0);
 const advancesAccountId = loanDeduction > 0
  ? await AccountingRepository.nativeAccountId(statement.org_id, '1132')
  : null;
 if (!cashAccountId || !salaryAccountId || (loanDeduction > 0 && !advancesAccountId)) throw new Error('تعذر تحديد حساب الرواتب أو الحساب المحاسبي للخزينة.');
 const branchId = statement.branch_id || treasury.branch_id || null;
 const actorId = statement.created_by || statement.employee_id;
 const voucherNo = await DocumentNumberService.nextVoucherNumber(statement.org_id, branchId || statement.org_id);
 const expenseId = uuidv4();
 const salaryExpenseAmount = roundMoney(amount + (statement.loan_deduction || 0));

 // All local effects are committed as one Dexie transaction. If any step fails,
 // payroll status, treasury, expense, voucher, journal and outbox all roll back.
 await db.transaction('rw', [
  db.salary_statements,
  db.employee_advances,
  db.sync_queue,
  db.treasuries,
  db.expenses,
  db.financial_vouchers,
  db.journal_entries,
  db.journal_entry_lines,
  db.accounts,
  db.app_settings,
 ], async () => {
  const current = await db.salary_statements.get(id);
  if (!current) throw new Error('مسير الراتب غير موجود.');
  if (current.status === 'paid') throw new Error('تم صرف هذا الراتب بالفعل.');
  if (current.status !== 'approved') throw new Error('يجب اعتماد مسير الراتب قبل الصرف.');

  const existingJournal = await db.journal_entries.where('org_id').equals(current.org_id)
   .filter((entry) => entry.reference_type === 'payroll' && entry.reference_id === id && !entry.is_reversed)
   .first();
  if (existingJournal) throw new Error('يوجد قيد رواتب سابق لهذا المسير. أوقفنا الصرف لمنع التكرار، ويلزم فحص مركز سلامة البيانات.');

  const expense: Expense = {
   id: expenseId,
   org_id: current.org_id,
   branch_id: branchId,
   category_id: salaryCategory.id,
   treasury_id: treasuryId,
   amount: salaryExpenseAmount,
   description: `مصروف رواتب الموظف عن شهر ${current.month}`,
   created_by: actorId,
   created_at: now,
   sync_status: 'pending',
  };
  await db.expenses.add(expense);
  await SyncQueueManager.enqueue('expenses', expenseId, 'insert', expense);

  await TreasuryRepository.adjustBalance(treasuryId, -amount);

  const voucher = await TreasuryRepository.registerVoucherOnlyInline({
   orgId: current.org_id,
   branchId,
   type: 'payment',
   treasuryId,
   amount,
   description: `صرف راتب عن شهر ${current.month}`,
   referenceNo: `SAL-${current.month}-${current.employee_id}`,
   voucherNo,
   userId: actorId,
  });

  await AccountingRepository.journalizeInline({
   org_id: current.org_id,
   branch_id: branchId,
   type: 'payroll',
   entry_date: now,
   description: `راتب عن شهر ${current.month}`,
   reference_type: 'payroll',
   reference_id: id,
   lines: [
    { account_id: salaryAccountId, debit: salaryExpenseAmount, credit: 0 },
    ...((current.loan_deduction || 0) > 0 && advancesAccountId ? [{ account_id: advancesAccountId, debit: 0, credit: roundMoney(current.loan_deduction || 0) }] : []),
    { account_id: cashAccountId, debit: 0, credit: amount },
   ],
   created_by: actorId,
  });

  // Apply approved deductions and paid advances exactly once. Partial deductions
  // retain a remaining balance for the next payroll period.
  let deductionRemaining = roundMoney(current.loan_deduction || 0);
  if (deductionRemaining > 0) {
   const eligibleAdvances = (await db.employee_advances.where('employee_id').equals(current.employee_id).toArray())
    .filter((advance) => advance.org_id === current.org_id && (
     advance.status === 'paid' && (advance.adjustment_type === 'advance_salary' || advance.adjustment_type === 'loan')
    ))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
   const available = roundMoney(eligibleAdvances.reduce((sum, advance) => sum + Math.max(0, advance.remaining_amount ?? advance.amount), 0));
   if (deductionRemaining > available) throw new Error('رصيد السلف المتاح أقل من خصم المسير؛ أعد حساب المسير قبل الصرف.');
   for (const advance of eligibleAdvances) {
    if (deductionRemaining <= 0) break;
    const outstanding = roundMoney(Math.max(0, advance.remaining_amount ?? advance.amount));
    if (outstanding <= 0) continue;
    const applied = roundMoney(Math.min(outstanding, deductionRemaining));
    const remaining = roundMoney(outstanding - applied);
    await db.employee_advances.update(advance.id, {
     remaining_amount: remaining,
     deducted_amount: roundMoney((advance.deducted_amount || 0) + applied),
     salary_statement_id: current.id,
     status: remaining <= 0.005 ? 'deducted_from_salary' : advance.status,
     updated_at: now,
     sync_status: 'pending',
    });
    const updatedAdvance = await db.employee_advances.get(advance.id);
    if (updatedAdvance) await SyncQueueManager.enqueue('employee_advances', advance.id, 'update', updatedAdvance);
    deductionRemaining = roundMoney(deductionRemaining - applied);
   }
  }

  let employeeDeductionRemaining = roundMoney(current.employee_deduction_amount || 0);
  if (employeeDeductionRemaining > 0) {
   const approvedDeductions = (await db.employee_advances.where('employee_id').equals(current.employee_id).toArray())
    .filter((advance) => advance.org_id === current.org_id && advance.status === 'approved' && advance.adjustment_type === 'deduction')
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
   const availableDeductions = roundMoney(approvedDeductions.reduce((sum, advance) => sum + Math.max(0, advance.remaining_amount ?? advance.amount), 0));
   if (employeeDeductionRemaining > availableDeductions) throw new Error('طلبات الخصم المعتمدة تغيرت؛ أعد توليد أو اعتماد المسير.');
   for (const deduction of approvedDeductions) {
    if (employeeDeductionRemaining <= 0) break;
    const outstanding = roundMoney(Math.max(0, deduction.remaining_amount ?? deduction.amount));
    if (outstanding <= 0) continue;
    const applied = roundMoney(Math.min(outstanding, employeeDeductionRemaining));
    const remaining = roundMoney(outstanding - applied);
    await db.employee_advances.update(deduction.id, {
     remaining_amount: remaining,
     deducted_amount: roundMoney((deduction.deducted_amount || 0) + applied),
     salary_statement_id: current.id,
     status: remaining <= 0.005 ? 'deducted_from_salary' : 'approved',
     updated_at: now,
     sync_status: 'pending',
    });
    const updatedDeduction = await db.employee_advances.get(deduction.id);
    if (updatedDeduction) await SyncQueueManager.enqueue('employee_advances', deduction.id, 'update', updatedDeduction);
    employeeDeductionRemaining = roundMoney(employeeDeductionRemaining - applied);
   }
  }

  await db.salary_statements.update(id, {
   status: 'paid',
   paid_at: now,
   treasury_id: treasuryId,
   payment_voucher_id: voucher.id,
   updated_at: now,
   sync_status: 'pending',
  });
  const updated = await db.salary_statements.get(id);
  if (updated) await SyncQueueManager.enqueue('salary_statements', id, 'update', updated);
 });
 }

 public static async deleteStatement(id: string): Promise<void> {
 await db.transaction('rw', [db.salary_statements, db.sync_queue], async () => {
  const statement = await db.salary_statements.get(id);
  if (!statement) return;
  if (statement.status !== 'draft') throw new Error('لا يمكن حذف مسير تم اعتماده أو صرفه؛ استخدم إجراء إلغاء موثق بعد مراجعة المحاسب.');
  await db.salary_statements.delete(id);
  await SyncQueueManager.enqueue('salary_statements', id, 'delete', { id });
 });
 }
}