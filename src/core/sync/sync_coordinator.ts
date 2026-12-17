import Dexie from 'dexie';
import { db } from '@/core/db/app_database';
import { supabase, isSupabaseConfigured } from '@/core/supabase/supabase_client';
import { networkListener } from './network_listener';
import { SyncQueueManager } from './sync_queue_manager';
import { PullSyncService } from './pull_sync_service';
import { syncTelemetry } from './sync_telemetry';
import { AuthRepository } from '@/modules/auth/auth_repository';
import type { SyncQueueItem } from '@/types';

/**
 * ترتيب أولوية المزامنة لضمان حفظ الجداول الرئيسية قبل الجداول التابعة (لتفادي أخطاء Foreign Key)
 */
const TABLE_SYNC_ORDER: Record<string, number> = {
	app_settings: 0,
	product_types: 1,
	organizations: 2,
	branches: 3,
	departments: 4,
	users: 5,
	warehouses: 6,
	treasuries: 7,
	units: 8,
	product_categories: 9,
	product_brands: 10,
	products: 11,
	product_units: 12,
	product_batches: 13,
	stock_levels: 14,
	stock_transfers: 15,
	stock_transfer_items: 16,
	inventory_transactions: 17,
	contacts: 18,
	contact_transactions: 19,
	expense_categories: 20,
	expenses: 21,
	financial_vouchers: 22,
	accounts: 23,
	journal_entries: 24,
	journal_entry_lines: 25,
	cashier_shifts: 26,
	sales_invoices: 27,
	sales_invoice_items: 28,
	sales_returns: 29,
	purchase_invoices: 30,
	purchase_invoice_items: 31,
	purchase_returns: 32,
	stocktake_sessions: 33,
	stocktake_items: 34,
	employee_attendance: 35,
	salary_statements: 36,
	employee_leaves: 37,
	employee_advances: 38,
	employee_documents: 39,
	activity_logs: 40,
	customer_groups: 41,
	sales_reps: 42,
	crm_leads: 43,
	delivery_agents: 44,
	delivery_orders: 45,
	prescriptions: 46,
	quotations: 47,
	quotation_items: 48,
	purchase_orders: 49,
	purchase_order_items: 50,
	product_serials: 51,
	maintenance_tickets: 52,
	maintenance_ticket_items: 53,
	digital_wallet_transactions: 54,
	installment_plans: 55,
	installment_schedules: 56,
	guarantors: 57,
	owner_loans: 58
};

/**
 * مسارات مزامنة العدّادات الحساسة: تحوّل عملية`delta`إلى استدعاء RPC
 * سيرفرية ذرّية بدل رفع القيمة المطلقة (يمنع فقدان التحديث والبيع الزائد).
 */
interface DeltaRoute {
	rpc: string;
	toArgs: (
		id: string,
		delta: Record<string, number | boolean>,
		meta: Record<string, string | boolean>
	) => Record<string, unknown>;
}
const DELTA_ROUTES: Record<string, DeltaRoute> = {
	stock_levels: {
		rpc: 'falcon_adjust_stock',
		toArgs: (_id, delta, meta) => ({
			p_warehouse_id: meta.warehouse_id,
			p_product_id: meta.product_id,
			p_delta_quantity: (delta.quantity as number) ?? 0,
			p_delta_reserved: (delta.reserved_quantity as number) ?? 0,
			p_allow_negative: delta.allow_negative === true
		})
	},
	product_batches: {
		rpc: 'falcon_adjust_batch',
		toArgs: (id, delta) => ({
			p_batch_id: id,
			p_delta_current_quantity: (delta.current_quantity as number) ?? 0,
			p_allow_negative: delta.allow_negative === true
		})
	},
	treasuries: {
		rpc: 'falcon_adjust_treasury',
		toArgs: (id, delta) => ({
			p_treasury_id: id,
			p_delta_balance: (delta.current_balance as number) ?? 0
		})
	},
	contacts: {
		rpc: 'falcon_adjust_contact',
		toArgs: (id, delta) => ({
			p_contact_id: id,
			p_delta_balance: (delta.current_balance as number) ?? 0
		})
	},
	// cashier_shifts تُزامَن بقيم مطلقة عبر عملية update (العدادات جزء من الصف)،
	// ولا تحتاج مسار delta: الدelta كانت مكررة وتعتمد على دالة سحابية معطوبة.
	accounts: {
		rpc: 'falcon_adjust_account',
		toArgs: (id, delta) => ({
			p_account_id: id,
			p_delta_balance: (delta.current_balance as number) ?? 0
		})
	}
};

/**
 * قائمة أعمدة كل جدول مسموح برفعها إلى Supabase (يعكس مخطط السحابة 100%).
 * تمنع أخطاء PostgREST (PGRST204) نتيجة أعمدة محلية فقط.
 */
const CLOUD_COLUMN_MAP: Record<string, Set<string>> = {
	organizations: new Set([
		'id',
		'name',
		'legal_name',
		'activity_type',
		'tax_number',
		'commercial_reg_no',
		'currency',
		'phone',
		'email',
		'address',
		'logo_url',
		'brand_primary_color',
		'brand_accent_color',
		'created_at',
		'updated_at'
	]),
	branches: new Set([
		'id',
		'org_id',
		'code',
		'name',
		'phone',
		'address',
		'is_main',
		'is_active',
		'created_at',
		'updated_at'
	]),
	users: new Set([
		'id',
		'org_id',
		'branch_id',
		'username',
		'full_name',
		'email',
		'phone',
		'role',
		'pin_code_hash',
		'department_id',
		'job_title',
		'hire_date',
		'annual_leave_days',
		'basic_salary',
		'salary_cycle',
		'deductions',
		'allowances',
		'permissions',
		'is_active',
		'created_at',
		'updated_at'
	]),
	app_settings: new Set(['id', 'org_id', 'value', 'description', 'updated_at']),
	warehouses: new Set([
		'id',
		'org_id',
		'branch_id',
		'code',
		'name',
		'location',
		'is_main',
		'is_active',
		'created_at',
		'updated_at'
	]),
	units: new Set(['id', 'org_id', 'name', 'symbol', 'is_active', 'created_at', 'updated_at']),
	product_categories: new Set([
		'id',
		'org_id',
		'parent_id',
		'code',
		'name',
		'description',
		'is_active',
		'created_at',
		'updated_at'
	]),
	product_brands: new Set(['id', 'org_id', 'name', 'created_at', 'updated_at']),
	products: new Set([
		'id',
		'org_id',
		'sku',
		'name',
		'category_id',
		'brand_id',
		'item_type',
		'base_unit_id',
		'purchase_price',
		'sale_price',
		'wholesale_price',
		'min_sale_price',
		'tax_rate',
		'is_tax_inclusive',
		'tracks_batch',
		'tracks_expiry',
		'min_stock_alert',
		'max_stock_limit',
		'description',
		'image_url',
		'is_active',
		'created_at',
		'updated_at',
		'measurement_type',
		'has_levels',
		'scale_code'
	]),
	product_units: new Set([
		'id',
		'org_id',
		'product_id',
		'unit_id',
		'conversion_factor',
		'barcode',
		'purchase_price',
		'sale_price',
		'wholesale_price',
		'is_default_sale',
		'is_default_purchase',
		'created_at',
		'updated_at',
		'unit_name',
		'level_order',
		'available_quantity'
	]),
	product_batches: new Set([
		'id',
		'org_id',
		'product_id',
		'warehouse_id',
		'batch_number',
		'expiry_date',
		'initial_quantity',
		'current_quantity',
		'purchase_price',
		'created_at',
		'updated_at',
		'unit_id',
		'unit_name',
		'level_quantity'
	]),
	stock_levels: new Set([
		'id',
		'org_id',
		'warehouse_id',
		'product_id',
		'quantity',
		'reserved_quantity',
		'available_quantity',
		'updated_at'
	]),
	inventory_transactions: new Set([
		'id',
		'org_id',
		'warehouse_id',
		'product_id',
		'batch_id',
		'transaction_type',
		'reference_type',
		'reference_id',
		'quantity',
		'unit_id',
		'unit_conversion_factor',
		'base_quantity',
		'unit_cost',
		'total_cost',
		'balance_after',
		'notes',
		'created_by',
		'created_at',
		'product_name',
		'unit_name',
		'level_quantity',
		'batch_number',
		'expiry_date',
		'prev_quantity',
		'new_quantity',
		'reference_number'
	]),
	stock_transfers: new Set([
		'id',
		'org_id',
		'transfer_no',
		'from_warehouse_id',
		'to_warehouse_id',
		'from_branch_id',
		'to_branch_id',
		'status',
		'notes',
		'created_by',
		'created_at',
		'updated_at',
		'completed_at',
		'items_count'
	]),
	stock_transfer_items: new Set([
		'id',
		'org_id',
		'transfer_id',
		'product_id',
		'batch_id',
		'unit_id',
		'conversion_factor',
		'quantity',
		'base_quantity',
		'unit_cost',
		'total_cost',
		'created_at'
	]),
	contacts: new Set([
		'id',
		'org_id',
		'name',
		'type',
		'code',
		'phone',
		'mobile',
		'email',
		'tax_number',
		'address',
		'credit_limit',
		'current_balance',
		'is_active',
		'notes',
		'created_at',
		'updated_at'
	]),
	contact_transactions: new Set([
		'id',
		'org_id',
		'contact_id',
		'reference_type',
		'reference_id',
		'debit',
		'credit',
		'balance_after',
		'notes',
		'created_at'
	]),
	treasuries: new Set([
		'id',
		'org_id',
		'branch_id',
		'name',
		'account_code',
		'type',
		'current_balance',
		'is_default',
		'is_active',
		'created_at',
		'updated_at'
	]),
	expense_categories: new Set([
		'id',
		'org_id',
		'name',
		'code',
		'is_active',
		'created_at',
		'updated_at'
	]),
	expenses: new Set([
		'id',
		'org_id',
		'branch_id',
		'category_id',
		'treasury_id',
		'shift_id',
		'amount',
		'description',
		'receipt_number',
		'is_deleted',
		'deleted_at',
		'created_by',
		'created_at'
	]),
	financial_vouchers: new Set([
		'id',
		'org_id',
		'branch_id',
		'voucher_no',
		'type',
		'treasury_id',
		'contact_id',
		'shift_id',
		'amount',
		'description',
		'reference_no',
		'is_reversed',
		'reversal_reason',
		'reversed_voucher_id',
		'created_by',
		'created_at'
	]),
	owner_loans: new Set([
		'id',
		'org_id',
		'branch_id',
		'lender_id',
		'loan_number',
		'amount',
		'loan_date',
		'treasury_id',
		'payee_contact_id',
		'owner_contact_id',
		'owner_withdrawal_amount',
		'notes',
		'created_by',
		'created_at',
		'updated_at',
		'is_reversed'
	]),
	cashier_shifts: new Set([
		'id',
		'org_id',
		'branch_id',
		'user_id',
		'treasury_id',
		'shift_number',
		'opened_at',
		'closed_at',
		'closed_by_user_id',
		'opening_balance',
		'total_sales_cash',
		'total_sales_card',
		'total_sales_credit',
		'total_returns_cash',
		'total_expenses',
		'expected_closing_balance',
		'actual_closing_balance',
		'actual_card_balance',
		'destination_treasury_id',
		'difference',
		'status',
		'notes'
	]),
	sales_invoices: new Set([
		'id',
		'org_id',
		'branch_id',
		'warehouse_id',
		'shift_id',
		'invoice_number',
		'invoice_date',
		'customer_id',
		'subtotal',
		'discount_amount',
		'discount_percent',
		'tax_amount',
		'shipping_fee',
		'total',
		'paid_amount',
		'remaining_amount',
		'payment_type',
		'cash_amount',
		'card_amount',
		'treasury_id',
		'status',
		'notes',
		'is_deleted',
		'deleted_at',
		'deleted_by',
		'delete_reason',
		'created_by',
		'created_at',
		'updated_at'
	]),
	sales_invoice_items: new Set([
		'id',
		'invoice_id',
		'product_id',
		'batch_id',
		'unit_id',
		'conversion_factor',
		'conversion_version',
		'quantity',
		'base_quantity',
		'unit_price',
		'unit_cost',
		'discount_amount',
		'tax_rate',
		'tax_amount',
		'total',
		'notes'
	]),
	sales_returns: new Set([
		'id',
		'org_id',
		'branch_id',
		'warehouse_id',
		'original_invoice_id',
		'shift_id',
		'return_number',
		'return_date',
		'customer_id',
		'total',
		'refunded_amount',
		'discount_amount',
		'tax_amount',
		'treasury_id',
		'reason',
		'created_by',
		'created_at'
	]),
	purchase_invoices: new Set([
		'id',
		'org_id',
		'branch_id',
		'warehouse_id',
		'supplier_id',
		'invoice_number',
		'system_invoice_number',
		'invoice_date',
		'subtotal',
		'discount_amount',
		'discount_percent',
		'tax_amount',
		'total',
		'paid_amount',
		'remaining_amount',
		'payment_type',
		'treasury_id',
		'status',
		'notes',
		'is_deleted',
		'deleted_at',
		'deleted_by',
		'delete_reason',
		'created_by',
		'created_at',
		'updated_at'
	]),
	purchase_invoice_items: new Set([
		'id',
		'invoice_id',
		'product_id',
		'batch_number',
		'expiry_date',
		'unit_id',
		'conversion_factor',
		'conversion_version',
		'quantity',
		'base_quantity',
		'unit_cost',
		'sale_price',
		'tax_rate',
		'tax_amount',
		'total'
	]),
	purchase_returns: new Set([
		'id',
		'org_id',
		'branch_id',
		'warehouse_id',
		'original_invoice_id',
		'supplier_id',
		'return_number',
		'return_date',
		'total',
		'refunded_amount',
		'discount_amount',
		'tax_amount',
		'treasury_id',
		'reason',
		'created_by',
		'created_at'
	]),
	stocktake_sessions: new Set([
		'id',
		'org_id',
		'branch_id',
		'warehouse_id',
		'session_number',
		'status',
		'notes',
		'total_difference_value',
		'created_by',
		'created_at',
		'completed_at'
	]),
	stocktake_items: new Set([
		'id',
		'session_id',
		'product_id',
		'batch_id',
		'expected_quantity',
		'actual_quantity',
		'difference_quantity',
		'unit_cost',
		'difference_value'
	]),
	departments: new Set([
		'id',
		'org_id',
		'parent_id',
		'manager_id',
		'code',
		'name',
		'description',
		'is_active',
		'created_at',
		'updated_at'
	]),
	employee_attendance: new Set([
		'id',
		'org_id',
		'branch_id',
		'employee_id',
		'date',
		'check_in',
		'check_out',
		'work_hours',
		'status',
		'notes',
		'created_at',
		'updated_at'
	]),
	employee_leaves: new Set([
		'id',
		'org_id',
		'branch_id',
		'employee_id',
		'leave_type',
		'start_date',
		'end_date',
		'days_count',
		'reason',
		'status',
		'approved_by',
		'rejection_reason',
		'created_at',
		'updated_at'
	]),
	salary_statements: new Set([
		'id',
		'org_id',
		'branch_id',
		'employee_id',
		'month',
		'basic_salary',
		'allowances',
		'bonus',
		'overtime',
		'deductions',
		'loan_deduction',
		'employee_deduction_amount',
		'net_salary',
		'notes',
		'status',
		'approved_by',
		'approved_at',
		'paid_at',
		'treasury_id',
		'payment_voucher_id',
		'created_by',
		'created_at',
		'updated_at'
	]),
	employee_advances: new Set([
		'id',
		'org_id',
		'branch_id',
		'employee_id',
		'adjustment_type',
		'amount',
		'remaining_amount',
		'deducted_amount',
		'reason',
		'status',
		'paid_at',
		'approved_by',
		'salary_statement_id',
		'created_by',
		'created_at',
		'updated_at'
	]),
	employee_documents: new Set([
		'id',
		'org_id',
		'employee_id',
		'title',
		'document_type',
		'file_url',
		'file_type',
		'notes',
		'created_by',
		'created_at',
		'updated_at'
	]),
	accounts: new Set([
		'id',
		'org_id',
		'parent_id',
		'code',
		'name',
		'name_en',
		'type',
		'account_type',
		'current_balance',
		'is_active',
		'system_flag',
		'created_at',
		'updated_at'
	]),
	journal_entries: new Set([
		'id',
		'org_id',
		'branch_id',
		'entry_no',
		'entry_date',
		'type',
		'description',
		'reference_type',
		'reference_id',
		'total_amount',
		'is_reversed',
		'created_by',
		'created_at'
	]),
	journal_entry_lines: new Set(['id', 'entry_id', 'account_id', 'debit', 'credit', 'description']),
	activity_logs: new Set([
		'id',
		'org_id',
		'user_id',
		'user_name',
		'action',
		'entity_type',
		'entity_id',
		'details',
		'ip_address',
		'created_at'
	]),
	customer_groups: new Set([
		'id',
		'org_id',
		'name',
		'code',
		'discount_percentage',
		'credit_limit_multiplier',
		'description',
		'customers_count',
		'is_active',
		'created_at',
		'updated_at'
	]),
	sales_reps: new Set([
		'id',
		'org_id',
		'name',
		'code',
		'phone',
		'email',
		'commission_rate',
		'target_monthly',
		'achieved_monthly',
		'is_active',
		'created_at',
		'updated_at'
	]),
	crm_leads: new Set([
		'id',
		'org_id',
		'company_name',
		'contact_person',
		'phone',
		'email',
		'source',
		'status',
		'estimated_value',
		'sales_rep_id',
		'sales_rep_name',
		'notes',
		'created_at',
		'updated_at'
	]),
	delivery_agents: new Set([
		'id',
		'org_id',
		'branch_id',
		'name',
		'phone',
		'national_id',
		'vehicle_type',
		'vehicle_number',
		'status',
		'commission_rate',
		'total_deliveries',
		'is_active',
		'created_at',
		'updated_at'
	]),
	delivery_orders: new Set([
		'id',
		'org_id',
		'branch_id',
		'invoice_id',
		'invoice_number',
		'customer_name',
		'customer_phone',
		'delivery_address',
		'agent_id',
		'agent_name',
		'delivery_fee',
		'cod_amount',
		'status',
		'notes',
		'created_at',
		'updated_at',
		'delivered_at'
	]),
	prescriptions: new Set([
		'id',
		'org_id',
		'branch_id',
		'doctor_name',
		'patient_name',
		'patient_phone',
		'notes',
		'image_url',
		'created_at'
	]),
	quotations: new Set([
		'id',
		'org_id',
		'branch_id',
		'quotation_number',
		'customer_id',
		'total',
		'status',
		'valid_until',
		'notes',
		'created_by',
		'created_at',
		'updated_at'
	]),
	quotation_items: new Set(['id', 'quotation_id', 'product_id', 'quantity', 'unit_price', 'total']),
	purchase_orders: new Set([
		'id',
		'org_id',
		'branch_id',
		'po_number',
		'supplier_id',
		'total',
		'status',
		'notes',
		'created_by',
		'created_at',
		'updated_at'
	]),
	purchase_order_items: new Set(['id', 'po_id', 'product_id', 'quantity', 'unit_cost', 'total']),
	product_serials: new Set([
		'id',
		'org_id',
		'branch_id',
		'warehouse_id',
		'product_id',
		'product_name',
		'serial_number',
		'imei2',
		'condition',
		'status',
		'cost_price',
		'selling_price',
		'warranty_months',
		'supplier_id',
		'customer_id',
		'purchase_invoice_id',
		'sale_invoice_id',
		'notes',
		'created_at',
		'updated_at'
	]),
	maintenance_tickets: new Set([
		'id',
		'org_id',
		'branch_id',
		'warehouse_id',
		'ticket_number',
		'customer_id',
		'customer_name',
		'customer_phone',
		'device_model',
		'imei_or_serial',
		'passcode_or_pattern',
		'problem_description',
		'accessories_received',
		'status',
		'payment_status',
		'technician_id',
		'technician_name',
		'estimated_cost',
		'actual_parts_cost',
		'labor_fee',
		'discount_amount',
		'total_amount',
		'paid_amount',
		'remaining_amount',
		'treasury_id',
		'notes',
		'received_at',
		'ready_at',
		'delivered_at',
		'created_by',
		'created_at',
		'updated_at'
	]),
	maintenance_ticket_items: new Set([
		'id',
		'ticket_id',
		'product_id',
		'product_name',
		'unit_id',
		'conversion_factor',
		'quantity',
		'unit_price',
		'unit_cost',
		'total',
		'created_at'
	]),
	digital_wallet_transactions: new Set([
		'id',
		'org_id',
		'branch_id',
		'shift_id',
		'treasury_id',
		'service_type',
		'service_label',
		'phone_number',
		'amount',
		'commission_amount',
		'total_collected',
		'reference_number',
		'customer_id',
		'customer_name',
		'notes',
		'user_id',
		'created_at',
		'updated_at'
	]),
	installment_plans: new Set([
		'id',
		'org_id',
		'branch_id',
		'invoice_id',
		'invoice_number',
		'customer_id',
		'customer_name',
		'customer_phone',
		'plan_number',
		'total_invoice_amount',
		'down_payment',
		'financed_amount',
		'interest_rate_percent',
		'interest_amount',
		'total_financed_with_interest',
		'number_of_installments',
		'installment_frequency',
		'installment_amount',
		'start_date',
		'status',
		'notes',
		'created_by',
		'created_at',
		'updated_at'
	]),
	installment_schedules: new Set([
		'id',
		'plan_id',
		'org_id',
		'installment_number',
		'due_date',
		'amount',
		'principal_amount',
		'interest_amount',
		'paid_amount',
		'remaining_amount',
		'status',
		'paid_at',
		'treasury_id',
		'voucher_id',
		'notes',
		'created_at',
		'updated_at'
	]),
	guarantors: new Set([
		'id',
		'plan_id',
		'org_id',
		'customer_id',
		'full_name',
		'national_id',
		'phone',
		'work_place',
		'relationship',
		'address',
		'notes',
		'created_at',
		'updated_at'
	])
};

/**
 * تنقية وتجهيز البيانات المتزامنة مع جداول Supabase السحابية
 * يمنع أخطاء PostgREST (PGRST204) مع حفظ الخصائص الموسعة في حقل description
 */
export function sanitizePayloadForCloud(
	table: string,
	payload: Record<string, unknown>
): Record<string, unknown> {
	const clean = { ...payload };
	delete clean.sync_status;

	// تنقية حقول UUID لتجنب أخطاء PostgREST مثل ("all"or"none"or"")
	const isValidUuid = (v: unknown): boolean =>
		typeof v === 'string' &&
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

	const uuidFields = [
		'category_id',
		'brand_id',
		'base_unit_id',
		'parent_id',
		'warehouse_id',
		'branch_id',
		'customer_id',
		'supplier_id',
		'treasury_id',
		'user_id',
		'created_by',
		'shift_id',
		'unit_id',
		'product_id',
		'batch_id',
		'account_id'
	];

	for (const field of uuidFields) {
		if (clean[field] !== undefined && clean[field] !== null && !isValidUuid(clean[field])) {
			clean[field] = null;
		}
	}

	// حالات خاصة قبل القائمة العامة
	if (table === 'products') {
		const extendedMeta: Record<string, unknown> = {};
		const extendedKeys = [
			'measurement_type',
			'name_en',
			'scientific_name',
			'shelf_location',
			'alternate_barcodes',
			'scale_code',
			'has_levels',
			'old_sale_price',
			'has_dual_pricing',
			'is_taxable',
			'is_quick_pos',
			'notes',
			'product_type',
			'raw_purchase_price',
			'purchase_discount_value',
			'purchase_discount_type'
		];

		for (const key of extendedKeys) {
			if (clean[key] !== undefined) {
				extendedMeta[key] = clean[key];
				delete clean[key];
			}
		}

		if (Object.keys(extendedMeta).length > 0) {
			const existingDesc = typeof clean.description === 'string' ? clean.description : '';
			clean.description = JSON.stringify({
				_falcon_meta: true,
				desc: existingDesc,
				...extendedMeta
			});
		}
	}

	// طرد الحقول غير المسموح بها من الحمولة
	const allowedColumns = CLOUD_COLUMN_MAP[table];
	if (allowedColumns) {
		for (const k of Object.keys(clean)) {
			if (!allowedColumns.has(k)) {
				delete clean[k];
			}
		}
	} else {
		// جداول بمعالجة خاصة في processSyncItem (product_types ...) تُرفع كما هي منقّاة
		delete clean.created_at;
		delete clean.updated_at;
	}

	return clean;
}

/**
 * فك تشفير الخصائص الموسعة عند القراءة من Supabase
 */
export function unpackCloudProduct(cloudProduct: Record<string, unknown>): Record<string, unknown> {
	const result = { ...cloudProduct };
	if (
		typeof result.description === 'string' &&
		result.description.startsWith('{"_falcon_meta":true')
	) {
		try {
			const parsed = JSON.parse(result.description);
			result.description = parsed.desc || '';
			for (const [k, v] of Object.entries(parsed)) {
				if (k !== '_falcon_meta' && k !== 'desc') {
					result[k] = v;
				}
			}
		} catch {
			// الاحتفاظ بالنص كما هو في حال تعذر التحليل
		}
	}
	return result;
}

/**
 * 🦅 Falcon ERP - Hybrid Sync Coordinator
 * منسق المزامنة الهجين الفوري بين قاعدة البيانات المحلية Dexie و Supabase Cloud.
 */
export class SyncCoordinator {
	private static instance: SyncCoordinator;
	private isSyncing = false;
	private pendingResync = false;
	private pendingSkipPull = true;

	private constructor() {
		// AppShell owns the periodic pull/push cycle. On reconnect it calls
		// reconcile() (pull + push), so here we only flush the pending queue.
		networkListener.subscribe((isOnline) => {
			if (isOnline) {
				void this.triggerSync({ skipPull: true });
			}
		});
	}

	public static getInstance(): SyncCoordinator {
		if (!SyncCoordinator.instance) {
			SyncCoordinator.instance = new SyncCoordinator();
		}
		return SyncCoordinator.instance;
	}

	/**
	 * إطلاق المزامنة الفورية
	 */
	public async triggerSync(options: { skipPull?: boolean } = {}): Promise<{ success: boolean; pushed: number; error?: string }> {
		return Dexie.ignoreTransaction(async () => {
			if (this.isSyncing) {
				this.pendingResync = true;
				if (!options.skipPull) {
					this.pendingSkipPull = false;
				}
				syncTelemetry.record('sync_lock_skips', 1);
				return { success: false, pushed: 0, error: 'Sync already in progress' };
			}

			if (!networkListener.getStatus() || !isSupabaseConfigured()) {
				return { success: false, pushed: 0, error: 'Offline or Supabase not configured' };
			}

			this.isSyncing = true;
			const stopPushTimer = syncTelemetry.startTimer();
			let pushedCount = 0;
			let activeOrgId: string | undefined;

			try {
				// Ensure Realtime Listener is active for the user's organization
				const currentAuthUser = AuthRepository.getCurrentUser();
				activeOrgId = currentAuthUser?.org_id;
				if (currentAuthUser?.org_id) {
					import('./realtime_sync_listener')
						.then(({ realtimeSyncListener }) => {
							realtimeSyncListener.start(currentAuthUser.org_id);
						})
						.catch(() => {});

					if (!options.skipPull) {
						PullSyncService.pullAll(currentAuthUser.org_id).catch(() => {});
					}
				}

				const ensuredParents = new Set<string>();
				const processedBatchIds = new Set<string>();
				const MAX_DRAIN_BATCHES = 20;

				for (let batchIdx = 0; batchIdx < MAX_DRAIN_BATCHES; batchIdx++) {
					await SyncQueueManager.getPendingCount();
					const pendingItems = await SyncQueueManager.getPendingItems(50);
					const actionable = pendingItems.filter((it) => !processedBatchIds.has(it.id));
					if (actionable.length === 0) {
						break;
					}

					// ترتيب العمليات حسب الأسبقية والعلاقات الأبوية
					actionable.sort((a, b) => {
						const orderA = TABLE_SYNC_ORDER[a.entity_table] ?? 50;
						const orderB = TABLE_SYNC_ORDER[b.entity_table] ?? 50;
						return orderA - orderB;
					});

					let batchPushed = 0;
					for (const item of actionable) {
						processedBatchIds.add(item.id);
						const success = await this.processSyncItem(item, ensuredParents);
						if (success) {
							pushedCount++;
							batchPushed++;
						}
					}

					// إذا لم يُدفع أي عنصر في هذه الدفعة أو كان الطابور أصغر من الحد، نتوقف.
					if (batchPushed === 0 || pendingItems.length < 50) {
						break;
					}
				}

				return { success: true, pushed: pushedCount };
			} catch (err: unknown) {
				const msg = err instanceof Error ? err.message : 'Unknown sync error';
				return { success: false, pushed: pushedCount, error: msg };
			} finally {
				syncTelemetry.record('push_duration', stopPushTimer(), undefined, activeOrgId);
				this.isSyncing = false;
				if (this.pendingResync) {
					const rerunSkipPull = this.pendingSkipPull;
					this.pendingResync = false;
					this.pendingSkipPull = true;
					setTimeout(() => {
						void this.triggerSync({ skipPull: rerunSkipPull });
					}, 0);
				}
			}
		});
	}

	/**
	 * التأكد من وجود السجلات الأبوية في السحابة قبل رفع السجلات التابعة
	 */
	private async ensureParentRefs(
		table: string,
		payload: Record<string, unknown>,
		ensuredParents?: Set<string>
	): Promise<void> {
		const safeGetAndUpsert = async (parentTable: string, parentId: unknown): Promise<void> => {
			if (
				!parentId ||
				typeof parentId !== 'string' ||
				parentId === 'none' ||
				parentId === 'all' ||
				parentId === 'null'
			) {
				return;
			}
			const cacheKey = `${parentTable}:${parentId}`;
			if (ensuredParents?.has(cacheKey)) {
				return;
			}
			try {
				const localTable = (
					db as unknown as Record<string, { get: (id: string) => Promise<object | undefined> }>
				)[parentTable];
				if (!localTable) return;
				const localParent = await localTable.get(parentId);
				if (!localParent) return;

				const clean = sanitizePayloadForCloud(parentTable, localParent as Record<string, unknown>);
				const { error } = await supabase.from(parentTable).upsert(clean, { onConflict: 'id' });
				if (error) {
					console.warn(`[Sync] Parent ensure failed ${parentTable}(${parentId}):`, error.message);
				} else {
					ensuredParents?.add(cacheKey);
				}
			} catch (e) {
				console.warn(`[Sync] Parent lookup notice ${parentTable}(${parentId}):`, e);
			}
		};

		if (table === 'products') {
			await safeGetAndUpsert('units', payload.base_unit_id);
			await safeGetAndUpsert('product_categories', payload.category_id);
			await safeGetAndUpsert('product_brands', payload.brand_id);
		} else if (table === 'product_units') {
			await safeGetAndUpsert('products', payload.product_id);
			await safeGetAndUpsert('units', payload.unit_id);
		} else if (
			table === 'product_batches' ||
			table === 'stock_levels' ||
			table === 'inventory_transactions'
		) {
			if (payload.warehouse_id) {
				const wh = await db.warehouses.get(payload.warehouse_id as string);
				if (!wh) {
					const branchWh =
						(await db.warehouses
							.where('branch_id')
							.equals(payload.warehouse_id as string)
							.first()) ||
						(payload.org_id
							? await db.warehouses
									.where('org_id')
									.equals(payload.org_id as string)
									.first()
							: undefined);
					if (branchWh) {
						payload.warehouse_id = branchWh.id;
					}
				}
			}
			await safeGetAndUpsert('warehouses', payload.warehouse_id);
			// Every stock child table has a FK to products. Ensure the parent
			// first even if the product row is still waiting in the outbox.
			await safeGetAndUpsert('products', payload.product_id);
		} else if (table === 'stock_transfer_items') {
			await safeGetAndUpsert('stock_transfers', payload.transfer_id);
			await safeGetAndUpsert('products', payload.product_id);
		} else if (table === 'stocktake_items') {
			await safeGetAndUpsert('stocktake_sessions', payload.session_id);
			await safeGetAndUpsert('products', payload.product_id);
		} else if (table === 'sales_invoice_items') {
			await safeGetAndUpsert('sales_invoices', payload.invoice_id);
			await safeGetAndUpsert('products', payload.product_id);
		} else if (table === 'purchase_invoice_items') {
			await safeGetAndUpsert('purchase_invoices', payload.invoice_id);
			await safeGetAndUpsert('products', payload.product_id);
		} else if (
			table === 'expenses' ||
			table === 'financial_vouchers' ||
			table === 'cashier_shifts' ||
			table === 'sales_invoices' ||
			table === 'purchase_invoices' ||
			table === 'sales_returns'
		) {
			await safeGetAndUpsert('treasuries', payload.treasury_id);
		} else if (table === 'owner_loans') {
			await safeGetAndUpsert('contacts', payload.lender_id);
			await safeGetAndUpsert('treasuries', payload.treasury_id);
			await safeGetAndUpsert('contacts', payload.payee_contact_id);
			await safeGetAndUpsert('contacts', payload.owner_contact_id);
		} else if (table === 'contact_transactions') {
			await safeGetAndUpsert('contacts', payload.contact_id);
		} else if (table === 'journal_entry_lines') {
			await safeGetAndUpsert('journal_entries', payload.entry_id);
			await safeGetAndUpsert('accounts', payload.account_id);
		} else if (
			table === 'salary_statements' ||
			table === 'employee_advances' ||
			table === 'employee_documents'
		) {
			await safeGetAndUpsert('users', payload.employee_id);
		}
	}

	/**
	 * يرفع كل سطور القيد في عملية upsert واحدة. الـ trigger السحابي
	 * (trg_validate_journal_balance_statement) يتحقق من توازن القيد بعد كل
	 * statement، لذا إرسال سطر واحد كل مرة يفشل دائمًا ويُسقط السطور.
	 * تُعلَّم كل عناصر الطابور الخاصة بنفس القيد كمكتملة دفعة واحدة.
	 */
	private async syncJournalEntryLines(
		item: SyncQueueItem,
		rawPayload: Record<string, unknown>,
		ensuredParents?: Set<string>
	): Promise<boolean> {
		try {
			const entryId = String(rawPayload.entry_id || '');
			if (!entryId) {
				const msg = 'journal_entry_lines بدون entry_id';
				console.warn('[Sync]', msg);
				await SyncQueueManager.markFailed(item.id, msg);
				return false;
			}

			await this.ensureParentRefs('journal_entry_lines', rawPayload, ensuredParents);

			const localLines = await db.journal_entry_lines
				.where('entry_id')
				.equals(entryId)
				.toArray();
			if (localLines.length === 0) {
				const msg = `لا توجد سطور محلية للقيد ${entryId}`;
				await SyncQueueManager.markFailed(item.id, msg);
				return false;
			}

			const payloads = localLines.map((line) =>
				sanitizePayloadForCloud(
					'journal_entry_lines',
					line as unknown as Record<string, unknown>
				)
			);

			// statement واحد يحمل كل السطور ← trigger يرى قيدًا متوازنًا.
			const { error } = await supabase
				.from('journal_entry_lines')
				.upsert(payloads, { onConflict: 'id' });

			if (error) {
				console.warn(
					`[Sync] Error syncing journal_entry_lines for entry ${entryId}:`,
					error.message
				);
				await SyncQueueManager.markFailed(item.id, error.message);
				return false;
			}

			const lineIds = new Set(localLines.map((l) => l.id));
			const siblings = await db.sync_queue
				.where('entity_table')
				.equals('journal_entry_lines')
				.toArray();
			for (const sibling of siblings) {
				if (lineIds.has(sibling.entity_id)) {
					await SyncQueueManager.markSynced(sibling.id);
				}
			}
			return true;
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : 'Exception during journal lines sync';
			console.error('[Sync] Exception syncing journal_entry_lines:', msg);
			await SyncQueueManager.markFailed(item.id, msg);
			return false;
		}
	}

	/**
	 * معالجة عنصر مزامنة واحد ودفع التغيير إلى Supabase
	 */
	private async processSyncItem(
		item: SyncQueueItem,
		ensuredParents?: Set<string>
	): Promise<boolean> {
		try {
			// قد يكون العنصر قد أُكمل بالفعل كجزء من دفعة سطور قيد محاسبي؛
			// أو حُسم كتعارض حذف بعد إنشاء Snapshot قائمة الانتظار.
			const currentQueueItem = await db.sync_queue.get(item.id);
			if (!currentQueueItem) return true;
			if (currentQueueItem.status === 'failed' || currentQueueItem.last_error === 'cloud_delete_conflict') {
				return false;
			}

			await SyncQueueManager.markInFlight(item.id);
			const claimedQueueItem = await db.sync_queue.get(item.id);
			if (
				!claimedQueueItem ||
				claimedQueueItem.status === 'failed' ||
				claimedQueueItem.last_error === 'cloud_delete_conflict'
			) {
				if (
					claimedQueueItem?.last_error === 'cloud_delete_conflict' &&
					claimedQueueItem.status !== 'failed'
				) {
					await SyncQueueManager.markRejected(item.id, 'cloud_delete_conflict');
				}
				return false;
			}
			const rawPayload = JSON.parse(claimedQueueItem.payload) as Record<string, unknown>;

			// سجل حُذف سحابيًا أثناء وجود تعديل محلي عليه: لا نعيد إنشاؤه
			// بالدفع العادي — التعارض يحتاج قرارًا صريحًا من المستخدم.
			if (rawPayload.last_error === 'cloud_delete_conflict') {
				await SyncQueueManager.markRejected(
					item.id,
					'cloud_delete_conflict — يتطلب حسم تعارض يدوي'
				);
				return false;
			}

			// العدّادات الحساسة تُزامَن بـ DELTA ذرّية على السيرفر (وليس بقيمة مطلقة).
			if (item.operation === 'delta') {
				return this.processDeltaOp(item, rawPayload);
			}

			// سطور القيد لازم تدخل السحابة دفعة واحدة: الـ trigger السحابي
			// بيفحص توازن القيد بعد كل INSERT statement، فالإرسال سطر-بسطر
			// بيترفض ويوقف كل السطور (بيانات مفقودة صامتة).
			if (item.entity_table === 'journal_entry_lines' && item.operation !== 'delete') {
				return this.syncJournalEntryLines(item, rawPayload, ensuredParents);
			}

			// معالجة خاصة لجدول أنواع المنتجات (تخزينها سحابياً في إعدادات المؤسسة app_settings)
			if (item.entity_table === 'product_types') {
				const orgId = (rawPayload.org_id as string) || '';
				if (orgId) {
					const allTypes = await db.product_types.where('org_id').equals(orgId).toArray();
					const cleanTypes = allTypes.map((t) => ({
						id: t.id,
						org_id: t.org_id,
						name: t.name,
						code: t.code,
						is_active: t.is_active
					}));
					const { error: settingsErr } = await supabase.from('app_settings').upsert(
						{
							id: 'custom_product_types',
							org_id: orgId,
							value: JSON.stringify(cleanTypes),
							description: 'Custom Product Types List',
							updated_at: new Date().toISOString()
						},
						{ onConflict: 'id,org_id' }
					);

					if (settingsErr) {
						console.warn(
							'[Sync] Error syncing product_types to app_settings:',
							settingsErr.message
						);
						await SyncQueueManager.markFailed(item.id, settingsErr.message);
						return false;
					}
				}
				await SyncQueueManager.markSynced(item.id);
				return true;
			}

			// التحقق من وجود السجلات الأبوية أولاً (علاقات Foreign Keys)
			await this.ensureParentRefs(item.entity_table, rawPayload, ensuredParents);

			// تنقية البيانات لتطابق جداول Supabase 100%
			const payload = sanitizePayloadForCloud(item.entity_table, rawPayload);

			// حقن org_id لبنود التحويلات المخزنية (غير مخزنة محلياً)
			if (item.entity_table === 'stock_transfer_items' && !payload.org_id) {
				const transfer = payload.transfer_id
					? await db.stock_transfers.get(payload.transfer_id as string)
					: undefined;
				if (transfer) {
					payload.org_id = transfer.org_id;
				}
			}

			// حقن org_id لمستويات وحدات الأصناف إن كانت مفقودة
			if (item.entity_table === 'product_units' && !payload.org_id) {
				const prod = payload.product_id
					? await db.products.get(payload.product_id as string)
					: undefined;
				if (prod?.org_id) {
					payload.org_id = prod.org_id;
				}
			}

			// ضمان وجود branch_id للجداول التي تتطلب branch_id سحابياً
			if (
				(item.entity_table === 'cashier_shifts' ||
					item.entity_table === 'sales_invoices' ||
					item.entity_table === 'purchase_invoices' ||
					item.entity_table === 'sales_returns' ||
					item.entity_table === 'branches' ||
					item.entity_table === 'treasuries' ||
					item.entity_table === 'users') &&
				(!payload.branch_id || payload.branch_id === 'null' || payload.branch_id === 'undefined')
			) {
				const orgId = (payload.org_id as string) || '';
				if (orgId) {
					const mainBranch =
						(await db.branches
							.where('org_id')
							.equals(orgId)
							.and((b) => b.is_main)
							.first()) || (await db.branches.where('org_id').equals(orgId).first());
					if (mainBranch) {
						payload.branch_id = mainBranch.id;
						try {
							const table = (
								db as unknown as Record<
									string,
									{ update: (id: string, updates: Record<string, unknown>) => Promise<unknown> }
								>
							)[item.entity_table];
							if (table) {
								await table.update(item.entity_id, { branch_id: mainBranch.id });
							}
						} catch {
							// Ignore local update errors
						}
					}
				}
			}

			let error: { message: string } | null = null;

			switch (item.operation) {
				case 'insert':
				case 'upsert': {
					const conflictColumns = item.entity_table === 'app_settings' ? 'id,org_id' : 'id';
					const { error: err } = await supabase
						.from(item.entity_table)
						.upsert(payload, { onConflict: conflictColumns });
					error = err;
					break;
				}

				case 'update': {
					const { error: err } = await supabase
						.from(item.entity_table)
						.update(payload)
						.eq('id', item.entity_id);
					error = err;
					break;
				}

				case 'delete': {
					const { error: err } = await supabase
						.from(item.entity_table)
						.delete()
						.eq('id', item.entity_id);
					error = err;
					break;
				}
			}

			if (error) {
				console.warn(
					`[Sync] Error syncing ${item.entity_table} (${item.entity_id}):`,
					error.message
				);
				await SyncQueueManager.markFailed(item.id, error.message);
				return false;
			}

			// تعليم العنصر كمكتمل في طابور المزامنة
			await SyncQueueManager.markSynced(item.id);

			// تحديث حالة السجل محلياً إلى synced
			try {
				const table = (
					db as unknown as Record<
						string,
						{ update: (id: string, updates: Record<string, unknown>) => Promise<unknown> }
					>
				)[item.entity_table];
				if (table && item.operation !== 'delete') {
					await table.update(item.entity_id, { sync_status: 'synced' });
				}
			} catch {
				// تجاهل أي خطأ محلي ثانوي
			}

			return true;
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : 'Exception during item sync';
			console.error(`[Sync] Exception syncing ${item.entity_table}:`, msg);
			await SyncQueueManager.markFailed(item.id, msg);
			return false;
		}
	}

	public getIsSyncing(): boolean {
		return this.isSyncing;
	}

	/**
	 * يدفع عملية delta عبر دالة RPC السيرفرية (تطبيق ذرّي + حراسة) ثم يعيد
	 * تثبيت الصف المحلي بالقيم الرسمية المعتمدة من السيرفر.
	 */
	private async processDeltaOp(
		item: SyncQueueItem,
		rawPayload: Record<string, unknown>
	): Promise<boolean> {
		try {
			const route = DELTA_ROUTES[item.entity_table];
			if (!route) {
				const msg = `لا يوجد مسار delta للجدول ${item.entity_table}`;
				console.warn('[Sync]', msg);
				await SyncQueueManager.markRejected(item.id, msg);
				return false;
			}

			const payload = rawPayload as {
				delta: Record<string, number | boolean>;
				meta: Record<string, string | boolean>;
			};
			const rpcClient = supabase as unknown as {
				rpc: (
					fn: string,
					args: Record<string, unknown>
				) => Promise<{ data: unknown; error: { message: string } | null }>;
			};
			const { data, error } = await rpcClient.rpc(
				route.rpc,
				route.toArgs(item.entity_id, payload.delta, payload.meta)
			);

			if (error) {
				console.warn(`[Sync] Delta RPC ${route.rpc} error:`, error.message);
				await SyncQueueManager.markFailed(item.id, error.message);
				return false;
			}

			const result = (data ?? {}) as { ok?: boolean; code?: string };
			if (result.ok === false) {
				// رفض السيرفر عمداً (مثال: رصيد غير كافٍ) → فشل دائم + إعادة تثبيت من السحابة.
				const msg = `[${result.code ?? 'DELTA_REJECTED'}] ${item.entity_table}/${item.entity_id}`;
				console.warn('[Sync]', msg);
				await SyncQueueManager.markRejected(item.id, msg);
				await this.refreshCounterFromCloud(item.entity_table, item.entity_id);
				return false;
			}

			await SyncQueueManager.markSynced(item.id);
			await this.applyAuthoritativeCounter(item.entity_table, item.entity_id, result);
			return true;
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : 'Exception during delta sync';
			console.error('[Sync] Exception during delta sync:', msg);
			await SyncQueueManager.markFailed(item.id, msg);
			return false;
		}
	}

	/**
	 * يعيد تثبيت صف عداد محلي بقيمه من السحابة بعد رفض الدلتا (منع انحراف العرض).
	 */
	private async refreshCounterFromCloud(table: string, id: string): Promise<void> {
		try {
			const { data, error } = await supabase
				.from(table)
				.select('*')
				.eq('id', id)
				.limit(1)
				.maybeSingle();
			if (error || !data) return;
			const localTable = (
				db as unknown as Record<
					string,
					{
						get: (id: string) => Promise<object | undefined>;
						put: (row: object) => Promise<unknown>;
					}
				>
			)[table];
			if (!localTable) return;
			const local = await localTable.get(id);
			if (!local) return;
			await localTable.put({ ...local, ...(data as object), sync_status: 'synced' });
		} catch {
			// تجاهل فشل ثانوي — المزامنة اللاحقة ستصلح الصف.
		}
	}

	/**
	 * يطبّق القيم المعتمدة التي أرجعها السيرفر على الصف المحلي (مصدر حقيقة واحد).
	 */
	private async applyAuthoritativeCounter(
		table: string,
		id: string,
		result: Record<string, unknown>
	): Promise<void> {
		try {
			const localTable = (
				db as unknown as Record<
					string,
					{
						get: (id: string) => Promise<object | undefined>;
						put: (row: object) => Promise<unknown>;
					}
				>
			)[table];
			if (!localTable) return;
			const local = await localTable.get(id);
			if (!local) return;

			const patch: Record<string, unknown> = {
				updated_at: new Date().toISOString(),
				sync_status: 'synced'
			};
			if (table === 'stock_levels') {
				if (typeof result.quantity === 'number') patch.quantity = result.quantity;
				if (typeof result.reserved_quantity === 'number')
					patch.reserved_quantity = result.reserved_quantity;
				if (typeof result.available_quantity === 'number')
					patch.available_quantity = result.available_quantity;
			} else if (table === 'product_batches') {
				if (typeof result.current_quantity === 'number')
					patch.current_quantity = result.current_quantity;
			} else if (table === 'treasuries' || table === 'contacts' || table === 'accounts') {
				if (typeof result.current_balance === 'number')
					patch.current_balance = result.current_balance;
			}

			await localTable.put({ ...local, ...patch });
		} catch {
			// تجاهل فشل ثانوي.
		}
	}
}

export const syncCoordinator = SyncCoordinator.getInstance();
