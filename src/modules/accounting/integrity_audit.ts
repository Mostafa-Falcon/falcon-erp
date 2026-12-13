import { db } from '@/core/db/app_database';

export type IntegritySeverity = 'critical' | 'warning' | 'info';
export interface IntegrityIssue {
  id: string;
  severity: IntegritySeverity;
  area: string;
  title: string;
  detail: string;
  affectedCount: number;
}

export interface IntegrityAuditResult {
  checkedAt: string;
  issues: IntegrityIssue[];
  totals: { critical: number; warning: number; info: number };
}

const moneyMinor = (value: number) => Math.round((Number(value) || 0) * 100);
const quantityEqual = (a: number, b: number) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.0001;

/**
 * Read-only local consistency audit. It never edits balances, journals, stock or documents.
 * Findings are diagnostics only; any repair must be a separately approved accounting operation.
 */
export class IntegrityAuditRepository {
  static async run(orgId: string): Promise<IntegrityAuditResult> {
    if (!orgId) throw new Error('معرّف المنشأة غير متاح.');

    const [entries, allLines, accounts, stockLevels, movements, salaries, vouchers] = await Promise.all([
      db.journal_entries.where('org_id').equals(orgId).toArray(),
      db.journal_entry_lines.toArray(),
      db.accounts.where('org_id').equals(orgId).toArray(),
      db.stock_levels.where('org_id').equals(orgId).toArray(),
      db.inventory_transactions.where('org_id').equals(orgId).toArray(),
      db.salary_statements.where('org_id').equals(orgId).toArray(),
      db.financial_vouchers.where('org_id').equals(orgId).toArray(),
    ]);

    const entryIds = new Set(entries.map((entry) => entry.id));
    const orphanLines = allLines.filter((line) => !entryIds.has(line.entry_id));
    const lines = allLines.filter((line) => entryIds.has(line.entry_id));
    const linesByEntry = new Map<string, typeof lines>();
    const linesByAccount = new Map<string, { debit: number; credit: number }>();
    for (const line of lines) {
      const current = linesByEntry.get(line.entry_id) || [];
      current.push(line);
      linesByEntry.set(line.entry_id, current);
      const accountTotal = linesByAccount.get(line.account_id) || { debit: 0, credit: 0 };
      accountTotal.debit += moneyMinor(line.debit);
      accountTotal.credit += moneyMinor(line.credit);
      linesByAccount.set(line.account_id, accountTotal);
    }

    const issues: IntegrityIssue[] = [];
    const unbalanced: string[] = [];
    const emptyEntries: string[] = [];
    const invalidLines: string[] = [];
    for (const entry of entries) {
      const entryLines = linesByEntry.get(entry.id) || [];
      if (entryLines.length < 2) emptyEntries.push(entry.entry_no || entry.id);
      const debit = entryLines.reduce((sum, line) => sum + moneyMinor(line.debit), 0);
      const credit = entryLines.reduce((sum, line) => sum + moneyMinor(line.credit), 0);
      if (debit !== credit || debit <= 0) unbalanced.push(entry.entry_no || entry.id);
      if (entryLines.some((line) => !Number.isFinite(line.debit) || !Number.isFinite(line.credit) || line.debit < 0 || line.credit < 0 || (line.debit > 0 && line.credit > 0))) {
        invalidLines.push(entry.entry_no || entry.id);
      }
    }
    if (orphanLines.length) issues.push({ id: 'orphan-journal-lines', severity: 'critical', area: 'المحاسبة', title: 'سطور قيود بلا قيد أب', detail: `عدد السطور المرتبطة بقيود غير موجودة: ${orphanLines.length}.`, affectedCount: orphanLines.length });
    if (unbalanced.length) issues.push({ id: 'journal-unbalanced', severity: 'critical', area: 'المحاسبة', title: 'قيود غير متوازنة', detail: `إجمالي المدين لا يساوي الدائن أو القيد بلا قيمة: ${unbalanced.slice(0, 8).join('، ')}${unbalanced.length > 8 ? '…' : ''}`, affectedCount: unbalanced.length });
    if (emptyEntries.length) issues.push({ id: 'journal-empty', severity: 'critical', area: 'المحاسبة', title: 'قيود بدون سطور كافية', detail: `قيود تحتوي على أقل من سطرين: ${emptyEntries.slice(0, 8).join('، ')}${emptyEntries.length > 8 ? '…' : ''}`, affectedCount: emptyEntries.length });
    if (invalidLines.length) issues.push({ id: 'journal-invalid-lines', severity: 'critical', area: 'المحاسبة', title: 'سطور قيود غير صالحة', detail: `سطور بها قيم سالبة أو غير رقمية أو مدين ودائن في السطر نفسه: ${invalidLines.slice(0, 8).join('، ')}${invalidLines.length > 8 ? '…' : ''}`, affectedCount: invalidLines.length });

    const accountMismatches = accounts.filter((account) => {
      const total = linesByAccount.get(account.id) || { debit: 0, credit: 0 };
      return Math.abs(moneyMinor(account.current_balance) - (total.debit - total.credit)) > 1;
    });
    if (accountMismatches.length) issues.push({ id: 'account-cache-mismatch', severity: 'warning', area: 'دفتر الأستاذ', title: 'أرصدة حسابات تحتاج مطابقة', detail: `رصيد الحساب المخزن لا يطابق صافي سطور القيود في ${accountMismatches.slice(0, 8).map((account) => `${account.code} ${account.name}`).join('، ')}${accountMismatches.length > 8 ? '…' : ''}. قد توجد أرصدة افتتاحية أو عمليات قديمة تحتاج مراجعة.`, affectedCount: accountMismatches.length });

    const duplicateRefs = new Map<string, string[]>();
    for (const entry of entries.filter((item) => item.reference_type && item.reference_id && !item.is_reversed)) {
      const key = `${entry.reference_type}:${entry.reference_id}`;
      duplicateRefs.set(key, [...(duplicateRefs.get(key) || []), entry.entry_no || entry.id]);
    }
    const duplicates = [...duplicateRefs.entries()].filter(([, refs]) => refs.length > 1);
    if (duplicates.length) issues.push({ id: 'duplicate-postings', severity: 'critical', area: 'المحاسبة', title: 'مراجع مستندات مكررة في القيود', detail: duplicates.slice(0, 5).map(([ref, ids]) => `${ref}: ${ids.join('/')}`).join('؛ '), affectedCount: duplicates.length });

    const latestMovement = new Map<string, (typeof movements)[number]>();
    for (const movement of movements) {
      const key = `${movement.warehouse_id}:${movement.product_id}`;
      const previous = latestMovement.get(key);
      if (!previous || new Date(movement.created_at).getTime() > new Date(previous.created_at).getTime()) latestMovement.set(key, movement);
    }
    const stockMismatches: string[] = [];
    const stockWithoutMovement: string[] = [];
    for (const level of stockLevels) {
      const latest = latestMovement.get(`${level.warehouse_id}:${level.product_id}`);
      if (!latest) {
        if (Math.abs(level.quantity) > 0.0001) stockWithoutMovement.push(`${level.product_id} / ${level.warehouse_id}`);
      } else if (!quantityEqual(level.quantity, latest.balance_after)) {
        stockMismatches.push(`${level.product_id} (${level.quantity} مقابل ${latest.balance_after})`);
      }
    }
    if (stockMismatches.length) issues.push({ id: 'stock-ledger-mismatch', severity: 'critical', area: 'المخزون', title: 'أرصدة مخزون لا تطابق آخر حركة', detail: stockMismatches.slice(0, 8).join('، ') + (stockMismatches.length > 8 ? '…' : ''), affectedCount: stockMismatches.length });
    if (stockWithoutMovement.length) issues.push({ id: 'stock-no-movement', severity: 'warning', area: 'المخزون', title: 'أرصدة بدون سجل حركة', detail: stockWithoutMovement.slice(0, 8).join('، ') + (stockWithoutMovement.length > 8 ? '…' : ''), affectedCount: stockWithoutMovement.length });

    const journalRefs = new Set(entries.filter((entry) => entry.reference_type === 'payroll' && entry.reference_id && !entry.is_reversed).map((entry) => entry.reference_id));
    const voucherIds = new Set(vouchers.map((voucher) => voucher.id));
    const paidPayrollMissing = salaries.filter((salary) => salary.status === 'paid' && (!salary.payment_voucher_id || !voucherIds.has(salary.payment_voucher_id) || !journalRefs.has(salary.id)));
    if (paidPayrollMissing.length) issues.push({ id: 'payroll-posting-missing', severity: 'critical', area: 'الموارد البشرية', title: 'رواتب مصروفة دون مستندات مالية مكتملة', detail: `مسيرات مدفوعة ينقصها سند صرف أو قيد رواتب: ${paidPayrollMissing.slice(0, 8).map((salary) => `${salary.month}/${salary.employee_id}`).join('، ')}${paidPayrollMissing.length > 8 ? '…' : ''}`, affectedCount: paidPayrollMissing.length });

    if (!issues.length) issues.push({ id: 'all-clear', severity: 'info', area: 'سلامة البيانات', title: 'لم يتم رصد فروقات ضمن الفحوص المحلية', detail: 'هذا الفحص يغطي السجلات المحلية المتاحة فقط ولا يغني عن مطابقة قاعدة البيانات السحابية واختبار المزامنة.', affectedCount: 0 });

    return {
      checkedAt: new Date().toISOString(),
      issues,
      totals: {
        critical: issues.filter((issue) => issue.severity === 'critical').reduce((sum, issue) => sum + issue.affectedCount, 0),
        warning: issues.filter((issue) => issue.severity === 'warning').reduce((sum, issue) => sum + issue.affectedCount, 0),
        info: issues.filter((issue) => issue.severity === 'info').length,
      },
    };
  }
}
