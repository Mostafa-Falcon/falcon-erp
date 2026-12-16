import Dexie from 'dexie';
import { db } from '@/core/db/app_database';
import { supabase, isSupabaseConfigured } from '@/core/supabase/supabase_client';
import { networkListener } from './network_listener';
import { unpackCloudProduct } from './sync_coordinator';
import { notifyCloudDataChanged } from './sync_events';
import { syncTelemetry } from './sync_telemetry';

/**
 * 🦅 Falcon ERP - Cloud Pull Sync Service
 * Pulls new / modified records from Supabase into local Dexie.js with delta timestamp filtering.
 */

/**
 * جداول الرأسية التي تملك org_id + عمود تاريخ للمزامنة التفاضلية.
 * القيمة هي اسم عمود التاريخ (بالنسبة لعملية التحديث).
 */
const PARENT_TABLES: Record<string, string> = {
	organizations: 'updated_at',
	branches: 'updated_at',
	departments: 'updated_at',
	users: 'updated_at',
	app_settings: 'updated_at',
	warehouses: 'updated_at',
	treasuries: 'updated_at',
	units: 'updated_at',
	product_categories: 'updated_at',
	product_brands: 'updated_at',
	products: 'updated_at',
	product_units: 'updated_at',
	product_batches: 'updated_at',
	stock_levels: 'updated_at',
	inventory_transactions: 'created_at',
	stock_transfers: 'updated_at',
	contacts: 'updated_at',
	contact_transactions: 'created_at',
	expense_categories: 'updated_at',
	expenses: 'created_at',
	financial_vouchers: 'created_at',
	owner_loans: 'updated_at',
	accounts: 'updated_at',
	journal_entries: 'created_at',
	cashier_shifts: 'opened_at',
	sales_invoices: 'updated_at',
	sales_returns: 'created_at',
	purchase_invoices: 'updated_at',
	purchase_returns: 'updated_at',
	stocktake_sessions: 'created_at',
	employee_attendance: 'updated_at',
	salary_statements: 'updated_at',
	employee_leaves: 'updated_at',
	employee_advances: 'updated_at',
	employee_documents: 'updated_at',
	activity_logs: 'created_at',
	customer_groups: 'updated_at',
	sales_reps: 'updated_at',
	crm_leads: 'updated_at',
	delivery_agents: 'updated_at',
	delivery_orders: 'updated_at',
	prescriptions: 'created_at',
	quotations: 'updated_at',
	purchase_orders: 'updated_at',
	// Newer vertical modules must participate in account bootstrap and regular reconciliation.
	product_serials: 'updated_at',
	maintenance_tickets: 'updated_at',
	digital_wallet_transactions: 'updated_at',
	installment_plans: 'updated_at',
	installment_schedules: 'updated_at',
	guarantors: 'updated_at',
	restaurant_tables: 'updated_at',
	order_modifiers: 'updated_at'
};

/**
 * جداول صغيرة تُسحب بالكامل كل دورة لأن خرزة التفاضل لا تلتقط كل التحديثات
 * (مثال: cashier_shifts تتحدث عبر closed_at وليس opened_at).
 * القيمة هي عمود الترتيب الأمن لسحب الصفحات.
 */
const FULL_REFRESH_TABLES: Record<string, string> = {
	cashier_shifts: 'opened_at'
};

/** الجداول التابعة المفتوحة الآن مع عمود المفتاح الأجنبي المؤدي لجدول الرأس */
const CHILD_TABLES: Record<string, { childTable: string; fkColumn: string }> = {
	sales_invoices: { childTable: 'sales_invoice_items', fkColumn: 'invoice_id' },
	purchase_invoices: { childTable: 'purchase_invoice_items', fkColumn: 'invoice_id' },
	stock_transfers: { childTable: 'stock_transfer_items', fkColumn: 'transfer_id' },
	stocktake_sessions: { childTable: 'stocktake_items', fkColumn: 'session_id' },
	journal_entries: { childTable: 'journal_entry_lines', fkColumn: 'entry_id' },
	quotations: { childTable: 'quotation_items', fkColumn: 'quotation_id' },
	purchase_orders: { childTable: 'purchase_order_items', fkColumn: 'po_id' },
	maintenance_tickets: { childTable: 'maintenance_ticket_items', fkColumn: 'ticket_id' }
};

const PAGE_SIZE = 500;
const PULL_CONCURRENCY = 6;
const CHILD_PULL_CONCURRENCY = 4;
/** نافذة تعويضية للجداول التابعة التي لا تُحدّث تاريخ الأب عند تعديل بنودها. */
const CHILD_LOOKBACK_MS = 5 * 60 * 1000;
/** نافذة تعويضية للجداول الرأسية: التداخل وحده لا يضمن عدم فقد معاملة متأخرة. */
const PARENT_LOOKBACK_MS = 5 * 60 * 1000;
/** تداخل آمن عند حفظ مؤشر السحب لتفادي فقد صفوف بنفس التاريخ. */
const WATERMARK_OVERLAP_MS = 2000;

/**
 * Local-only shield columns (NOT yet in the remote Supabase schema).
 *
 * These carry owner-entered level names and per-level quantities plus
 * denormalized display snapshots (مستوردة من منهجية pharmacy_system):
 * - product_units: unit_name / level_order / available_quantity
 * - product_batches: unit_id / unit_name / level_quantity
 * - inventory_transactions: product_name / unit_name / level_quantity /
 * batch_number / expiry_date / prev_quantity /
 * new_quantity / reference_number
 *
 * These fields ARE now also hosted in the remote schema (migration 12); during
 * a cloud pull they are still PRESERVED here when the fetched record does not
 * carry them, so offline display snapshots survive re-pulls of legacy rows and
 * the local value is never wiped by an older cloud record.
 */
const SHIELD_COLUMNS: Record<string, readonly string[]> = {
	product_units: ['unit_name', 'level_order', 'available_quantity'],
	product_batches: ['unit_id', 'unit_name', 'level_quantity'],
	inventory_transactions: [
		'product_name',
		'unit_name',
		'level_quantity',
		'batch_number',
		'expiry_date',
		'prev_quantity',
		'new_quantity',
		'reference_number'
	]
};

async function runWithConcurrency<T>(
	items: readonly T[],
	limit: number,
	worker: (item: T) => Promise<void>
): Promise<void> {
	if (items.length === 0) return;
	let cursor = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (cursor < items.length) {
			const idx = cursor++;
			await worker(items[idx]);
		}
	});
	await Promise.all(workers);
}

export class PullSyncService {
	/** Single-flight لكل مؤسسة: الطلب أثناء السحب ينتظر نفس الـ Promise ولا يُسقط. */
	private static activePulls = new Map<string, Promise<Record<string, number>>>();
	private static pendingReruns = new Set<string>();

	/**
	 * Promise واحد لكل مؤسسة يظل في حلقة طالما توجد طلبات معلقة.
	 * أي مستدعٍ أثناء الدورة ينتظر نفس الـ Promise — الذي يُكمل كل عمليات
	 * إعادة التشغيل — بدل استلام promise للدورة الأولى فقط.
	 */
	public static pullAll(orgId: string): Promise<Record<string, number>> {
		const active = this.activePulls.get(orgId);
		if (active) {
			this.pendingReruns.add(orgId);
			syncTelemetry.record('sync_lock_skips', 1, undefined, orgId);
			syncTelemetry.record('pull_skipped_or_queued', 1, undefined, orgId);
			return active;
		}

		const holder: { run?: Promise<Record<string, number>> } = {};
		const run = (async () => {
			await Promise.resolve();
			let combined: Record<string, number> = {};
			try {
				for (;;) {
					this.pendingReruns.delete(orgId);
					const one = await this.pullOnce(orgId);
					combined = { ...combined, ...one };

					// لا يوجد await بين فحص الطلب المعلق وإزالة القفل؛
					// لذلك إما يُلتقط الطلب في هذه الدورة أو يبدأ دورة جديدة بعد التحرير.
					if (this.pendingReruns.has(orgId)) continue;
					if (this.activePulls.get(orgId) === holder.run) {
						this.activePulls.delete(orgId);
					}
					return combined;
				}
			} finally {
				// لا تحذف قفلًا أحدث إذا بدأت دورة جديدة بعد تحرير القفل الحالي.
				if (this.activePulls.get(orgId) === holder.run) {
					this.activePulls.delete(orgId);
				}
				this.pendingReruns.delete(orgId);
			}
		})();
		holder.run = run;
		this.activePulls.set(orgId, run);
		return run;
	}

	private static async pullOnce(orgId: string): Promise<Record<string, number>> {
		return Dexie.ignoreTransaction(async () => {
			if (!networkListener.getStatus() || !isSupabaseConfigured()) {
				syncTelemetry.record('pull_skipped_or_queued', 1, undefined, orgId);
				return {};
			}

			const stopPullAllTimer = syncTelemetry.startTimer();
			const results: Record<string, number> = {};
			const pulledParentIds: Record<string, string[]> = {};

			try {
				const parentEntries = Object.entries(PARENT_TABLES).filter(
					([tableName]) => !FULL_REFRESH_TABLES[tableName]
				);
				await runWithConcurrency(parentEntries, PULL_CONCURRENCY, async ([tableName, deltaColumn]) => {
					const stopTableTimer = syncTelemetry.startTimer();
					try {
						const { count, ids } = await this.pullTable(tableName, orgId, deltaColumn);
						results[tableName] = count;
						syncTelemetry.record('table_pull_duration', stopTableTimer(), tableName, orgId);
						if (count > 0) {
							syncTelemetry.record('pulled_rows', count, tableName, orgId);
						}
						if (ids.length > 0) {
							pulledParentIds[tableName] = ids;
						}
					} catch (e) {
						syncTelemetry.record('table_pull_duration', stopTableTimer(), tableName, orgId);
						syncTelemetry.record('pull_errors', 1, tableName, orgId);
						console.error(`Error pulling table ${tableName}:`, e);
						throw e;
					}
				});

				// سحب الجداول صغيرة الحجم بالكامل (لا خرزة تفاضلية)
				await runWithConcurrency(
					Object.entries(FULL_REFRESH_TABLES),
					PULL_CONCURRENCY,
					async ([tableName, orderColumn]) => {
						const stopFullTimer = syncTelemetry.startTimer();
						try {
							const count = await this.pullFull(tableName, orgId, orderColumn);
							results[tableName] = count;
							syncTelemetry.record('table_pull_duration', stopFullTimer(), tableName, orgId);
							if (count > 0) {
								syncTelemetry.record('pulled_rows', count, tableName, orgId);
							}
						} catch (e) {
							syncTelemetry.record('table_pull_duration', stopFullTimer(), tableName, orgId);
							syncTelemetry.record('pull_errors', 1, tableName, orgId);
							console.error(`Error pulling full table ${tableName}:`, e);
							throw e;
						}
					}
				);

				// سحب الجداول التابعة: لا نعتمد على تغيّر الأب وحده — نضيف نافذة
				// lookback لالتقاط بنود عُدّلت دون تحديث تاريخ الأب.
				const lookbackIso = new Date(Date.now() - CHILD_LOOKBACK_MS).toISOString();
				await runWithConcurrency(
					Object.entries(CHILD_TABLES),
					CHILD_PULL_CONCURRENCY,
					async ([parentTable, childConfig]) => {
						let parentIds = pulledParentIds[parentTable] || [];
						try {
							const deltaColumn = PARENT_TABLES[parentTable];
							if (deltaColumn) {
								const { data, error } = await supabase
									.from(parentTable)
									.select('id')
									.eq('org_id', orgId)
									.gt(deltaColumn, lookbackIso)
									.order('id', { ascending: true })
									.limit(500);
								if (error) throw error;
								const recentIds = (data || []).map((r) => r.id as string);
								parentIds = Array.from(new Set([...parentIds, ...recentIds]));
							}
						} catch (e) {
							syncTelemetry.record('pull_errors', 1, childConfig.childTable, orgId);
							console.error(`[PullSync] child lookback failed for ${parentTable}:`, e);
							throw e;
						}
						if (parentIds.length === 0) return;
						const stopChildTimer = syncTelemetry.startTimer();
						try {
							const count = await this.pullChildren(
								childConfig.childTable,
								childConfig.fkColumn,
								parentIds
							);
							results[childConfig.childTable] = count;
							syncTelemetry.record(
								'table_pull_duration',
								stopChildTimer(),
								childConfig.childTable,
								orgId
							);
							if (count > 0) {
								syncTelemetry.record('pulled_rows', count, childConfig.childTable, orgId);
							}
						} catch (e) {
							syncTelemetry.record(
								'table_pull_duration',
								stopChildTimer(),
								childConfig.childTable,
								orgId
							);
							syncTelemetry.record('pull_errors', 1, childConfig.childTable, orgId);
							console.error(`Error pulling children for ${childConfig.childTable}:`, e);
							throw e;
						}
					}
				);

				// إشعار واحد بعد انتهاء الدورة بدل إشعار بعد كل جدول.
				notifyCloudDataChanged();
				return results;
			} finally {
				syncTelemetry.record('pullAll_duration', stopPullAllTimer(), undefined, orgId);
			}
		});
	}

	private static async getAppSettingSafe(id: string): Promise<{ value?: string } | undefined> {
		try {
			if (!db.isOpen()) {
				await db.open().catch(() => {});
			}
			return await db.app_settings.get(id);
		} catch {
			return undefined;
		}
	}

	private static async putAppSettingSafe(id: string, orgId: string, value: string): Promise<void> {
		try {
			if (!db.isOpen()) {
				await db.open().catch(() => {});
			}
			await db.app_settings.put({
				id,
				org_id: orgId,
				value,
				updated_at: new Date().toISOString(),
				sync_status: 'synced'
			});
		} catch {
			// Ignore
		}
	}

	private static async deleteAppSettingSafe(id: string): Promise<void> {
		try {
			if (!db.isOpen()) {
				await db.open().catch(() => {});
			}
			await db.app_settings.delete(id);
		} catch {
			// Ignore
		}
	}

	private static async pullTable(
		tableName: string,
		orgId: string,
		deltaColumn: string
	): Promise<{ count: number; ids: string[] }> {
		const localTable = (
			db as unknown as Record<
				string,
				{
					bulkGet: (keys: string[]) => Promise<unknown[]>;
					bulkPut: (records: unknown[]) => Promise<unknown>;
				}
			>
		)[tableName];
		if (!localTable) {
			return { count: 0, ids: [] };
		}

		const localSettingKey = `last_pull_${tableName}_${orgId}`;
		const migrationKey = `pull_engine_v2_reset_${tableName}_${orgId}`;
		const migrationDone = await this.getAppSettingSafe(migrationKey);

		let lastPullTimestamp = '1970-01-01T00:00:00.000Z';
		if (!migrationDone && (tableName === 'products' || CHILD_TABLES[tableName])) {
			await this.deleteAppSettingSafe(localSettingKey);
			await this.putAppSettingSafe(migrationKey, orgId, 'true');
		} else {
			const lastPullSetting = await this.getAppSettingSafe(localSettingKey);
			lastPullTimestamp = lastPullSetting?.value || '1970-01-01T00:00:00.000Z';
		}

		const collected: Record<string, unknown>[] = [];
		let newestDate: string | null = null;
		let from = 0;
		let pullFailed = false;

		for (;;) {
			let query = supabase
				.from(tableName)
				.select('*')
				.eq(tableName === 'organizations' ? 'id' : 'org_id', orgId);

			if (tableName !== 'organizations') {
				// نافذة تعويضة: أي صف كُتب بـ updated_at أقدم من الخرزة لكنه
				// والتزم بعدها يُعاد سحبه مع إزالة التكرار عبر bulkPut.
				const lookbackIso = new Date(Date.now() - PARENT_LOOKBACK_MS).toISOString();
				const effectiveSince = lastPullTimestamp < lookbackIso ? lastPullTimestamp : lookbackIso;
				query = query.gt(deltaColumn, effectiveSince);
			}

			const { data, error } = await query
				.order(deltaColumn, { ascending: true })
				.order('id', { ascending: true })
				.range(from, from + PAGE_SIZE - 1);
			if (error || !data) {
				// فشل صفحة — لا نرفع المؤشر حتى لو سحبنا بعض الصفوف.
				pullFailed = true;
				break;
			}
			if (data.length === 0) {
				break;
			}
			collected.push(...data);
			for (const row of data) {
				const ts = row[deltaColumn];
				if (typeof ts === 'string' && ts && (!newestDate || ts > newestDate)) {
					newestDate = ts;
				}
			}
			if (data.length < PAGE_SIZE) {
				break;
			}
			from += PAGE_SIZE;
		}

		if (pullFailed) {
			throw new Error(`[PullSync] Incomplete page fetch for ${tableName}; watermark unchanged`);
		}
		if (collected.length === 0) {
			return { count: 0, ids: [] };
		}

		await this.mergeIntoLocal(tableName, collected);

		// إذا كانت التحديثات تخص app_settings، نفك تشفير أنواع المنتجات المخصصة إن وجدت
		if (tableName === 'app_settings') {
			const typesSetting = collected.find((d) => d.id === 'custom_product_types');
			if (typesSetting && typeof typesSetting.value === 'string' && typesSetting.value) {
				try {
					const types = JSON.parse(typesSetting.value);
					if (Array.isArray(types) && types.length > 0) {
						await db.product_types.bulkPut(types.map((t) => ({ ...t, sync_status: 'synced' })));
					}
				} catch (e) {
					console.warn('[PullSync] Error unpacking custom_product_types:', e);
				}
			}
		}

		// لا نرفع الخرزة إلا بعد نجاح كل الصفحات، ومع تداخل آمن يمنع فقد
		// صفوف تشترك في نفس التاريخ مع آخر صف تم سحبه.
		if (newestDate && !pullFailed) {
			const newestMs = new Date(newestDate).getTime();
			const safeTimestamp = new Date(
				Math.max(0, newestMs - WATERMARK_OVERLAP_MS)
			).toISOString();
			await this.putAppSettingSafe(localSettingKey, orgId, safeTimestamp);
			if (Number.isFinite(newestMs)) {
				syncTelemetry.record(
					'pull_watermark_lag',
					Math.max(0, Date.now() - newestMs),
					tableName,
					orgId
				);
			}
		}

		return {
			count: collected.length,
			ids: collected.map((d) => d.id as string)
		};
	}

	private static async pullFull(
		tableName: string,
		orgId: string,
		orderColumn: string
	): Promise<number> {
		const localTable = (
			db as unknown as Record<
				string,
				{
					bulkGet: (keys: string[]) => Promise<unknown[]>;
					bulkPut: (records: unknown[]) => Promise<unknown>;
				}
			>
		)[tableName];
		if (!localTable) return 0;

		const collected: Record<string, unknown>[] = [];
		let from = 0;

		for (;;) {
			const query = supabase
				.from(tableName)
				.select('*')
				.eq('org_id', orgId)
				.order(orderColumn, { ascending: true })
				.order('id', { ascending: true })
				.range(from, from + PAGE_SIZE - 1);

			const { data, error } = await query;
			if (error) {
				throw new Error(`[PullSync] Full refresh failed for ${tableName}: ${error.message}`);
			}
			if (!data || data.length === 0) break;
			collected.push(...data);
			if (data.length < PAGE_SIZE) {
				break;
			}
			from += PAGE_SIZE;
		}

		if (collected.length === 0) {
			return 0;
		}

		await this.mergeIntoLocal(tableName, collected);
		return collected.length;
	}

	/**
	 * دمج السجلات السحابية مع حارس حماية:
	 * لا نستبدل أي سجل محلي عليه تغيير غير مُزامن (pending/in_flight/failed).
	 */
	private static async mergeIntoLocal(
		tableName: string,
		records: Record<string, unknown>[]
	): Promise<void> {
		const localTable = (
			db as unknown as Record<
				string,
				{
					bulkGet: (keys: string[]) => Promise<unknown[]>;
					bulkPut: (records: unknown[]) => Promise<unknown>;
				}
			>
		)[tableName];
		if (!localTable) return;

		const ids = records.map((r) => r.id as string);
		const existing = await localTable.bulkGet(ids);

		// Merge the shield columns in the SAME pass as the pending-guard so the
		// local/cloud record indices stay aligned.
		const toStore = records
			.map((rec, idx) => {
				const local = existing[idx] as
					(({ sync_status?: string } & Record<string, unknown>) | undefined) | undefined;
				if (!local) return { rec, keep: true };
				const status = local.sync_status;
				if (status === 'pending' || status === 'in_flight' || status === 'failed') {
					return { rec, keep: false };
				}
				// تجنّب كتابة IndexedDB زائدة إذا كان الصف متزامناً وبنفس updated_at تماماً
				if (
					status === 'synced' &&
					typeof rec.updated_at === 'string' &&
					rec.updated_at &&
					local.updated_at === rec.updated_at
				) {
					return { rec, keep: false };
				}
				const shield = SHIELD_COLUMNS[tableName];
				if (!shield) return { rec, keep: true };
				const merged: Record<string, unknown> = { ...rec };
				for (const col of shield) {
					if (rec[col] === undefined && local[col] !== undefined) {
						merged[col] = local[col];
					}
				}
				return { rec: merged, keep: true };
			})
			.filter((r) => r.keep)
			.map((r) => r.rec);

		if (toStore.length === 0) return;

		const recordsToStore = toStore.map((item) => ({
			...item,
			sync_status: 'synced'
		}));

		const stopWriteTimer = syncTelemetry.startTimer();
		if (tableName === 'products') {
			await localTable.bulkPut(recordsToStore.map((r) => unpackCloudProduct(r)));
		} else {
			await localTable.bulkPut(recordsToStore);
		}
		syncTelemetry.record('local_write_duration', stopWriteTimer(), tableName);
		// الإشعار يتم مرة واحدة في نهاية pullAll — لا بعد كل جدول.
	}

	/**
	 * Resets last pull timestamp in app_settings for one table or all tables.
	 */
	public static async resetLastPull(orgId: string, tableName?: string): Promise<void> {
		if (tableName) {
			const localSettingKey = `last_pull_${tableName}_${orgId}`;
			await db.app_settings.delete(localSettingKey);
		} else {
			for (const tName of Object.keys(PARENT_TABLES)) {
				const localSettingKey = `last_pull_${tName}_${orgId}`;
				await db.app_settings.delete(localSettingKey);
			}
		}
	}

	/**
	 * Forces a clean full re-pull of all remote records into local Dexie IndexedDB.
	 */
	public static async forcePullAll(orgId: string): Promise<Record<string, number>> {
		await this.resetLastPull(orgId);
		try {
			await Promise.all([
				db.products.clear(),
				db.product_units.clear(),
				db.stock_levels.clear(),
				db.product_batches.clear()
			]);
		} catch (e) {
			console.warn('Non-critical cleanup warning in forcePullAll:', e);
		}
		return await this.pullAll(orgId);
	}

	private static async pullChildren(
		childTable: string,
		fkColumn: string,
		parentIds: string[]
	): Promise<number> {
		const localTable = (
			db as unknown as Record<
				string,
				{
					bulkGet: (keys: string[]) => Promise<unknown[]>;
					bulkPut: (records: unknown[]) => Promise<unknown>;
					delete: (key: unknown) => Promise<unknown>;
					where: (field: string) => {
						anyOf: (ids: string[]) => { toArray: () => Promise<Array<{ id: string; sync_status?: string }>> };
					};
				}
			>
		)[childTable];
		if (!localTable || parentIds.length === 0) return 0;

		const FK_BATCH_SIZE = 100;
		let totalCount = 0;
		let fetchFailed = false;

		for (let i = 0; i < parentIds.length; i += FK_BATCH_SIZE) {
			const batchIds = parentIds.slice(i, i + FK_BATCH_SIZE);
			const collected: Record<string, unknown>[] = [];
			let from = 0;

			for (;;) {
				const query = supabase
					.from(childTable)
					.select('*')
					.in(fkColumn, batchIds)
					.order('id', { ascending: true })
					.range(from, from + PAGE_SIZE - 1);

				const { data, error } = await query;
				if (error || !data) {
					fetchFailed = true;
					break;
				}
				if (data.length === 0) {
					break;
				}
				collected.push(...data);
				if (data.length < PAGE_SIZE) {
					break;
				}
				from += PAGE_SIZE;
			}

			let mergeFailed = false;
			if (collected.length > 0) {
				try {
					await this.mergeIntoLocal(childTable, collected);
					totalCount += collected.length;
				} catch (e) {
					mergeFailed = true;
					console.error(`Error merging children for ${childTable}:`, e);
				}
			}

			// لا نحذف أي سجل محلي إلا بعد اكتمال كل الصفحات ونجاح الدمج.
			// سحب جزئي لا يثبت أن ما غاب عن النتيجة قد حُذف سحابيًا.
			if (fetchFailed || mergeFailed) {
				throw new Error(`[PullSync] Incomplete child fetch/merge for ${childTable}`);
			}
			try {
				const cloudIds = new Set(collected.map((r) => r.id as string));
				const localRows = await localTable.where(fkColumn).anyOf(batchIds).toArray();
				for (const row of localRows) {
					if (cloudIds.has(row.id)) continue;
					if (
						row.sync_status &&
						(row.sync_status === 'pending' ||
							row.sync_status === 'in_flight' ||
							row.sync_status === 'failed')
					) {
						continue;
					}
					await localTable.delete(row.id);
				}
			} catch (e) {
				console.warn(`[PullSync] child delete reconciliation failed for ${childTable}:`, e);
			}
		}

		return totalCount;
	}
}
