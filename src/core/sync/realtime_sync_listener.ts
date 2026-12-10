import { db } from '@/core/db/app_database';
import { supabase, isSupabaseConfigured } from '@/core/supabase/supabase_client';
import { unpackCloudProduct } from './sync_coordinator';
import { notifyCloudDataChanged } from './sync_events';
import { syncTelemetry } from './sync_telemetry';
import type { RealtimeChannel } from '@supabase/supabase-js';

/** جداول ليس لها عمود org_id — لا تُفلتر على مستوى الاشتراك بل عبر الجدول الأب. */
const TABLES_WITHOUT_ORG = new Set([
	'organizations',
	'journal_entry_lines',
	'sales_invoice_items',
	'purchase_invoice_items',
	'stocktake_items',
	'quotation_items',
	'purchase_order_items'
]);

/** الجدول الأب الذي يحمل org_id لكل جدول ابن بلا عمود مؤسسة. */
const PARENT_BY_CHILD: Record<string, { table: string; fk: string }> = {
	journal_entry_lines: { table: 'journal_entries', fk: 'entry_id' },
	sales_invoice_items: { table: 'sales_invoices', fk: 'invoice_id' },
	purchase_invoice_items: { table: 'purchase_invoices', fk: 'invoice_id' },
	stocktake_items: { table: 'stocktake_sessions', fk: 'session_id' },
	quotation_items: { table: 'quotations', fk: 'quotation_id' },
	purchase_order_items: { table: 'purchase_orders', fk: 'po_id' }
};

const NOTIFY_DEBOUNCE_MS = 300;

/**
 * 🦅 Falcon ERP - Realtime Sync Listener (Supabase Realtime)
 * يستمع للتغييرات اللحظية من Supabase ويحدث قاعدة البيانات المحلية Dexie فورياً
 * تنبيه: ممنوع UPSERT على Views (الالتزام ببروتوكول Falcon)
 */
export class RealtimeSyncListener {
	private static instance: RealtimeSyncListener;
	private channel: RealtimeChannel | null = null;
	private isSubscribed = false;
	private isStarting = false;
	private currentOrgId: string | null = null;
	private notifyTimer: ReturnType<typeof setTimeout> | null = null;

	private constructor() {}

	/** تجميع الإشعارات المتتابعة في إشعار واحد لتقليل إعادة رسم الواجهات. */
	private scheduleNotify(): void {
		if (this.notifyTimer) clearTimeout(this.notifyTimer);
		this.notifyTimer = setTimeout(() => {
			this.notifyTimer = null;
			syncTelemetry.record('realtime_notify_count', 1, undefined, this.currentOrgId ?? undefined);
			notifyCloudDataChanged();
		}, NOTIFY_DEBOUNCE_MS);
	}

	/** التأكد أن السجل الابن يخص المؤسسة الحالية عبر الجدول الأب. */
	private async belongsToOrg(
		tableName: string,
		record: Record<string, unknown>,
		orgId: string,
		localRecord?: Record<string, unknown> | undefined
	): Promise<boolean> {
		if (tableName === 'organizations') return record.id === orgId;
		const parent = PARENT_BY_CHILD[tableName];
		if (!parent) return false;
		// أحداث DELETE قد لا تحمل إلا المفتاح الأساسي (REPLICA IDENTITY) —
		// نستخرج مفتاح الأب من النسخة المحلية قبل الحذف.
		const fkValue = record[parent.fk] ?? localRecord?.[parent.fk];
		if (!fkValue) return false;
		const parentTable = (
			db as unknown as Record<string, { get: (id: unknown) => Promise<unknown> }>
		)[parent.table];
		if (!parentTable) return false;
		const parentRow = (await parentTable.get(fkValue)) as { org_id?: string } | undefined;
		return parentRow?.org_id === orgId;
	}


	public static getInstance(): RealtimeSyncListener {
		if (!RealtimeSyncListener.instance) {
			RealtimeSyncListener.instance = new RealtimeSyncListener();
		}
		return RealtimeSyncListener.instance;
	}

	/**
	 * بدء الاستماع اللحظي لتغييرات الأصناف والمخزون
	 */
	public start(orgId: string): void {
		if (!isSupabaseConfigured() || !orgId) {
			return;
		}
		if (this.currentOrgId === orgId && (this.isSubscribed || this.isStarting || this.channel)) {
			return;
		}
		this.stop();
		this.currentOrgId = orgId;
		this.isStarting = true;

		const tablesToListen = [
			'organizations',
			'branches',
			'departments',
			'users',
			'app_settings',
			'warehouses',
			'treasuries',
			'units',
			'product_categories',
			'product_brands',
			'products',
			'product_units',
			'product_batches',
			'stock_levels',
			'inventory_transactions',
			'stock_transfers',
			'stock_transfer_items',
			'contacts',
			'contact_transactions',
			'expense_categories',
			'expenses',
			'financial_vouchers',
			'owner_loans',
			'accounts',
			'journal_entries',
			'journal_entry_lines',
			'cashier_shifts',
			'sales_invoices',
			'sales_invoice_items',
			'sales_returns',
			'purchase_invoices',
			'purchase_invoice_items',
			'purchase_returns',
			'stocktake_sessions',
			'stocktake_items',
			'employee_attendance',
			'salary_statements',
			'employee_leaves',
			'employee_advances',
			'employee_documents',
			'activity_logs',
			'customer_groups',
			'sales_reps',
			'crm_leads',
			'delivery_agents',
			'delivery_orders',
			'prescriptions',
			'quotations',
			'quotation_items',
			'purchase_orders',
			'purchase_order_items'
		];

		let channel = supabase.channel(`falcon-inventory-realtime-${orgId}`);

		for (const tableName of tablesToListen) {
			// فلترة على مستوى السيرفر: لا تصل أصلاً أحداث مؤسسات أخرى للجهاز.
			// organizations ليس لها org_id — نفلتر بمعرّف المؤسسة نفسها.
			const filter = tableName === 'organizations'
				? `id=eq.${orgId}`
				: TABLES_WITHOUT_ORG.has(tableName)
					? undefined
					: `org_id=eq.${orgId}`;
			channel = channel.on(
				'postgres_changes',
				{
					event: '*',
					schema: 'public',
					table: tableName,
					...(filter ? { filter } : {})
				},
				async (payload) => {
					await this.handleRealtimeEvent(tableName, payload, orgId);
				}
			);
		}

		channel.subscribe((status) => {
			this.isStarting = false;
			if (status === 'SUBSCRIBED') {
				this.isSubscribed = true;
			}
		});

		this.channel = channel;
	}

	/**
	 * معالجة الحدث اللحظي وتحديث Dexie محلياً
	 */
	private async handleRealtimeEvent(
		tableName: string,
		payload: { eventType: string; new: Record<string, unknown>; old: Record<string, unknown> },
		orgId: string
	): Promise<void> {
		syncTelemetry.record('realtime_events', 1, tableName, orgId);
		try {
			const { eventType, new: newRecord, old: oldRecord } = payload;
			const localTable = (
				db as unknown as Record<
					string,
					{
						put: (rec: unknown) => Promise<unknown>;
						delete: (id: unknown) => Promise<unknown>;
						get: (id: unknown) => Promise<unknown>;
					}
				>
			)[tableName];

			if (!localTable) return;

			const idToDelete = oldRecord?.id;
			const existingForDelete = idToDelete
				? ((await localTable.get(idToDelete)) as Record<string, unknown> | undefined)
				: undefined;

			if (TABLES_WITHOUT_ORG.has(tableName) && tableName !== 'organizations') {
				const eventRecord = eventType === 'DELETE' ? oldRecord : newRecord;
				if (!(await this.belongsToOrg(tableName, eventRecord, orgId, existingForDelete))) {
					return;
				}
			}

			if (eventType === 'DELETE') {
				if (idToDelete) {
					// حارس الدمج: لا نسمح لحدث حذف سحابي بمحو تعديل محلي لم يُرفع بعد
					// سواء كان السجل المحلي معلّماً أو كان له عنصر نشط في Outbox.
					const localStatus = existingForDelete?.sync_status;
					const hasDirtyLocalStatus =
						localStatus === 'pending' || localStatus === 'in_flight' || localStatus === 'failed';
					const queued = await db.sync_queue
						.where('entity_table')
						.equals(tableName)
						.and((item) => item.entity_id === String(idToDelete) && item.operation !== 'delete')
						.toArray();

					if (hasDirtyLocalStatus || queued.length > 0) {
						if (existingForDelete) {
							// مسار حل التعارض: نُبقي السجل ونعلّمه كفاشل ليظهر في
							// getFailedItems بدل ما يفضل مخفيًا إلى الأبد.
							await localTable.put({
								...existingForDelete,
								sync_status: 'failed',
								last_error: 'cloud_delete_conflict'
							});
						}

						// أوقف عناصر Outbox المقابلة أيضًا؛ حالة السجل المحلي وحدها
						// لا تمنع SyncQueueManager من رفع Payload قديم وإعادة إنشاء الصف.
						await Promise.all(
							queued.map((item) =>
								db.sync_queue.update(item.id, {
									status: 'failed',
									last_error: 'cloud_delete_conflict',
									updated_at: new Date().toISOString()
								})
							)
						);
						this.scheduleNotify();
						return;
					}
					const stopDelTimer = syncTelemetry.startTimer();
					await localTable.delete(idToDelete);
					syncTelemetry.record('local_write_duration', stopDelTimer(), tableName, orgId);
					this.scheduleNotify();
				}
				return;
			}

			if (eventType === 'INSERT' || eventType === 'UPDATE') {
				// التحقق من تبعية السجل للمؤسسة الحالية إن وجد حقل org_id
				if (newRecord.org_id && newRecord.org_id !== orgId) {
					return;
				}

				// حارس الدمج: لا نستبدل سجلاً محلياً عليه تغيير غير مُزامن (pending/in_flight/failed)
				const existingLocal = await localTable.get(newRecord.id);
				const localStatus = (existingLocal as { sync_status?: string } | undefined)?.sync_status;
				if (
					localStatus &&
					(localStatus === 'pending' || localStatus === 'in_flight' || localStatus === 'failed')
				) {
					return;
				}

				let recordToStore = { ...newRecord, sync_status: 'synced' };

				// فك تشفير الخصائص الموسعة للأصناف
				if (tableName === 'products') {
					recordToStore = unpackCloudProduct(recordToStore) as typeof recordToStore;
				}

				// تحديث محلي مباشر بدون إدخال في طابور المزامنة لتفادي التكرار اللانهائي
				const stopPutTimer = syncTelemetry.startTimer();
				await localTable.put(recordToStore);
				syncTelemetry.record('local_write_duration', stopPutTimer(), tableName, orgId);
				this.scheduleNotify();

				// إذا كان الحدث في إعدادات المؤسسة ويخص أنواع المنتجات، نحدث جدول product_types محلياً
				if (
					tableName === 'app_settings' &&
					newRecord.id === 'custom_product_types' &&
					typeof newRecord.value === 'string'
				) {
					try {
						const types = JSON.parse(newRecord.value);
						if (Array.isArray(types)) {
							await db.product_types.bulkPut(types.map((t) => ({ ...t, sync_status: 'synced' })));
						}
					} catch (e) {
						console.warn('[RealtimeSyncListener] Error parsing realtime custom_product_types:', e);
					}
				}
			}
		} catch (err) {
			console.error(`[RealtimeSyncListener] Error handling event on ${tableName}:`, err);
		}
	}

	/**
	 * إيقاف الاستماع
	 */
	public stop(): void {
		if (this.channel) {
			supabase.removeChannel(this.channel).catch(console.error);
			this.channel = null;
		}
		if (this.notifyTimer) {
			clearTimeout(this.notifyTimer);
			this.notifyTimer = null;
		}
		this.isSubscribed = false;
		this.isStarting = false;
		this.currentOrgId = null;
	}
}

export const realtimeSyncListener = RealtimeSyncListener.getInstance();
