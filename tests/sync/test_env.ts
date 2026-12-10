export type RowRecord = Record<string, unknown> & { id: string };

export interface QueryCursor {
	and: (predicate: (row: RowRecord) => boolean) => QueryCursor;
	limit: (n: number) => QueryCursor;
	toArray: () => Promise<RowRecord[]>;
	first: () => Promise<RowRecord | undefined>;
	count: () => Promise<number>;
}

export class MemoryTable {
	public rows = new Map<string, RowRecord>();
	public bulkPutCalls = 0;

	public async get(id: unknown): Promise<RowRecord | undefined> {
		if (id === undefined || id === null) return undefined;
		const row = this.rows.get(String(id));
		return row ? { ...row } : undefined;
	}

	public async put(row: RowRecord): Promise<string> {
		this.rows.set(String(row.id), { ...row });
		return String(row.id);
	}

	public async add(row: RowRecord): Promise<string> {
		const key = String(row.id);
		if (this.rows.has(key)) {
			throw new Error(`Duplicate key in MemoryTable: ${key}`);
		}
		this.rows.set(key, { ...row });
		return key;
	}

	public async update(id: unknown, patch: Record<string, unknown>): Promise<number> {
		const key = String(id);
		const existing = this.rows.get(key);
		if (!existing) return 0;
		this.rows.set(key, { ...existing, ...patch });
		return 1;
	}

	public async delete(id: unknown): Promise<void> {
		this.rows.delete(String(id));
	}

	public async clear(): Promise<void> {
		this.rows.clear();
	}

	public async bulkGet(ids: unknown[]): Promise<Array<RowRecord | undefined>> {
		return Promise.all(ids.map((id) => this.get(id)));
	}

	public async bulkPut(records: RowRecord[]): Promise<void> {
		this.bulkPutCalls += 1;
		for (const rec of records) {
			this.rows.set(String(rec.id), { ...rec });
		}
	}

	public async toArray(): Promise<RowRecord[]> {
		return Array.from(this.rows.values()).map((r) => ({ ...r }));
	}

	public where(field: string): {
		equals: (val: unknown) => QueryCursor;
		anyOf: (vals: unknown[]) => QueryCursor;
	} {
		return {
			equals: (val: unknown) =>
				this.makeCursor((row) => row[field] === val),
			anyOf: (vals: unknown[]) => {
				const set = new Set(vals);
				return this.makeCursor((row) => set.has(row[field]));
			}
		};
	}

	public filter(predicate: (row: RowRecord) => boolean): QueryCursor {
		return this.makeCursor(predicate);
	}

	private makeCursor(basePredicate: (row: RowRecord) => boolean): QueryCursor {
		const predicates: Array<(row: RowRecord) => boolean> = [basePredicate];
		let maxLimit: number | null = null;

		const evaluate = (): RowRecord[] => {
			const matched: RowRecord[] = [];
			for (const row of this.rows.values()) {
				const copy = { ...row };
				if (predicates.every((p) => p(copy))) {
					matched.push(copy);
					if (maxLimit !== null && matched.length >= maxLimit) {
						break;
					}
				}
			}
			return matched;
		};

		const cursor: QueryCursor = {
			and: (predicate) => {
				predicates.push(predicate);
				return cursor;
			},
			limit: (n) => {
				maxLimit = n;
				return cursor;
			},
			toArray: async () => evaluate(),
			first: async () => evaluate()[0],
			count: async () => evaluate().length
		};
		return cursor;
	}
}

const KNOWN_TABLES = [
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
	'product_types',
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
	'purchase_order_items',
	'product_serials',
	'maintenance_tickets',
	'maintenance_ticket_items',
	'digital_wallet_transactions',
	'installment_plans',
	'installment_schedules',
	'guarantors',
	'restaurant_tables',
	'order_modifiers',
	'sync_queue'
] as const;

type TableMap = Record<string, MemoryTable>;

function createDbInstance(): TableMap & {
	isOpen: () => boolean;
	open: () => Promise<void>;
	transaction: (_mode: string, _tables: unknown, fn: () => Promise<unknown>) => Promise<unknown>;
} {
	const tables: TableMap = {};
	for (const name of KNOWN_TABLES) {
		tables[name] = new MemoryTable();
	}
	return Object.assign(tables, {
		isOpen: () => true,
		open: async () => {},
		transaction: async (_mode: string, _tables: unknown, fn: () => Promise<unknown>) => fn()
	});
}

export const db = createDbInstance();

export interface SupabaseQueryRequest {
	table: string;
	action: 'select' | 'upsert' | 'update' | 'delete';
	filters: Array<{ op: 'eq' | 'gt' | 'in'; col: string; val: unknown }>;
	orders: Array<{ col: string; ascending: boolean }>;
	range?: { from: number; to: number };
	limit?: number;
	payload?: unknown;
	options?: unknown;
}

export interface SupabaseResponse {
	data: unknown;
	error: { message: string } | null;
}

export type QueryHandler = (req: SupabaseQueryRequest) => Promise<SupabaseResponse> | SupabaseResponse;
export type RpcHandler = (fn: string, args: Record<string, unknown>) => Promise<SupabaseResponse> | SupabaseResponse;

export type RealtimeCallback = (payload: {
	eventType: string;
	new: Record<string, unknown>;
	old: Record<string, unknown>;
}) => Promise<void> | void;

export interface MockChannelRecord {
	name: string;
	listeners: Array<{
		table: string;
		filter?: string;
		callback: RealtimeCallback;
	}>;
	subscribeCalls: number;
}

const defaultQueryHandler: QueryHandler = async () => ({ data: [], error: null });
const defaultRpcHandler: RpcHandler = async () => ({ data: { ok: true }, error: null });

export const testEnvState: {
	configured: boolean;
	queryHandler: QueryHandler;
	rpcHandler: RpcHandler;
	channels: MockChannelRecord[];
} = {
	configured: true,
	queryHandler: defaultQueryHandler,
	rpcHandler: defaultRpcHandler,
	channels: []
};

export function resetTestEnv(): void {
	for (const name of KNOWN_TABLES) {
		const tbl = db[name];
		if (tbl instanceof MemoryTable) {
			tbl.rows.clear();
			tbl.bulkPutCalls = 0;
		}
	}
	testEnvState.configured = true;
	testEnvState.queryHandler = defaultQueryHandler;
	testEnvState.rpcHandler = defaultRpcHandler;
	testEnvState.channels = [];
}

class MockQueryBuilder implements PromiseLike<SupabaseResponse> {
	private req: SupabaseQueryRequest;

	public constructor(table: string, action: SupabaseQueryRequest['action'] = 'select', payload?: unknown, options?: unknown) {
		this.req = {
			table,
			action,
			filters: [],
			orders: [],
			payload,
			options
		};
	}

	public select(): this {
		return this;
	}

	public eq(col: string, val: unknown): this {
		this.req.filters.push({ op: 'eq', col, val });
		return this;
	}

	public gt(col: string, val: unknown): this {
		this.req.filters.push({ op: 'gt', col, val });
		return this;
	}

	public in(col: string, val: unknown[]): this {
		this.req.filters.push({ op: 'in', col, val });
		return this;
	}

	public order(col: string, opts?: { ascending?: boolean }): this {
		this.req.orders.push({ col, ascending: opts?.ascending !== false });
		return this;
	}

	public limit(n: number): this {
		this.req.limit = n;
		return this;
	}

	public range(from: number, to: number): this {
		this.req.range = { from, to };
		return this;
	}

	public maybeSingle(): Promise<SupabaseResponse> {
		return this.execute();
	}

	public upsert(payload: unknown, options?: unknown): MockQueryBuilder {
		return new MockQueryBuilder(this.req.table, 'upsert', payload, options);
	}

	public update(payload: unknown): MockQueryBuilder {
		return new MockQueryBuilder(this.req.table, 'update', payload);
	}

	public delete(): MockQueryBuilder {
		return new MockQueryBuilder(this.req.table, 'delete');
	}

	private async execute(): Promise<SupabaseResponse> {
		return testEnvState.queryHandler(this.req);
	}

	public then<TResult1 = SupabaseResponse, TResult2 = never>(
		onfulfilled?: ((value: SupabaseResponse) => TResult1 | PromiseLike<TResult1>) | null,
		onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
	): Promise<TResult1 | TResult2> {
		return this.execute().then(onfulfilled, onrejected);
	}
}

export const supabaseUrl = 'https://test.supabase.co';
export const supabaseAnonKey = 'test-anon-key';
export const FALCON_ORG_TOKEN_HEADER = 'x-falcon-org-token';

export const isSupabaseConfigured = (): boolean => testEnvState.configured;
export const getOrgTransportToken = (): string | null => 'test-token';
export const setOrgTransportToken = (): void => {};
export const restoreOrgTransportToken = async (): Promise<void> => {};
export const generateOrgTransportToken = (): string => 'test-token';

export const supabase = {
	from: (table: string) => new MockQueryBuilder(table),
	rpc: async (fn: string, args: Record<string, unknown> = {}) => testEnvState.rpcHandler(fn, args),
	channel: (name: string) => {
		const record: MockChannelRecord = { name, listeners: [], subscribeCalls: 0 };
		testEnvState.channels.push(record);
		const channelObj = {
			on: (
				_type: string,
				spec: { table: string; filter?: string },
				callback: RealtimeCallback
			) => {
				record.listeners.push({
					table: spec.table,
					filter: spec.filter,
					callback
				});
				return channelObj;
			},
			subscribe: (cb?: (status: string) => void) => {
				record.subscribeCalls += 1;
				if (cb) cb('SUBSCRIBED');
				return channelObj;
			}
		};
		return channelObj;
	},
	removeChannel: async () => {},
	auth: {
		getSession: async () => ({ data: { session: null } }),
		signOut: async () => ({}),
		signInWithPassword: async () => ({ data: { session: null }, error: null }),
		signUp: async () => ({ data: { session: null }, error: null })
	}
};
