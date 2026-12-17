import { ProductSerialRepository } from '@/modules/mobile/product_serial_repository';
import Dexie from 'dexie';
import { v4 as uuidv4 } from 'uuid';
import { db } from '@/core/db/app_database';
import { SyncQueueManager } from'@/core/sync/sync_queue_manager';
import { networkListener } from'@/core/sync/network_listener';
import { DocumentNumberService } from'@/core/sync/document_number_service';
import { supabase } from'@/core/supabase/supabase_client';
import { InventoryRepository } from'@/modules/inventory/inventory_repository';
import { TreasuryRepository } from'@/modules/treasury/treasury_repository';
import { ContactsRepository } from'@/modules/contacts/contacts_repository';
import { AccountingRepository, NATIVE_ACCOUNT_CODES } from'@/modules/accounting/accounting_repository';
import { getSubscriptionPermissions } from'@/core/constants/subscription_profiles';
import type {
 CashierShift,
 SalesInvoice,
 SalesInvoiceItem,
 SalesReturn,
 Treasury,
 InvoicePaymentType,
 InventoryTransaction,
 JournalEntry,
 JournalEntryLine,
} from'@/types';
import { roundMoney, roundQty, toBaseQty } from'@/lib/decimal';

/** Payload shared by the local and the online-first sales creation paths. */
export interface CreateSalesInvoiceParams {
 orgId: string;
 branchId: string;
 warehouseId: string;
 shiftId?: string | null;
 customerId?: string | null;
 items: {
 productId: string;
 batchId?: string | null;
 unitId: string;
 conversionFactor: number;
 quantity: number;
 unitPrice: number;
 unitCost: number;
 discountAmount?: number;
 taxRate?: number;
 serialNumber?: string;
 }[];
 discountAmount?: number;
 discountPercent?: number;
 paymentType: InvoicePaymentType;
 cashAmount?: number;
 cardAmount?: number;
 shippingFee?: number;
 treasuryId: string;
 userId: string;
 notes?: string;
}

/** Authoritative response of falcon_create_sales_invoice. */
export interface FalconSalesInvoiceResult {
 ok: boolean;
 code: string;
 context?: { product_name?: string };
 invoice?: Partial<SalesInvoice>;
 items?: Partial<SalesInvoiceItem>[];
 inventory_transactions?: InventoryTransaction[];
 stock_after?: {
 id: string;
 quantity: number;
 reserved_quantity: number;
 available_quantity: number;
 }[];
 batch_after?: { id: string; current_quantity: number }[];
 treasury_after?: { id: string; current_balance: number } | null;
 contact_after?: { id: string; current_balance: number } | null;
 shift?: CashierShift | null;
 journal_entry_id?: string;
 journal_entry_no?: string;
 invoice_number?: string;
}

export class SalesRepository {
  private static inFlightInvoices = new Map<string, Promise<SalesInvoice>>();

  // ==========================================
  // CASHIER SHIFTS
 // ==========================================

 /**
 * Get currently open shift for a user/branch
 */
 public static async getCurrentOpenShift(userId: string, branchId?: string, orgId?: string): Promise<CashierShift | undefined> {
 if (!userId) return undefined;
 return await db.cashier_shifts
 .where('user_id')
 .equals(userId)
 .and((s) => (!branchId || s.branch_id === branchId) && (!orgId || s.org_id === orgId) && s.status ==='open')
 .first();
 }

 /**
 * Open a new cashier shift
 */
 public static async openShift(params: {
 orgId: string;
 branchId: string;
 userId: string;
 treasuryId: string;
 openingBalance: number;
 }): Promise<CashierShift> {
 const existing = await this.getCurrentOpenShift(params.userId, params.branchId, params.orgId);
 if (existing) {
 return existing;
 }

 let activeBranchId = params.branchId;
 if (!activeBranchId && params.orgId) {
 const mainBranch =
 (await db.branches.where('org_id').equals(params.orgId).and((b) => b.is_main).first()) ||
 (await db.branches.where('org_id').equals(params.orgId).first());
 if (mainBranch) {
 activeBranchId = mainBranch.id;
 }
 }

 let shiftCount = 0;
 try {
 if (activeBranchId) {
 shiftCount = await db.cashier_shifts
 .where('branch_id')
 .equals(activeBranchId)
 .and((s) => !params.orgId || s.org_id === params.orgId)
 .count();
 } else if (params.orgId) {
 shiftCount = await db.cashier_shifts
 .where('org_id')
 .equals(params.orgId)
 .count();
 } else {
 shiftCount = await db.cashier_shifts.count();
 }
 } catch {
 shiftCount = 0;
 }
 const now = new Date().toISOString();
 const shiftId = uuidv4();

 const shift: CashierShift = {
 id: shiftId,
 org_id: params.orgId,
 branch_id: activeBranchId,
 user_id: params.userId,
 treasury_id: params.treasuryId,
 shift_number: shiftCount + 1,
 opened_at: now,
 opening_balance: params.openingBalance,
 total_sales_cash: 0,
 total_sales_card: 0,
 total_sales_credit: 0,
 total_returns_cash: 0,
 total_expenses: 0,
 expected_closing_balance: params.openingBalance,
 status:'open',
 sync_status:'pending',
 };

 await db.transaction('rw', [db.cashier_shifts, db.sync_queue], async () => {
 await db.cashier_shifts.add(shift);
 await SyncQueueManager.enqueue('cashier_shifts', shiftId,'insert', shift);
 });

 return shift;
 }

  /**
   * Close an open cashier shift with cash & card reconciliation and treasury transfer
   */
  public static async closeShift(
    shiftId: string,
    actualClosingBalance: number,
    notes?: string,
    closedByUserId?: string,
    destinationTreasuryId?: string,
    actualCardBalance?: number
  ): Promise<CashierShift> {
    const shift = await db.cashier_shifts.get(shiftId);
    if (!shift || shift.status === 'closed') {
      throw new Error('الوردية غير موجودة أو تم إغلاقها مسبقاً');
    }

    const now = new Date().toISOString();

    // Recompute the shift totals from the actual documents at closing time.
    // Sales saved locally must not be lost just because their sync is still pending.
    const shiftInvoices = (await db.sales_invoices.where('shift_id').equals(shiftId).toArray())
      .filter((inv) => !inv.is_deleted && inv.status !== 'cancelled');
    const shiftReturns = await db.sales_returns.where('shift_id').equals(shiftId).toArray();
    const shiftExpenses = (await db.expenses.where('shift_id').equals(shiftId).toArray())
      .filter((exp) => !exp.is_deleted);
    const shiftVouchers = (await db.financial_vouchers.where('shift_id').equals(shiftId).toArray())
      .filter((v) => !v.is_reversed);

    const cashSales = roundMoney(shiftInvoices.reduce((sum, inv) => sum + (Number(inv.cash_amount) || 0), 0));
    const cardSales = roundMoney(shiftInvoices.reduce((sum, inv) => sum + (Number(inv.card_amount) || 0), 0));
    const creditSales = roundMoney(shiftInvoices.reduce((sum, inv) => sum + (Number(inv.remaining_amount) || 0), 0));
    const cashReturns = roundMoney(shiftReturns.reduce((sum, ret) => sum + (Number(ret.refunded_amount) || 0), 0));
    const totalExpenses = roundMoney(shiftExpenses.reduce((sum, exp) => sum + (Number(exp.amount) || 0), 0));
    // نفس معادلة شاشة إقفال الورديّة (CloseShiftPage):
    // افتتاح + مبيعات كاش − مرتجعات + تحصيل ديون − مصروفات − سندات صرف.
    const debtCollections = roundMoney(shiftVouchers
      .filter((v) => v.type === 'receipt')
      .reduce((sum, v) => sum + (Number(v.amount) || 0), 0));
    const supplierPayments = roundMoney(shiftVouchers
      .filter((v) => v.type === 'payment')
      .reduce((sum, v) => sum + (Number(v.amount) || 0), 0));
    const recomputedExpected = roundMoney(
      (Number(shift.opening_balance) || 0) + cashSales - cashReturns
      + debtCollections - totalExpenses - supplierPayments
    );

    const difference = actualClosingBalance - recomputedExpected;
    const cardAmt = actualCardBalance !== undefined ? actualCardBalance : cardSales;
    const totalShiftAmount = actualClosingBalance + cardAmt;

    const targetTreasuryId = destinationTreasuryId || shift.treasury_id;

    const updatedShift: CashierShift = {
      ...shift,
      total_sales_cash: cashSales,
      total_sales_card: cardSales,
      total_sales_credit: creditSales,
      total_returns_cash: cashReturns,
      total_expenses: totalExpenses,
      expected_closing_balance: recomputedExpected,
      actual_closing_balance: actualClosingBalance,
      actual_card_balance: cardAmt,
      destination_treasury_id: targetTreasuryId,
      difference,
      closed_at: now,
      closed_by_user_id: closedByUserId || shift.user_id,
      status: 'closed',
      notes,
      sync_status: 'pending',
    };

    const tablesToLock: Array<typeof db.cashier_shifts | typeof db.sync_queue | typeof db.treasuries> = [
      db.cashier_shifts,
      db.sync_queue,
      db.treasuries,
    ];

    await db.transaction('rw', tablesToLock, async () => {
      await db.cashier_shifts.put(updatedShift);
      // القيم المطلقة للعدادات تُرفع مع الصف نفسه عبر عملية update.
      // لا نضيف delta مكررة: دالة falcon_adjust_shift السحابية تعتمد على
      // عمود updated_at غير موجود في cashier_shifts، كما أن الدelta هنا
      // كانت ستُطبّق فوق القيم المطلقة وتضاعف العدّادات.
      await SyncQueueManager.enqueue('cashier_shifts', shiftId, 'update', updatedShift);

      // Only add to destination treasury if transferring cash to a DIFFERENT treasury upon closing.
      // (Sales invoices already add cash to shift.treasury_id in real-time during POS transactions).
      if (targetTreasuryId && targetTreasuryId !== shift.treasury_id && totalShiftAmount > 0) {
        const destTreasury = await db.treasuries.get(targetTreasuryId);
        if (destTreasury) {
          const newBalance = (destTreasury.current_balance || 0) + totalShiftAmount;
          const destUpdated: Treasury = {
            ...destTreasury,
            current_balance: newBalance,
            updated_at: now,
            sync_status: 'pending',
          };
          await db.treasuries.put(destUpdated);
          await SyncQueueManager.enqueueDelta('treasuries', targetTreasuryId, { current_balance: totalShiftAmount }, {});
        }
      }
    });

    return updatedShift;
  }

 // ==========================================
 // SALES INVOICES
 // ==========================================

  /**
   * Generate the next invoice number:
   * - Online: authority counter via the cloud (falcon_next_document_number).
   * - Offline: device-scoped temporary number (INV-P{device}-######).
   */
  public static async generateInvoiceNumber(orgId: string, branchId: string): Promise<string> {
    return DocumentNumberService.nextSalesInvoiceNumber(orgId, branchId);
  }

  /**
   * Create Sales Invoice with full transaction orchestration:
   * 1. Records invoice & invoice items
   * 2. Decrements warehouse stock
   * 3. Adjusts treasury balance for cash/card
   * 4. Adjusts customer credit balance for deferred payments
   * 5. Updates cashier shift running totals
   * 6. Enqueues all operations to Outbox Sync Queue
   */
  public static async createSalesInvoice(params: CreateSalesInvoiceParams): Promise<SalesInvoice> {
    if (!params.items || params.items.length === 0) {
      throw new Error('الفاتورة يجب أن تحتوي على صنف واحد على الأقل');
    }

    // Idempotency Deduplication Guard (Swallows rapid duplicate clicks within 5s window)
    const itemSignature = params.items.map((i) => `${i.productId}:${i.quantity}:${i.unitPrice}`).sort().join('|');
    const idempotencyKey = `${params.orgId}_${params.customerId || 'cash'}_${itemSignature}_${Math.floor(Date.now() / 5000)}`;

    const existingInFlight = SalesRepository.inFlightInvoices.get(idempotencyKey);
    if (existingInFlight) {
      console.warn('[SalesRepository] Duplicate sale execution swallowed by Idempotency Guard:', idempotencyKey);
      return existingInFlight;
    }

    const executionPromise = (async () => {
      // فحص اشتراك المنشأة وحالتها والتأكد من السماح بالبيع
      const org = await db.organizations.get(params.orgId);
      if (org) {
        if (!org.is_active) {
          throw new Error('حساب المنشأة غير فعال حالياً. يرجى مراجعة الدعم الفني أو الإدارة.');
        }
        const isExpired = org.subscription_expires_at
          ? new Date(org.subscription_expires_at) < new Date()
          : false;
        const perms = getSubscriptionPermissions(org.subscription_tier, isExpired);
        if (!perms.canExecuteSales) {
          throw new Error(
            perms.reasonIfBlocked ||
            'الحساب التجريبي للعرض والاستكشاف فقط (تنفيذ فواتير البيع والكاشير محجوب حتى ترقية الاشتراك).'
          );
        }
      }

      const creator = await db.users.get(params.userId);
      if (!creator || creator.org_id !== params.orgId || !creator.is_active) throw new Error('مستخدم العملية غير صالح أو لا يتبع المنشأة الحالية.');
      if (creator.branch_id && creator.branch_id !== params.branchId && !['owner', 'admin'].includes(creator.role)) throw new Error('لا يمكنك إنشاء فاتورة على فرع آخر.');
      const warehouse = await db.warehouses.get(params.warehouseId);
      if (!warehouse || warehouse.org_id !== params.orgId || !warehouse.is_active || (warehouse.branch_id && warehouse.branch_id !== params.branchId)) throw new Error('المخزن المحدد غير صالح أو لا يتبع فرع العملية.');
      if (params.customerId) {
        const customer = await db.contacts.get(params.customerId);
        if (!customer || customer.org_id !== params.orgId || !customer.is_active || !['customer', 'both'].includes(customer.type)) throw new Error('العميل المحدد غير صالح أو لا يتبع المنشأة الحالية.');
      }
      const productIds = [...new Set(params.items.map((item) => item.productId))];
      const productRows = await db.products.where('id').anyOf(productIds).toArray();
      if (productRows.length !== productIds.length || productRows.some((product) => product.org_id !== params.orgId || !product.is_active)) throw new Error('توجد أصناف غير صالحة أو لا تتبع المنشأة الحالية.');
      const unitIds = [...new Set(params.items.map((item) => item.unitId))];
      const unitRows = await db.units.where('id').anyOf(unitIds).toArray();
      if (unitRows.length !== unitIds.length || unitRows.some((unit) => unit.org_id !== params.orgId)) throw new Error('توجد وحدات قياس غير صالحة أو لا تتبع المنشأة الحالية.');
      if (params.items.some((item) => !Number.isFinite(item.quantity) || item.quantity <= 0 || !Number.isFinite(item.conversionFactor) || item.conversionFactor <= 0 || !Number.isFinite(item.unitPrice) || item.unitPrice < 0 || !Number.isFinite(item.unitCost) || item.unitCost < 0 || !Number.isFinite(item.discountAmount || 0) || (item.discountAmount || 0) < 0 || (item.discountAmount || 0) > item.quantity * item.unitPrice || !Number.isFinite(Number(item.taxRate || 0)) || Number(item.taxRate || 0) < 0 || Number(item.taxRate || 0) > 100)) throw new Error('توجد كمية أو معامل تحويل أو سعر أو خصم أو ضريبة غير صالحة.');
      if (params.treasuryId) {
        const treasury = await db.treasuries.get(params.treasuryId);
        if (!treasury || treasury.org_id !== params.orgId || !treasury.is_active) throw new Error('الخزينة المحددة غير صالحة أو لا تتبع المنشأة الحالية.');
      }

      // Pre-generate item ids ONCE. The online RPC path embeds them in the payload
      // and stores them server-side; if the response is then lost and the offline
      // path runs instead, the queued local items carry the SAME ids, so the sync
      // upsert converges instead of duplicating invoice lines in the cloud.
      const itemIds = params.items.map(() => uuidv4());
      const invoiceIdForAttempt = uuidv4();
      if (networkListener.getStatus()) {
        const onlineInvoice = await SalesRepository.createSalesInvoiceOnline(params, invoiceIdForAttempt, itemIds);
        if (onlineInvoice) return onlineInvoice;
      }

      const now = new Date().toISOString();
      const invoiceId = invoiceIdForAttempt;
      const invoiceNumber = await this.generateInvoiceNumber(params.orgId, params.branchId);

      // Calculate line items
      let subtotal = 0;
      let totalItemDiscount = 0;
      let totalTax = 0;

      const invoiceItems: SalesInvoiceItem[] = params.items.map((item, index) => {
        const lineSubtotal = roundMoney(item.quantity * item.unitPrice);
        const disc = roundMoney(item.discountAmount || 0);
        const lineNet = roundMoney(Math.max(0, lineSubtotal - disc));
        const taxRate = item.taxRate || 0;
        const taxAmount = roundMoney((lineNet * taxRate) / 100);
        const lineTotal = roundMoney(lineNet + taxAmount);

        subtotal += lineSubtotal;
        totalItemDiscount += disc;
        totalTax += taxAmount;

        return {
          id: itemIds[index] ?? uuidv4(),
          invoice_id: invoiceId,
          product_id: item.productId,
          batch_id: item.batchId || null,
          unit_id: item.unitId,
          conversion_factor: item.conversionFactor,
          conversion_version: 2,
          quantity: item.quantity,
          base_quantity: toBaseQty(item.quantity, item.conversionFactor),
          unit_price: item.unitPrice,
          unit_cost: item.unitCost,
          discount_amount: disc,
          tax_rate: taxRate,
          tax_amount: taxAmount,
          total: lineTotal,
        };
      });

      if (params.discountPercent !== undefined && (!Number.isFinite(params.discountPercent) || params.discountPercent < 0 || params.discountPercent > 100)) throw new Error('نسبة خصم المبيعات يجب أن تكون بين صفر و100%.');
      if (params.discountAmount !== undefined && (!Number.isFinite(params.discountAmount) || params.discountAmount < 0)) {
        throw new Error('قيمة خصم المبيعات غير صالحة.');
      }
      const headerDiscount =
        params.discountPercent !== undefined && params.discountPercent > 0
          ? roundMoney((roundMoney(subtotal) * params.discountPercent) / 100)
          : roundMoney(params.discountAmount || 0);

      const totalDiscount = roundMoney(totalItemDiscount + headerDiscount);
      if (!Number.isFinite(totalDiscount) || totalDiscount < 0 || totalDiscount > roundMoney(subtotal)) throw new Error('إجمالي الخصم غير صالح أو يتجاوز صافي قيمة البنود قبل الضريبة.');
      const shipping = roundMoney(params.shippingFee || 0);
      if (!Number.isFinite(shipping) || shipping < 0) throw new Error('رسوم الشحن غير صالحة.');
      const finalTotal = roundMoney(Math.max(0, roundMoney(subtotal) - totalDiscount + roundMoney(totalTax) + shipping));

      let cashAmt = 0;
      let cardAmt = 0;

      if (params.paymentType === 'cash') {
        cashAmt = finalTotal;
      } else if (params.paymentType === 'card') {
        cardAmt = finalTotal;
      } else if (params.paymentType === 'split') {
        cashAmt = roundMoney(params.cashAmount || 0);
        cardAmt = roundMoney(params.cardAmount || 0);
      }

      const paid = roundMoney(cashAmt + cardAmt);
      if (cashAmt < 0 || cardAmt < 0 || paid > finalTotal + 0.005) throw new Error('مبالغ السداد غير صالحة أو تتجاوز إجمالي الفاتورة.');
      if (params.paymentType === 'split' && (paid <= 0 || paid >= finalTotal)) throw new Error('السداد المختلط يجب أن يكون أكبر من صفر وأقل من إجمالي الفاتورة.');
      if (cashAmt > 0 && !params.treasuryId) throw new Error('حدد الخزينة قبل تسجيل المبلغ النقدي.');
      const remaining = roundMoney(Math.max(0, finalTotal - paid));
      if (remaining > 0 && !params.customerId) throw new Error('لا يمكن تسجيل مديونية أو بيع آجل دون تحديد عميل.');

      const invoice: SalesInvoice = {
        id: invoiceId,
        org_id: params.orgId,
        branch_id: params.branchId,
        warehouse_id: params.warehouseId,
        shift_id: params.shiftId || null,
        invoice_number: invoiceNumber,
        invoice_date: now,
        customer_id: params.customerId || null,
        subtotal: roundMoney(subtotal),
        discount_amount: totalDiscount,
        discount_percent: params.discountPercent || 0,
        tax_amount: roundMoney(totalTax),
        shipping_fee: shipping,
        total: finalTotal,
        paid_amount: paid,
        remaining_amount: remaining,
        payment_type: params.paymentType,
        cash_amount: cashAmt,
        card_amount: cardAmt,
        treasury_id: params.treasuryId || null,
        status: 'completed',
        notes: params.notes,
        created_by: params.userId,
        created_at: now,
        updated_at: now,
        sync_status: 'pending',
      };

      await db.transaction(
        'rw',
        [
          db.sales_invoices,
          db.sales_invoice_items,
          db.stock_levels,
          db.inventory_transactions,
          db.product_batches,
          db.product_units,
          db.products,
          db.units,
          db.app_settings,
          db.journal_entries,
          db.journal_entry_lines,
          db.accounts,
          db.treasuries,
          db.contacts,
          db.contact_transactions,
          db.cashier_shifts,
          db.sync_queue,
        ],
        async () => {
          await db.sales_invoices.add(invoice);
          await db.sales_invoice_items.bulkAdd(invoiceItems);

          for (const item of invoiceItems) {
            await InventoryRepository.recordStockMovement({
              orgId: params.orgId,
              warehouseId: params.warehouseId,
              productId: item.product_id,
              batchId: item.batch_id,
              transactionType: 'sale',
              quantity: item.quantity,
              unitId: item.unit_id,
              conversionFactor: item.conversion_factor,
              unitCost: item.unit_cost,
              referenceType: 'sale_invoice',
              referenceId: invoiceId,
              userId: params.userId,
              notes: `مبيعات - فاتورة رقم #${invoiceNumber}`,
            });
          }

          if (cashAmt > 0 && params.treasuryId) {
            await TreasuryRepository.adjustBalance(params.treasuryId, cashAmt);
          }

          if (remaining > 0 && params.customerId) {
            await ContactsRepository.adjustBalance({
              orgId: params.orgId,
              contactId: params.customerId,
              referenceType: 'sale_invoice',
              referenceId: invoiceId,
              debit: remaining,
              credit: 0,
              notes: `مبيعات آجلة - فاتورة رقم #${invoiceNumber}`,
            });
          }

          if (params.shiftId) {
            const shift = await db.cashier_shifts.get(params.shiftId);
            if (shift) {
              const currentTotalSalesCash = Number(shift.total_sales_cash) || 0;
              const currentTotalSalesCard = Number(shift.total_sales_card) || 0;
              const currentTotalSalesCredit = Number(shift.total_sales_credit) || 0;

              const deltaCash = cashAmt;
              const deltaCard = cardAmt;
              const deltaCredit = remaining;

              const updatedShift = {
                ...shift,
                total_sales_cash: currentTotalSalesCash + deltaCash,
                total_sales_card: currentTotalSalesCard + deltaCard,
                total_sales_credit: currentTotalSalesCredit + deltaCredit,
                updated_at: now,
                sync_status: 'pending' as const,
              };

              await db.cashier_shifts.put(updatedShift);

              if (deltaCash !== 0 || deltaCard !== 0 || deltaCredit !== 0) {
                await SyncQueueManager.enqueueDelta(
                  'cashier_shifts',
                  shift.id,
                  {
                    total_sales_cash: deltaCash,
                    total_sales_card: deltaCard,
                    total_sales_credit: deltaCredit,
                  },
                  { org_id: params.orgId }
                );
              }
            }
          }

          await SyncQueueManager.enqueue('sales_invoices', invoiceId, 'insert', invoice);
          for (const item of invoiceItems) {
            await SyncQueueManager.enqueue('sales_invoice_items', item.id, 'insert', item);
          }

          // Local/offline sale and its journal are one atomic operation. Never
          // return a completed invoice if the accounting entry could not post.
          const cogsAmount = roundMoney(
            invoiceItems.reduce((sum, item) => sum + item.quantity * item.unit_cost, 0)
          );
          if (finalTotal > 0 || cogsAmount > 0) {
            await AccountingRepository.postSalesInvoice({
              orgId: params.orgId,
              branchId: params.branchId,
              invoiceId,
              invoiceNumber,
              date: now,
              netRevenue: roundMoney(subtotal - totalDiscount),
              taxAmount: roundMoney(totalTax),
              shipping,
              cashPaid: cashAmt,
              cardPaid: cardAmt,
              creditAmount: remaining,
              cogs: cogsAmount,
              treasuryId: params.treasuryId,
              userId: params.userId,
            }, true);
          }
        }
      );

      return invoice;
    })();

    SalesRepository.inFlightInvoices.set(idempotencyKey, executionPromise);
    setTimeout(() => {
      SalesRepository.inFlightInvoices.delete(idempotencyKey);
    }, 5000);

    return executionPromise;
  }

  /**
   * Business-rejection raised by the cloud sales RPC (must surface to the user,
   * never silently fall back to the local path).
   */
 private static readonly SALES_RPC_MESSAGES: Record<
 string,
 string | ((data: { context?: { product_name?: string } }) => string)
 > = {
 NO_ORG:'تعذر تحديد المنشأة أثناء معالجة الفاتورة',
 FORBIDDEN:'انتهت صلاحية الوصول السحابي لهذه المنشأة',
 INVALID_PAYMENT:'نوع الدفع غير صالح',
 EMPTY_ITEMS:'الفاتورة يجب أن تحتوي على صنف واحد على الأقل',
 TOO_MANY_ITEMS:'عدد الأصناف في الفاتورة كبير جداً',
 INVALID_ITEM:'بيانات أحد الأصناف غير صالحة',
 PRODUCT_NOT_FOUND:'المنتج غير موجود أو غير نشط',
 UNIT_NOT_FOUND:'وحدة القياس غير صالحة',
 INSUFFICIENT_STOCK: (data) =>`عجز في المخزون: ${data.context?.product_name ||'أحد الأصناف'}`,
 INSUFFICIENT_BATCH:'الكمية المتاحة في الدفعة غير كافية',
 BATCH_REQUIRED:'هذا المنتج يتطلب تحديد الدفعة/تاريخ الصلاحية',
 CUSTOMER_REQUIRED_FOR_CREDIT:'لا يمكن تسجيل فاتورة آجلة أو بها متبقي بدون تحديد العميل',
 CUSTOMER_NOT_FOUND:'العميل غير موجود',
 CHART_NOT_READY:'شجرة الحسابات غير جاهزة على السحابة بعد',
 JOURNAL_UNBALANCED:'تعذر موازنة القيد المحاسبي للفاتورة على السحابة',
 };

 private static salesRpcMessage(result: { code?: string; context?: { product_name?: string } }): string {
 const entry = result?.code ? this.SALES_RPC_MESSAGES[result.code] : undefined;
 if (typeof entry ==='function') return entry(result);
 return entry ||'تعذر تنفيذ الفاتورة على السحابة';
 }

  private static async createSalesInvoiceOnline(params: CreateSalesInvoiceParams, invoiceId: string, itemIds: string[] = []): Promise<SalesInvoice | null> {
    const payload = {
      p_invoice_id: invoiceId,
      p_org_id: params.orgId,
      p_branch_id: params.branchId,
      p_warehouse_id: params.warehouseId,
      p_shift_id: params.shiftId || null,
      p_customer_id: params.customerId || null,
      p_treasury_id: params.treasuryId,
      p_user_id: params.userId,
      p_invoice_date: new Date().toISOString(),
      p_payment_type: params.paymentType,
      p_cash_amount: params.cashAmount || 0,
      p_card_amount: params.cardAmount || 0,
      p_discount_amount: params.discountAmount || 0,
      p_discount_percent: params.discountPercent || 0,
      p_shipping_fee: params.shippingFee || 0,
      p_notes: params.notes || null,
      p_items: params.items.map((item, index) => ({
        id: itemIds[index] ?? uuidv4(),
        product_id: item.productId,
        batch_id: item.batchId || null,
        unit_id: item.unitId,
        conversion_factor: item.conversionFactor,
        conversion_version: 2,
        quantity: item.quantity,
        unit_price: item.unitPrice,
        unit_cost: item.unitCost,
        discount_amount: item.discountAmount || 0,
        tax_rate: item.taxRate || 0,
      })),
    };

    let result: FalconSalesInvoiceResult | undefined;
    try {
      const { data, error } = await supabase.rpc('falcon_create_sales_invoice', payload);
      if (error) {
        // Transport/protocol failure or the RPC is not deployed yet -> degraded
        // local path (which now uses collision-safe temp numbers while offline).
        console.warn('[Sales] cloud RPC unavailable, falling back to local path:', error.message);
        return null;
      }
      result = data as FalconSalesInvoiceResult;
    } catch {
      return null;
    }

    if (!result || result.ok === false) {
      throw new Error(this.salesRpcMessage(result || {}));
    }

    return await SalesRepository.ingestAuthoritativeSalesInvoice(result, params, invoiceId);
  }

  private static async ingestAuthoritativeSalesInvoice(
    result: FalconSalesInvoiceResult,
    params: CreateSalesInvoiceParams,
    invoiceId: string
  ): Promise<SalesInvoice> {
    if (!result.invoice) {
      throw new Error('استجابة السحابة غير مكتملة (لا توجد بيانات الفاتورة)');
    }
    const now = new Date().toISOString();
    const invoice: SalesInvoice = {
      ...(result.invoice as SalesInvoice),
      id: invoiceId,
      org_id: params.orgId,
      branch_id: params.branchId,
      warehouse_id: params.warehouseId,
      shift_id: result.invoice.shift_id ?? params.shiftId ?? null,
      customer_id: result.invoice.customer_id ?? params.customerId ?? null,
      treasury_id: result.invoice.treasury_id ?? params.treasuryId,
      created_by: params.userId,
      sync_status:'synced',
    };

    let items: SalesInvoiceItem[] = (result.items || []).map((item) => ({
      ...(item as SalesInvoiceItem),
      sync_status:'synced',
    }));

    if (items.length === 0 && result.code === 'ALREADY_EXISTS') {
      try {
        const { data: serverItems } = await supabase
          .from('sales_invoice_items')
          .select('*')
          .eq('invoice_id', invoiceId);
        if (serverItems && serverItems.length > 0) {
          items = serverItems.map((item: any) => ({
            ...(item as SalesInvoiceItem),
            sync_status: 'synced',
          }));
        }
      } catch (fetchErr) {
        console.warn('[Sales] Failed to fetch items for existing invoice:', fetchErr);
      }
    }

 await db.transaction(
'rw',
 [
 db.sales_invoices,
 db.sales_invoice_items,
 db.inventory_transactions,
 db.stock_levels,
 db.product_batches,
 db.product_units,
 db.treasuries,
 db.contacts,
 db.cashier_shifts,
 db.journal_entries,
 db.journal_entry_lines,
 db.accounts,
 db.app_settings,
 db.sync_queue,
 ],
 async () => {
 await db.sales_invoices.put(invoice);
 await db.sales_invoice_items.bulkPut(items);
 await db.inventory_transactions.bulkPut((result.inventory_transactions || []).map((t) => ({ ...t, sync_status:'synced'})));

 for (const stock of result.stock_after || []) {
 const existing = await db.stock_levels.get(stock.id);
 if (existing) {
 await db.stock_levels.put({
 ...existing,
 quantity: stock.quantity,
 reserved_quantity: stock.reserved_quantity,
 available_quantity: stock.available_quantity,
 updated_at: now,
 sync_status:'synced',
 });
 }
 }

 for (const batch of result.batch_after || []) {
 const existing = await db.product_batches.get(batch.id);
 if (existing) {
 await db.product_batches.put({
 ...existing,
 current_quantity: batch.current_quantity,
 updated_at: now,
 sync_status:'synced',
 });
 }
 }

 if (result.treasury_after) {
 const existing = await db.treasuries.get(result.treasury_after.id);
 if (existing) {
 await db.treasuries.put({
 ...existing,
 current_balance: result.treasury_after.current_balance,
 updated_at: now,
 sync_status:'synced',
 });
 }
 }

 if (result.contact_after) {
 const existing = await db.contacts.get(result.contact_after.id);
 if (existing) {
 await db.contacts.put({
 ...existing,
 current_balance: result.contact_after.current_balance,
 updated_at: now,
 sync_status:'synced',
 });
 }
 }

 if (result.shift) {
 await db.cashier_shifts.put({ ...(result.shift as CashierShift), sync_status:'synced'});
 }

 await SalesRepository.mirrorSalesJournal(result, params, invoice, items, now);
 }
 );

 return invoice;
 }

 /**
 * Mirrors the authoritative cloud journal entry locally (as synced) so the
 * local ledger, account balances and reversal flows stay consistent.
 */
 private static async mirrorSalesJournal(
 result: FalconSalesInvoiceResult,
 params: CreateSalesInvoiceParams,
 invoice: SalesInvoice,
 items: SalesInvoiceItem[],
 now: string
 ): Promise<void> {
 const cashPaid = Number(invoice.cash_amount || 0);
 const cardPaid = Number(invoice.card_amount || 0);
 const creditAmount = Number(invoice.remaining_amount || 0);
 const netRevenue = roundMoney(Number(invoice.subtotal || 0) - Number(invoice.discount_amount || 0));
 const taxAmount = Number(invoice.tax_amount || 0);
 const shipping = Number(invoice.shipping_fee || 0);
 const cogs = roundMoney(items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.unit_cost || 0), 0));

 const treasuryRow =
      (await db.treasuries.get(params.treasuryId)) ||
      (result.treasury_after?.id ? await db.treasuries.get(result.treasury_after.id) : undefined);
    const cashAccount = await AccountingRepository.resolveTreasuryAccountId(params.orgId, treasuryRow);
    const bankAccount = await AccountingRepository.nativeAccountId(params.orgId, NATIVE_ACCOUNT_CODES.BANK);
    const receivables = await AccountingRepository.nativeAccountId(params.orgId, NATIVE_ACCOUNT_CODES.RECEIVABLES);
    const cogsAccount = await AccountingRepository.nativeAccountId(params.orgId, NATIVE_ACCOUNT_CODES.COGS);
    const salesAccount = await AccountingRepository.nativeAccountId(params.orgId, NATIVE_ACCOUNT_CODES.SALES);
    const accruedTax = await AccountingRepository.nativeAccountId(params.orgId, NATIVE_ACCOUNT_CODES.ACCRUED);
    const inventoryAccount = await AccountingRepository.nativeAccountId(params.orgId, NATIVE_ACCOUNT_CODES.INVENTORY);
    const otherRevenue = await AccountingRepository.nativeAccountId(params.orgId, NATIVE_ACCOUNT_CODES.OTHER_REVENUE);

 const rawLines: { account_id: string; debit: number; credit: number }[] = [
 { account_id: cashAccount, debit: cashPaid, credit: 0 },
 { account_id: bankAccount, debit: cardPaid, credit: 0 },
 { account_id: receivables, debit: creditAmount, credit: 0 },
 { account_id: cogsAccount, debit: cogs, credit: 0 },
 { account_id: salesAccount, debit: 0, credit: netRevenue },
 { account_id: accruedTax, debit: 0, credit: taxAmount },
 { account_id: inventoryAccount, debit: 0, credit: cogs },
 ];
 if (shipping > 0) {
 rawLines.push({ account_id: otherRevenue, debit: 0, credit: shipping });
 }
 const lines = rawLines.filter((line) => line.account_id && roundMoney(line.debit - line.credit) !== 0);

 const entryId = result.journal_entry_id || uuidv4();
 const entry: JournalEntry = {
 id: entryId,
 org_id: params.orgId,
 branch_id: params.branchId,
 entry_no: result.journal_entry_no ||'',
 entry_date: String(invoice.invoice_date || now),
 type:'sales',
 description:`فاتورة مبيعات ${invoice.invoice_number}`,
 reference_type:'sale_invoice',
 reference_id: invoice.id,
 total_amount: roundMoney(lines.reduce((sum, line) => sum + line.debit, 0)),
 is_reversed: false,
 created_by: params.userId,
 created_at: now,
 sync_status:'synced',
 };
 const lineRows: (JournalEntryLine & { sync_status:'synced'})[] = lines.map((line) => ({
 id: uuidv4(),
 entry_id: entryId,
 account_id: line.account_id,
 debit: line.debit,
 credit: line.credit,
 sync_status:'synced',
 }));

 await db.journal_entries.put(entry);
 await db.journal_entry_lines.bulkPut(lineRows);

 for (const line of lines) {
 const account = await db.accounts.get(line.account_id);
 if (!account) continue;
 await db.accounts.put({
 ...account,
 current_balance: roundMoney(Number(account.current_balance || 0) + line.debit - line.credit),
 updated_at: now,
 sync_status:'synced',
 });
 }
 }

 /**
 * Process Sales Return
 */
 public static async createSalesReturn(params: {
 orgId: string;
 branchId: string;
 warehouseId: string;
 originalInvoiceId?: string | null;
 shiftId?: string | null;
 customerId?: string | null;
  items: {
    productId: string;
    batchId?: string;
    batchNumber?: string;
    unitId: string;
    conversionFactor: number;
    conversionVersion?: 1 | 2;
    quantity: number;
    unitPrice: number;
    unitCost: number;
    discountAmount?: number;
    taxRate?: number;
  }[];
 discountAmount?: number;
 discountPercent?: number;
 enableTax?: boolean;
 vatRate?: number;
 treasuryId: string;
 userId: string;
 reason?: string;
 /**'cash'refunds from the treasury,'credit'raises store credit for the customer. */
 refundType?:'cash'|'credit';
 }): Promise<SalesReturn> {
 const now = new Date().toISOString();
 const returnId = uuidv4();
 const returnNumber = await DocumentNumberService.nextSalesReturnNumber(params.orgId, params.branchId);

    const refundType = params.refundType || 'cash';
    if (refundType === 'credit' && !params.customerId) {
      throw new Error('لا يمكن إرجاع المبلغ كرصيد بدون تحديد العميل.');
    }

    // Check previously returned quantities if linked to an original invoice
    if (params.originalInvoiceId) {
      const originalInvoice = await db.sales_invoices.get(params.originalInvoiceId);
      if (!originalInvoice) {
        throw new Error('الفاتورة الأصلية غير موجودة.');
      }
      if (originalInvoice.is_deleted || originalInvoice.status === 'cancelled') {
        throw new Error('لا يمكن إرجاع أصناف من فاتورة مبيعات ملغاة أو محذوفة.');
      }

      const originalItems = await db.sales_invoice_items
        .where('invoice_id')
        .equals(params.originalInvoiceId)
        .toArray();

      const previousReturns = await db.sales_returns
        .where('original_invoice_id')
        .equals(params.originalInvoiceId)
        .toArray();

      const prevReturnIds = previousReturns.map((r) => r.id);
      let prevReturnedItems: SalesInvoiceItem[] = [];
      if (prevReturnIds.length > 0) {
        prevReturnedItems = await db.sales_invoice_items
          .where('invoice_id')
          .anyOf(prevReturnIds)
          .toArray();
      }

      for (const item of params.items) {
        const factor = item.conversionFactor || 1;
        const origBaseQty = originalItems
          .filter((o) => o.product_id === item.productId)
          .reduce((sum, o) => sum + (o.base_quantity ?? (o.quantity * (o.conversion_factor || 1))), 0);

        const prevReturnedBaseQty = prevReturnedItems
          .filter((p) => p.product_id === item.productId)
          .reduce((sum, p) => sum + (p.base_quantity ?? (p.quantity * (p.conversion_factor || 1))), 0);

        const maxAllowedBaseQty = Math.max(0, origBaseQty - prevReturnedBaseQty);
        const requestedBaseQty = item.quantity * factor;

        if (requestedBaseQty > maxAllowedBaseQty + 0.0001) {
          const maxInCurrentUnit = (maxAllowedBaseQty / factor).toFixed(2);
          throw new Error(
            `الكمية المطلوبة للإرجاع (${item.quantity}) تتجاوز الكمية المتاحة للإرجاع المتبقية من الفاتورة الأصلية (${maxInCurrentUnit}).`
          );
        }
      }
    }

 // Returns support the same optional discounts (amount/% on item or invoice)
 // and optional tax as sales invoices; free-of-charge = 100% discount.
 const enableTaxSetting = params.enableTax === true;
 const defaultVat = params.vatRate || 0;
 let subtotal = 0;
 let lineDiscTotal = 0;
 let taxAmount = 0;

 for (const it of params.items) {
 const lineGross = roundMoney(it.quantity * it.unitPrice);
 const lineDisc = roundMoney(Math.min(lineGross, Math.max(0, it.discountAmount || 0)));
 const taxable = roundMoney(lineGross - lineDisc);
 const rate = enableTaxSetting
 ? it.taxRate !== undefined && it.taxRate > 0
 ? it.taxRate
 : defaultVat
 : 0;
 subtotal += lineGross;
 lineDiscTotal += lineDisc;
 taxAmount += roundMoney((taxable * rate) / 100);
 }

 const globalDisc =
 params.discountPercent !== undefined && params.discountPercent > 0
 ? roundMoney(((subtotal - lineDiscTotal) * params.discountPercent) / 100)
 : roundMoney(params.discountAmount || 0);
 const netReturn = roundMoney(Math.max(0, subtotal - lineDiscTotal - globalDisc));
 const total = roundMoney(netReturn + taxAmount);
 const cashRefund = refundType ==='cash'? total : 0;
 const creditRefund = refundType ==='credit'? total : 0;

 const returnDoc: SalesReturn = {
 id: returnId,
 org_id: params.orgId,
 branch_id: params.branchId,
 warehouse_id: params.warehouseId,
 original_invoice_id: params.originalInvoiceId,
 shift_id: params.shiftId,
 return_number: returnNumber,
 return_date: now,
 customer_id: params.customerId,
 total,
 refunded_amount: cashRefund,
 discount_amount: roundMoney(lineDiscTotal + globalDisc),
 tax_amount: taxAmount,
 treasury_id: params.treasuryId,
 reason: params.reason,
 created_by: params.userId,
 created_at: now,
 sync_status:'pending',
 };

 await db.transaction(
'rw',
 [
      db.sales_returns,
      db.sales_invoice_items,
      db.stock_levels,
      db.inventory_transactions,
      db.product_batches,
      db.product_units,
      db.products,
      db.units,
      db.app_settings,
      db.treasuries,
      db.contacts,
      db.contact_transactions,
      db.cashier_shifts,
      db.sync_queue,
    ],
    async () => {
      await db.sales_returns.add(returnDoc);
      await SyncQueueManager.enqueue('sales_returns', returnId, 'insert', returnDoc);

      // Save return line items
      const returnItemsToInsert: SalesInvoiceItem[] = params.items.map((item) => {
        const lineGross = roundMoney(item.quantity * item.unitPrice);
        const lineDisc = roundMoney(Math.min(lineGross, Math.max(0, item.discountAmount || 0)));
        const lineTotal = roundMoney(lineGross - lineDisc);
        return {
          id: uuidv4(),
          invoice_id: returnId,
          product_id: item.productId,
          batch_id: item.batchId,
          unit_id: item.unitId,
          conversion_factor: item.conversionFactor,
          conversion_version: item.conversionVersion ?? 2,
          quantity: item.quantity,
          base_quantity: toBaseQty(item.quantity, item.conversionFactor),
          unit_price: item.unitPrice,
          unit_cost: item.unitCost,
          discount_amount: lineDisc,
          tax_rate: item.taxRate || 0,
          tax_amount: 0,
          total: lineTotal,
        };
      });

      await db.sales_invoice_items.bulkAdd(returnItemsToInsert);
      for (const rItem of returnItemsToInsert) {
        await SyncQueueManager.enqueue('sales_invoice_items', rItem.id, 'insert', rItem);
      }

      // 1. Return stock to warehouse (restocking specific batch if provided)
      for (const item of params.items) {
        await InventoryRepository.recordStockMovement({
          orgId: params.orgId,
          warehouseId: params.warehouseId,
          productId: item.productId,
          batchId: item.batchId,
          batchNumber: item.batchNumber,
          transactionType: 'sale_return',
          quantity: item.quantity,
          unitId: item.unitId,
          conversionFactor: item.conversionFactor,
          unitCost: item.unitCost,
          referenceType: 'sale_invoice',
          referenceId: returnId,
          userId: params.userId,
        });
      }

 // 2. Refund either from treasury (cash) or as store credit for the customer
 if (cashRefund > 0) {
 await TreasuryRepository.adjustBalance(params.treasuryId, -cashRefund);
 } else if (creditRefund > 0 && params.customerId) {
 await ContactsRepository.adjustBalance({
 orgId: params.orgId,
 contactId: params.customerId,
 referenceType:'sale_return',
 referenceId: returnId,
 debit: 0,
 credit: creditRefund,
 notes:`رصيد مرتجع مبيعات رقم ${returnNumber}`,
 });
 }

 // 3. Update shift
 if (cashRefund > 0 && params.shiftId) {
 const shift = await db.cashier_shifts.get(params.shiftId);
 if (shift && shift.status ==='open') {
 const updatedShift: CashierShift = {
 ...shift,
 total_returns_cash: shift.total_returns_cash + total,
 expected_closing_balance: shift.expected_closing_balance - total,
 sync_status:'pending',
 };
 await db.cashier_shifts.put(updatedShift);
 await SyncQueueManager.enqueue('cashier_shifts', shift.id,'update', updatedShift);
 }
 }
 }
 );

 // 4. Post double-entry journal entry for the return
 try {
 await AccountingRepository.postSalesReturn({
 orgId: params.orgId,
 branchId: params.branchId,
 returnId,
 returnNumber,
 date: now,
 netReturn,
 taxAmount,
 refundedAmount: cashRefund,
 creditAmount: creditRefund,
 cogs: roundMoney(params.items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0)),
 treasuryId: params.treasuryId,
 userId: params.userId,
 });
 } catch (accountingError) {
 console.warn('[Accounting] Failed to post sales return:', accountingError);
 }

 return returnDoc;
 }

 /**
 * Delete / Cancel a sales invoice and revert its stock & financial movements (Soft delete)
 */
 public static async deleteSalesInvoice(params: {
 invoiceId: string;
 userId: string;
 reason?: string;
 }): Promise<SalesInvoice> {
    const invoice = await db.sales_invoices.get(params.invoiceId);
    if (!invoice) throw new Error('فاتورة المبيعات غير موجودة');
    if (invoice.is_deleted || invoice.status === 'cancelled') {
      throw new Error('تم حذف أو إلغاء هذه الفاتورة مسبقاً');
    }

    const existingReturns = await db.sales_returns
      .where('original_invoice_id')
      .equals(params.invoiceId)
      .toArray();
    if (existingReturns.length > 0) {
      throw new Error('لا يمكن حذف أو إلغاء فاتورة مبيعات توجد لها مرتجعات مسجلة مسبقاً.');
    }

 const now = new Date().toISOString();
 const items = await db.sales_invoice_items.where('invoice_id').equals(params.invoiceId).toArray();

 const updatedInvoice: SalesInvoice = {
 ...invoice,
 status:'cancelled',
 is_deleted: true,
 deleted_at: now,
 deleted_by: params.userId,
 delete_reason: params.reason ||'حذف الفاتورة',
 updated_at: now,
 sync_status:'pending',
 };

 await db.transaction(
'rw',
 [
 db.sales_invoices,
 db.stock_levels,
 db.inventory_transactions,
 db.product_batches,
 db.product_units,
 db.products,
 db.units,
 db.app_settings,
 db.treasuries,
 db.contacts,
 db.contact_transactions,
 db.cashier_shifts,
 db.sync_queue,
 ],
 async () => {
 // 1. Mark invoice deleted
 await db.sales_invoices.put(updatedInvoice);
 await SyncQueueManager.enqueue('sales_invoices', invoice.id,'update', updatedInvoice);

 // 2. Return quantities to stock
 for (const item of items) {
 await InventoryRepository.recordStockMovement({
 orgId: invoice.org_id,
 warehouseId: invoice.warehouse_id,
 productId: item.product_id,
 batchId: item.batch_id,
 transactionType:'adjustment_in',
 quantity: item.quantity,
 unitId: item.unit_id,
 conversionFactor: item.conversion_factor,
 unitCost: item.unit_cost,
 referenceType:'sale_invoice',
 referenceId: invoice.id,
 userId: params.userId,
 notes:`استرجاع مخزون بعد إلغاء فاتورة #${invoice.invoice_number}`,
 });
 }

 // 3. Revert payment from treasury
 const cashPaid = invoice.cash_amount || (invoice.payment_type ==='cash'? invoice.paid_amount : 0);
 if (cashPaid > 0 && invoice.treasury_id) {
 await TreasuryRepository.adjustBalance(invoice.treasury_id, -cashPaid);
 }

 // 4. Revert customer debt and remove linked transactions
 if (invoice.customer_id) {
   const linkedTxs = await db.contact_transactions
     .where('reference_id')
     .equals(invoice.id)
     .toArray();
   for (const tx of linkedTxs) {
     await db.contact_transactions.delete(tx.id);
     await SyncQueueManager.enqueue('contact_transactions', tx.id, 'delete', { id: tx.id });
   }

   if (invoice.remaining_amount > 0) {
     await ContactsRepository.adjustBalance({
       orgId: invoice.org_id,
       contactId: invoice.customer_id,
       referenceType: 'sale_invoice',
       referenceId: invoice.id,
       debit: 0,
       credit: invoice.remaining_amount,
       notes: `إلغاء مديونية فاتورة مبيعات #${invoice.invoice_number}`,
     });
   }
 }

 // 5. Update cashier shift running totals if attached to open shift
 if (invoice.shift_id) {
 const shift = await db.cashier_shifts.get(invoice.shift_id);
 if (shift && shift.status ==='open') {
 const shiftCash = invoice.cash_amount || (invoice.payment_type ==='cash'? invoice.paid_amount : 0);
 const shiftCard = invoice.card_amount || (invoice.payment_type ==='card'? invoice.paid_amount : 0);
 const updatedShift: CashierShift = {
 ...shift,
 total_sales_cash: Math.max(0, shift.total_sales_cash - shiftCash),
 total_sales_card: Math.max(0, shift.total_sales_card - shiftCard),
 total_sales_credit: Math.max(0, shift.total_sales_credit - (invoice.remaining_amount || 0)),
 expected_closing_balance: Math.max(0, shift.expected_closing_balance - shiftCash),
 sync_status:'pending',
 };
 await db.cashier_shifts.put(updatedShift);
 await SyncQueueManager.enqueue('cashier_shifts', shift.id,'update', updatedShift);
 }
 }
 }
 );

 // 6. Reverse the invoice journal entry
 try {
 await AccountingRepository.reverseDocument(
 invoice.org_id,
'sale_invoice',
 invoice.id,
 params.reason ||'إلغاء فاتورة مبيعات',
 params.userId
 );
 } catch (accountingError) {
 console.warn('[Accounting] Failed to reverse sales invoice:', accountingError);
 }

 return updatedInvoice;
 }

 /**
 * Update / Edit a sales invoice with inventory & treasury reconciliation
 */
 public static async updateSalesInvoice(params: {
 invoiceId: string;
 userId: string;
 customerId?: string | null;
 items?: {
 productId: string;
 batchId?: string | null;
 unitId: string;
 conversionFactor: number;
 conversionVersion?: 1 | 2;
 quantity: number;
 unitPrice: number;
 unitCost: number;
 discountAmount: number;
 taxRate: number;
 }[];
 discountAmount?: number;
 paymentType?: InvoicePaymentType;
 cashAmount?: number;
 cardAmount?: number;
 shippingFee?: number;
 notes?: string;
 }): Promise<SalesInvoice> {
 const existing = await db.sales_invoices.get(params.invoiceId);
 if (!existing) throw new Error('فاتورة المبيعات غير موجودة');
 const editor = await db.users.get(params.userId);
 if (!editor || editor.org_id !== existing.org_id || !editor.is_active) {
 throw new Error('لا تملك صلاحية تعديل فاتورة خارج منشأتك أو بحساب غير نشط.');
 }
 if (!['owner', 'admin', 'manager', 'accountant'].includes(editor.role)) {
 throw new Error('صلاحية تعديل فواتير المبيعات غير متاحة لدور المستخدم الحالي.');
 }
 if (editor.branch_id && editor.branch_id !== existing.branch_id && !['owner', 'admin'].includes(editor.role)) {
 throw new Error('لا يمكنك تعديل فاتورة تابعة لفرع آخر.');
 }
 const targetCustomerId = params.customerId !== undefined ? params.customerId : existing.customer_id;
 if (targetCustomerId) {
 const customer = await db.contacts.get(targetCustomerId);
 if (!customer || customer.org_id !== existing.org_id || !customer.is_active || !['customer', 'both'].includes(customer.type)) {
 throw new Error('العميل المحدد غير صالح أو لا يتبع المنشأة الحالية.');
 }
 }
 if (params.items && params.items.length === 0) throw new Error('لا يمكن حفظ فاتورة مبيعات بدون بنود.');
 if (params.items?.length) {
 if (params.items.some((line) => !Number.isFinite(line.quantity) || line.quantity <= 0 || !Number.isFinite(line.conversionFactor) || line.conversionFactor <= 0 || !Number.isFinite(line.unitPrice) || line.unitPrice < 0 || !Number.isFinite(line.unitCost) || line.unitCost < 0 || !Number.isFinite(line.discountAmount) || line.discountAmount < 0 || !Number.isFinite(line.taxRate) || line.taxRate < 0 || line.taxRate > 100 || line.discountAmount > line.quantity * line.unitPrice)) {
 throw new Error('توجد كمية أو معامل تحويل أو سعر أو خصم أو ضريبة غير صالحة في بنود الفاتورة.');
 }
 const productIds = [...new Set(params.items.map((line) => line.productId))];
 const products = await db.products.where('id').anyOf(productIds).toArray();
 if (products.length !== productIds.length || products.some((product) => product.org_id !== existing.org_id || !product.is_active)) {
 throw new Error('توجد أصناف غير موجودة أو غير نشطة أو لا تتبع المنشأة الحالية.');
 }
 const unitIds = [...new Set(params.items.map((line) => line.unitId))];
 const units = await db.units.where('id').anyOf(unitIds).toArray();
 if (units.length !== unitIds.length || units.some((unit) => unit.org_id !== existing.org_id)) {
 throw new Error('توجد وحدات قياس غير صالحة أو لا تتبع المنشأة الحالية.');
 }
 }
 if (existing.is_deleted || existing.status ==='cancelled') {
 throw new Error('لا يمكن تعديل فاتورة ملغاة أو محذوفة');
 }

 const existingReturns = await db.sales_returns
 .where('original_invoice_id')
 .equals(params.invoiceId)
 .toArray();
 if (existingReturns.length > 0) {
 throw new Error('لا يمكن تعديل فاتورة مبيعات توجد لها مرتجعات مسجلة مسبقاً. يرجى معالجة المرتجع أو إلغاؤه أولاً.');
 }

 const now = new Date().toISOString();
 const oldItems = await db.sales_invoice_items.where('invoice_id').equals(params.invoiceId).toArray();

 let newItemsToSave: SalesInvoiceItem[] = oldItems;
 let subtotal = existing.subtotal;
 let totalDiscount = params.discountAmount !== undefined ? params.discountAmount : existing.discount_amount;
 let totalTax = existing.tax_amount;
 let finalTotal = existing.total;

 if (params.items && params.items.length > 0) {
 let calcSub = 0;
 let calcItemDisc = 0;
 let calcTax = 0;

  newItemsToSave = params.items.map((line) => {
    const lineGross = roundMoney(line.quantity * line.unitPrice);
    const discount = roundMoney(line.discountAmount || 0);
    const taxable = roundMoney(lineGross - discount);
    const taxRate = line.taxRate || 0;
    const taxAmount = roundMoney((taxable * taxRate) / 100);
    const lineTotal = roundMoney(taxable + taxAmount);

    calcSub += lineGross;
    calcItemDisc += discount;
    calcTax += taxAmount;

    return {
      id: uuidv4(),
      invoice_id: existing.id,
      product_id: line.productId,
      batch_id: line.batchId || null,
      unit_id: line.unitId,
      conversion_factor: line.conversionFactor,
      conversion_version: line.conversionVersion ?? 2,
      quantity: line.quantity,
      base_quantity: toBaseQty(line.quantity, line.conversionFactor),
      unit_price: line.unitPrice,
      unit_cost: line.unitCost,
      discount_amount: discount,
      tax_rate: taxRate,
      tax_amount: taxAmount,
      total: lineTotal,
    };
  });

 subtotal = roundMoney(calcSub);
 const overallDiscount = params.discountAmount !== undefined ? roundMoney(params.discountAmount) : 0;
 totalDiscount = roundMoney(calcItemDisc + overallDiscount);
 totalTax = roundMoney(calcTax);
 finalTotal = roundMoney(Math.max(0, subtotal - totalDiscount + totalTax));
 }

 if (!Number.isFinite(totalDiscount) || totalDiscount < 0 || totalDiscount > subtotal) {
 throw new Error('إجمالي الخصم غير صالح أو يتجاوز صافي قيمة البنود قبل الضريبة.');
 }
 if (params.discountAmount !== undefined && (!Number.isFinite(params.discountAmount) || params.discountAmount < 0)) throw new Error('قيمة خصم المبيعات غير صالحة.');
 const payType = params.paymentType || existing.payment_type;
 let cashPaid = 0;
 let cardPaid = 0;

 // Shipping: carry the existing charge unless a new value is provided.
 const shipping = params.shippingFee !== undefined ? roundMoney(params.shippingFee) : existing.shipping_fee || 0;
 if (!Number.isFinite(shipping) || shipping < 0) throw new Error('رسوم الشحن غير صالحة.');
 if (params.items && params.items.length > 0) {
 // Item totals above exclude shipping -> add it on top.
 finalTotal = roundMoney(finalTotal + shipping);
 } else {
 // Recalculate from persisted subtotal/discount/tax; do not silently ignore a
 // header discount change when the caller edits only payment or notes.
 finalTotal = roundMoney(Math.max(0, subtotal - totalDiscount + totalTax + shipping));
 }

 if (payType ==='cash') {
 cashPaid = finalTotal;
 } else if (payType ==='card') {
 cardPaid = finalTotal;
 } else if (payType ==='split') {
 cashPaid = params.cashAmount !== undefined ? roundMoney(params.cashAmount) : existing.cash_amount;
 cardPaid = params.cardAmount !== undefined ? roundMoney(params.cardAmount) : existing.card_amount;
 }

 const totalPaid = roundMoney(cashPaid + cardPaid);
 if (!Number.isFinite(totalPaid) || cashPaid < 0 || cardPaid < 0 || totalPaid > finalTotal + 0.005) {
 throw new Error('المبالغ النقدية أو البنكية تتجاوز إجمالي الفاتورة أو تحتوي على قيمة غير صالحة.');
 }
 if (payType === 'split' && (totalPaid <= 0 || totalPaid >= finalTotal)) {
 throw new Error('السداد المختلط يجب أن يكون أكبر من صفر وأقل من إجمالي الفاتورة.');
 }
 if (cashPaid > 0 && !existing.treasury_id) {
 throw new Error('لا يمكن تعديل الفاتورة إلى سداد نقدي دون خزينة مرتبطة بها.');
 }
 const remainingAmount = roundMoney(Math.max(0, finalTotal - totalPaid));
 if (remainingAmount > 0 && !targetCustomerId) throw new Error('لا يمكن ترك رصيد آجل دون تحديد عميل مسؤول عن المديونية.');

 const updatedInvoice: SalesInvoice = {
 ...existing,
 customer_id: targetCustomerId || null,
 subtotal: roundMoney(subtotal),
 discount_amount: roundMoney(totalDiscount),
 tax_amount: roundMoney(totalTax),
 shipping_fee: shipping,
 total: finalTotal,
 paid_amount: totalPaid,
 remaining_amount: remainingAmount,
 payment_type: payType,
 cash_amount: cashPaid,
 card_amount: cardPaid,
 notes: params.notes !== undefined ? params.notes : existing.notes,
 updated_at: now,
 sync_status:'pending',
 };

 await db.transaction(
'rw',
 [
 db.sales_invoices,
 db.sales_invoice_items,
 db.stock_levels,
 db.inventory_transactions,
 db.product_batches,
 db.product_units,
 db.products,
 db.units,
 db.app_settings,
 db.treasuries,
 db.contacts,
 db.contact_transactions,
 db.cashier_shifts,
 db.sync_queue,
 ],
 async () => {
 // 1. Stock adjustments if items changed
 if (params.items && params.items.length > 0) {
 for (const oldIt of oldItems) {
 await InventoryRepository.recordStockMovement({
 orgId: existing.org_id,
 warehouseId: existing.warehouse_id,
 productId: oldIt.product_id,
 batchId: oldIt.batch_id,
 transactionType:'adjustment_in',
 quantity: oldIt.quantity,
 unitId: oldIt.unit_id,
 conversionFactor: oldIt.conversion_factor,
 unitCost: oldIt.unit_cost,
 referenceType:'sale_invoice',
 referenceId: existing.id,
 userId: params.userId,
 notes:`إرجاع المخزون لتعديل فاتورة #${existing.invoice_number}`,
 });
 }

 for (const newIt of newItemsToSave) {
 await InventoryRepository.recordStockMovement({
 orgId: existing.org_id,
 warehouseId: existing.warehouse_id,
 productId: newIt.product_id,
 batchId: newIt.batch_id,
 transactionType:'sale',
 quantity: newIt.quantity,
 unitId: newIt.unit_id,
 conversionFactor: newIt.conversion_factor,
 unitCost: newIt.unit_cost,
 referenceType:'sale_invoice',
 referenceId: existing.id,
 userId: params.userId,
 notes:`صرف كميات معدلة لفاتورة #${existing.invoice_number}`,
 });
 }

 for (const oldIt of oldItems) {
 await SyncQueueManager.enqueue('sales_invoice_items', oldIt.id,'delete', { id: oldIt.id });
 }
 await db.sales_invoice_items.where('invoice_id').equals(existing.id).delete();
 await db.sales_invoice_items.bulkAdd(newItemsToSave);
 for (const item of newItemsToSave) {
 await SyncQueueManager.enqueue('sales_invoice_items', item.id,'insert', item);
 }
 }

 // 2. Adjust treasury
 const oldCash = existing.cash_amount || (existing.payment_type ==='cash'? existing.paid_amount : 0);
 const cashDiff = cashPaid - oldCash;
 if (cashDiff !== 0 && existing.treasury_id) {
 await TreasuryRepository.adjustBalance(existing.treasury_id, cashDiff);
 }

 // 3. Reverse the old customer's receivable, then apply the edited receivable
 // to the selected customer. This also handles changing the customer on edit.
 const oldRemaining = existing.remaining_amount || 0;
 const remainingDiff = remainingAmount - oldRemaining;
 if (existing.customer_id && oldRemaining > 0) {
 await ContactsRepository.adjustBalance({
 orgId: existing.org_id, contactId: existing.customer_id, referenceType:'sale_invoice',
 referenceId: existing.id, debit: 0, credit: oldRemaining,
 notes:`عكس مديونية العميل السابقة عند تعديل فاتورة #${existing.invoice_number}`,
 });
 }
 if (targetCustomerId && remainingAmount > 0) {
 await ContactsRepository.adjustBalance({
 orgId: existing.org_id, contactId: targetCustomerId, referenceType:'sale_invoice',
 referenceId: existing.id, debit: remainingAmount, credit: 0,
 notes:`مديونية العميل بعد تعديل فاتورة #${existing.invoice_number}`,
 });
 }

 // 4. Adjust cashier shift if shift is open
 if (existing.shift_id) {
 const shift = await db.cashier_shifts.get(existing.shift_id);
 if (shift && shift.status ==='open') {
 const oldCard = existing.card_amount || (existing.payment_type ==='card'? existing.paid_amount : 0);
 const cardDiff = cardPaid - oldCard;
 const updatedShift: CashierShift = {
 ...shift,
 total_sales_cash: Math.max(0, shift.total_sales_cash + cashDiff),
 total_sales_card: Math.max(0, shift.total_sales_card + cardDiff),
 total_sales_credit: Math.max(0, shift.total_sales_credit + remainingDiff),
 expected_closing_balance: Math.max(0, shift.expected_closing_balance + cashDiff),
 sync_status:'pending',
 };
 await db.cashier_shifts.put(updatedShift);
 await SyncQueueManager.enqueue('cashier_shifts', shift.id,'update', updatedShift);
 }
 }

 // 5. Save updated invoice
 await db.sales_invoices.put(updatedInvoice);
 await SyncQueueManager.enqueue('sales_invoices', existing.id,'update', updatedInvoice);
 }
 );

 // 6. Reverse the previous journal entry and post the updated figures
 try {
 await AccountingRepository.reverseDocument(
 existing.org_id,
'sale_invoice',
 existing.id,
`تعديل فاتورة مبيعات #${existing.invoice_number}`,
 params.userId
 );
 await AccountingRepository.postSalesInvoice({
 orgId: existing.org_id,
 branchId: existing.branch_id,
 invoiceId: existing.id,
 invoiceNumber: existing.invoice_number,
 date: now,
 netRevenue: roundMoney(Math.max(0, subtotal - totalDiscount)),
 taxAmount: totalTax,
 shipping: shipping,
 cashPaid,
 cardPaid,
 creditAmount: remainingAmount,
 cogs: roundMoney(newItemsToSave.reduce((sum, item) => sum + item.quantity * item.unit_cost, 0)),
 treasuryId: existing.treasury_id,
 userId: params.userId,
 }, true);
 } catch (accountingError) {
 console.warn('[Accounting] Failed to re-post sales invoice:', accountingError);
 }

 return updatedInvoice;
 }

 // ==========================================
 // QUERIES
 // ==========================================

 /**
 * Get all sales invoices for an organization (newest first, filtered by active/deleted)
 */
 public static async getSalesInvoices(
   orgId: string,
   options?: { branchId?: string; includeDeleted?: boolean }
 ): Promise<SalesInvoice[]> {
   if (typeof window !== 'undefined' && navigator.onLine) {
     try {
       const { data: cloudInvoices } = await supabase
         .from('sales_invoices')
         .select('*')
         .eq('org_id', orgId);

       if (Array.isArray(cloudInvoices)) {
         const cloudIds = new Set(cloudInvoices.map((inv) => inv.id));
         const localInvoices = await db.sales_invoices.where('org_id').equals(orgId).toArray();
         const protectedLocalIds = new Set(
           localInvoices
             .filter((li) => SyncQueueManager.isProtectedLocalStatus(li.sync_status))
             .map((li) => li.id)
         );

         for (const li of localInvoices) {
           if (!cloudIds.has(li.id) && !protectedLocalIds.has(li.id)) {
             await db.sales_invoices.delete(li.id);
             await db.sales_invoice_items.where('invoice_id').equals(li.id).delete();
           }
         }

         const toPut = cloudInvoices
           .filter((ci) => !protectedLocalIds.has(ci.id))
           .map((ci) => ({ ...ci, sync_status: 'synced' as const }));
         if (toPut.length > 0) {
           await db.sales_invoices.bulkPut(toPut);
         }
       }
     } catch (e) {
       console.warn('[SalesRepository] Cloud sync notice:', e);
     }
   }

   let list = await db.sales_invoices
     .where('org_id')
     .equals(orgId)
     .reverse()
     .sortBy('created_at');

   // Filter out empty ghost/draft invoices with total 0 and no valid invoice number
   list = list.filter((inv) => (inv.total && inv.total > 0) || (inv.invoice_number && inv.invoice_number.trim().length > 0));

   if (options?.branchId) {
     list = list.filter((inv) => inv.branch_id === options.branchId);
   }
   if (!options?.includeDeleted) {
     list = list.filter((inv) => !inv.is_deleted && inv.status !== 'cancelled');
   }
   return list;
 }

 /**
 * Get deleted sales invoices (أرشيف المحذوفات)
 */
 public static async getDeletedSalesInvoices(orgId: string, branchId?: string): Promise<SalesInvoice[]> {
 let list = await db.sales_invoices.where('org_id').equals(orgId).reverse().sortBy('created_at');
 list = list.filter((inv) => inv.is_deleted === true || inv.status ==='cancelled');
 if (branchId) {
 list = list.filter((inv) => inv.branch_id === branchId);
 }
 return list;
 }

 /**
 * Get the line items of a sales invoice
 */
 public static async getSalesInvoiceItems(invoiceId: string): Promise<SalesInvoiceItem[]> {
 return await db.sales_invoice_items.where('invoice_id').equals(invoiceId).toArray();
 }

 /**
 * Get all sales returns for an organization (newest first)
 */
 public static async getSalesReturns(orgId: string): Promise<SalesReturn[]> {
 return await db.sales_returns
 .where('org_id')
 .equals(orgId)
 .reverse()
 .sortBy('created_at');
 }

  /**
   * Get cashier shifts for a branch or organization (newest first, reconciled with cloud)
   */
  public static async getShifts(branchId?: string, orgId?: string): Promise<CashierShift[]> {
    if (typeof window !== 'undefined' && navigator.onLine && orgId) {
      try {
        const { data: cloudShifts } = await supabase
          .from('cashier_shifts')
          .select('*')
          .eq('org_id', orgId);

        if (Array.isArray(cloudShifts)) {
          const cloudIds = new Set(cloudShifts.map((s) => s.id));
          const localShifts = await db.cashier_shifts.where('org_id').equals(orgId).toArray();
          const protectedLocalIds = new Set(
            localShifts
              .filter((ls) => SyncQueueManager.isProtectedLocalStatus(ls.sync_status))
              .map((ls) => ls.id)
          );

          for (const ls of localShifts) {
            if (!cloudIds.has(ls.id) && !protectedLocalIds.has(ls.id)) {
              await db.cashier_shifts.delete(ls.id);
            }
          }

          const toPut = cloudShifts
            .filter((cs) => !protectedLocalIds.has(cs.id))
            .map((cs) => ({ ...cs, sync_status: 'synced' as const }));
          if (toPut.length > 0) {
            await db.cashier_shifts.bulkPut(toPut);
          }
        }
      } catch (e) {
        console.warn('[SalesRepository] Cloud shifts sync notice:', e);
      }
    }

    if (branchId) {
      return await db.cashier_shifts
        .where('branch_id')
        .equals(branchId)
        .and((s) => !orgId || s.org_id === orgId)
        .reverse()
        .sortBy('opened_at');
    }
    if (orgId) {
      return await db.cashier_shifts
        .where('org_id')
        .equals(orgId)
        .reverse()
        .sortBy('opened_at');
    }
    return await db.cashier_shifts.reverse().sortBy('opened_at');
  }
}