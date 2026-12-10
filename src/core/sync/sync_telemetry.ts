/**
 * 🦅 Falcon ERP - Lightweight Local Sync Telemetry
 *
 * قياسات محلية خفيفة لتشخيص أداء المزامنة (Pull / Push / Realtime / IndexedDB)
 * على جهاز العميل دون إرسال أي بيانات للسحابة ودون تسجيل أي Payload أو بيانات عملاء.
 */

export type SyncTelemetryMetric =
	| 'pullAll_duration'
	| 'table_pull_duration'
	| 'pulled_rows'
	| 'pull_errors'
	| 'queue_pending'
	| 'queue_oldest_age'
	| 'push_duration'
	| 'realtime_events'
	| 'realtime_notify_count'
	| 'sync_lock_skips'
	| 'pull_skipped_or_queued'
	| 'pull_watermark_lag'
	| 'local_write_duration';

export interface DurationStats {
	count: number;
	totalMs: number;
	maxMs: number;
	lastMs: number;
}

export interface TelemetryWindow {
	startedAt: string;
	orgRef?: string;
	counters: Record<string, number>;
	durations: Record<string, DurationStats>;
	gauges: Record<string, number>;
	byTable: Record<
		string,
		{
			counters: Record<string, number>;
			durations: Record<string, DurationStats>;
		}
	>;
}

export interface TelemetrySnapshot {
	schemaVersion: 1;
	deviceId: string;
	generatedAt: string;
	windowDurationMs: number;
	maxWindows: number;
	windows: TelemetryWindow[];
}

const STORAGE_KEY = 'falcon_sync_telemetry_v1';
const DEVICE_ID_KEY = 'falcon_sync_device_id_v1';
const WINDOW_MS = 60_000;
const MAX_WINDOWS = 50;
const PERSIST_DEBOUNCE_MS = 500;

const DURATION_METRICS = new Set<SyncTelemetryMetric>([
	'pullAll_duration',
	'table_pull_duration',
	'push_duration',
	'local_write_duration'
]);

const GAUGE_METRICS = new Set<SyncTelemetryMetric>([
	'queue_pending',
	'queue_oldest_age',
	'pull_watermark_lag'
]);

const SAFE_TABLE_NAME = /^[a-z0-9_]{1,64}$/i;

function nowMs(): number {
	if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
		return performance.now();
	}
	return Date.now();
}

/**
 * تحويل orgId إلى معرف محلي مقنّع (FNV-1a) حتى لا يتسرب معرف المؤسسة
 * الحقيقي عند مشاركة ملف التشخيص.
 */
export function maskOrgId(orgId?: string): string | undefined {
	if (!orgId) return undefined;
	let h1 = 0x811c9dc5;
	let h2 = 0x811c9dc5;
	for (let i = 0; i < orgId.length; i++) {
		const c = orgId.charCodeAt(i);
		h1 ^= c;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= c ^ (i & 0xff);
		h2 = Math.imul(h2, 0x01000193);
	}
	const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
	const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
	return `org_${hex1}${hex2}`;
}

function getStorage(): Storage | null {
	try {
		if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
			return globalThis.localStorage;
		}
	} catch {
		// تجاهل في البيئات المقيدة
	}
	return null;
}

function generateLocalId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function updateDuration(
	map: Record<string, DurationStats>,
	name: string,
	valueMs: number
): void {
	const safeVal = Number.isFinite(valueMs) && valueMs >= 0 ? Math.round(valueMs * 100) / 100 : 0;
	const existing = map[name];
	if (!existing) {
		map[name] = {
			count: 1,
			totalMs: safeVal,
			maxMs: safeVal,
			lastMs: safeVal
		};
		return;
	}
	existing.count += 1;
	existing.totalMs = Math.round((existing.totalMs + safeVal) * 100) / 100;
	if (safeVal > existing.maxMs) existing.maxMs = safeVal;
	existing.lastMs = safeVal;
}

export class SyncTelemetry {
	private static instance: SyncTelemetry;
	private deviceId = '';
	private windows: TelemetryWindow[] = [];
	private loaded = false;
	private persistTimer: ReturnType<typeof setTimeout> | null = null;

	private constructor() {}

	public static getInstance(): SyncTelemetry {
		if (!SyncTelemetry.instance) {
			SyncTelemetry.instance = new SyncTelemetry();
		}
		return SyncTelemetry.instance;
	}

	private ensureLoaded(): void {
		if (this.loaded) return;
		this.loaded = true;

		const storage = getStorage();
		if (!storage) {
			this.deviceId = generateLocalId();
			this.windows = [];
			return;
		}

		try {
			const storedDeviceId = storage.getItem(DEVICE_ID_KEY);
			if (storedDeviceId) {
				this.deviceId = storedDeviceId;
			} else {
				this.deviceId = generateLocalId();
				storage.setItem(DEVICE_ID_KEY, this.deviceId);
			}

			const raw = storage.getItem(STORAGE_KEY);
			if (raw) {
				const parsed = JSON.parse(raw) as { deviceId?: string; windows?: TelemetryWindow[] };
				if (Array.isArray(parsed.windows)) {
					this.windows = parsed.windows.slice(-MAX_WINDOWS);
				}
			}
		} catch {
			this.deviceId = this.deviceId || generateLocalId();
			this.windows = [];
		}
	}

	private getOrCreateWindow(orgId?: string): TelemetryWindow {
		this.ensureLoaded();
		const now = Date.now();
		const bucketStartMs = Math.floor(now / WINDOW_MS) * WINDOW_MS;
		const bucketIso = new Date(bucketStartMs).toISOString();
		const maskedOrg = maskOrgId(orgId);

		let current = this.windows[this.windows.length - 1];
		if (!current || current.startedAt !== bucketIso || (maskedOrg && current.orgRef && current.orgRef !== maskedOrg)) {
			current = {
				startedAt: bucketIso,
				...(maskedOrg ? { orgRef: maskedOrg } : {}),
				counters: {},
				durations: {},
				gauges: {},
				byTable: {}
			};
			this.windows.push(current);
			if (this.windows.length > MAX_WINDOWS) {
				this.windows.splice(0, this.windows.length - MAX_WINDOWS);
			}
		} else if (maskedOrg && !current.orgRef) {
			current.orgRef = maskedOrg;
		}
		return current;
	}

	private schedulePersist(): void {
		if (this.persistTimer) return;
		this.persistTimer = setTimeout(() => {
			this.persistTimer = null;
			this.flush();
		}, PERSIST_DEBOUNCE_MS);
		if (typeof this.persistTimer === 'object' && 'unref' in this.persistTimer) {
			(this.persistTimer as { unref: () => void }).unref();
		}
	}

	public flush(): void {
		if (this.persistTimer) {
			clearTimeout(this.persistTimer);
			this.persistTimer = null;
		}
		this.ensureLoaded();
		const storage = getStorage();
		if (!storage) return;
		try {
			storage.setItem(
				STORAGE_KEY,
				JSON.stringify({
					schemaVersion: 1,
					deviceId: this.deviceId,
					windows: this.windows.slice(-MAX_WINDOWS)
				})
			);
		} catch {
			// تجاهل امتلاء localStorage مع قص النوافذ
			try {
				this.windows = this.windows.slice(-Math.max(1, Math.floor(MAX_WINDOWS / 2)));
				storage.setItem(
					STORAGE_KEY,
					JSON.stringify({
						schemaVersion: 1,
						deviceId: this.deviceId,
						windows: this.windows
					})
				);
			} catch {
				// Ignore
			}
		}
	}

	/**
	 * تسجيل مؤشر رقمي واحد — متزامن بالكامل بدون await ولا I/O فوري.
	 */
	public record(
		name: SyncTelemetryMetric,
		value: number,
		table?: string,
		orgId?: string
	): void {
		if (!Number.isFinite(value)) return;
		const win = this.getOrCreateWindow(orgId);
		const safeTable = table && SAFE_TABLE_NAME.test(table) ? table : undefined;

		if (DURATION_METRICS.has(name)) {
			updateDuration(win.durations, name, value);
			if (safeTable) {
				const tbl = (win.byTable[safeTable] ??= { counters: {}, durations: {} });
				updateDuration(tbl.durations, name, value);
			}
		} else if (GAUGE_METRICS.has(name)) {
			const rounded = Math.max(0, Math.round(value));
			win.gauges[name] = rounded;
			const maxKey = `${name}_max`;
			win.gauges[maxKey] = Math.max(win.gauges[maxKey] ?? 0, rounded);
		} else {
			win.counters[name] = (win.counters[name] ?? 0) + value;
			if (safeTable) {
				const tbl = (win.byTable[safeTable] ??= { counters: {}, durations: {} });
				tbl.counters[name] = (tbl.counters[name] ?? 0) + value;
			}
		}

		this.schedulePersist();
	}

	/** بدء مؤقت خفيف لقياس زمن تنفيذ عملية. */
	public startTimer(): () => number {
		const t0 = nowMs();
		return () => Math.max(0, nowMs() - t0);
	}

	public snapshot(): TelemetrySnapshot {
		this.flush();
		return {
			schemaVersion: 1,
			deviceId: this.deviceId,
			generatedAt: new Date().toISOString(),
			windowDurationMs: WINDOW_MS,
			maxWindows: MAX_WINDOWS,
			windows: this.windows.map((w) => ({
				...w,
				counters: { ...w.counters },
				durations: { ...w.durations },
				gauges: { ...w.gauges },
				byTable: { ...w.byTable }
			}))
		};
	}

	public getSummary(): {
		windowCount: number;
		totalPulls: number;
		lastPullMs: number | null;
		totalPullErrors: number;
		totalRealtimeEvents: number;
		totalRealtimeNotifies: number;
		latestQueuePending: number | null;
	} {
		this.ensureLoaded();
		let totalPulls = 0;
		let lastPullMs: number | null = null;
		let totalPullErrors = 0;
		let totalRealtimeEvents = 0;
		let totalRealtimeNotifies = 0;
		let latestQueuePending: number | null = null;

		for (const w of this.windows) {
			const p = w.durations.pullAll_duration;
			if (p) {
				totalPulls += p.count;
				lastPullMs = p.lastMs;
			}
			totalPullErrors += w.counters.pull_errors ?? 0;
			totalRealtimeEvents += w.counters.realtime_events ?? 0;
			totalRealtimeNotifies += w.counters.realtime_notify_count ?? 0;
			if (typeof w.gauges.queue_pending === 'number') {
				latestQueuePending = w.gauges.queue_pending;
			}
		}

		return {
			windowCount: this.windows.length,
			totalPulls,
			lastPullMs,
			totalPullErrors,
			totalRealtimeEvents,
			totalRealtimeNotifies,
			latestQueuePending
		};
	}

	public exportJson(): string {
		return JSON.stringify(this.snapshot(), null, 2);
	}

	public clear(): void {
		if (this.persistTimer) {
			clearTimeout(this.persistTimer);
			this.persistTimer = null;
		}
		this.windows = [];
		this.loaded = true;
		const storage = getStorage();
		if (storage) {
			try {
				storage.removeItem(STORAGE_KEY);
			} catch {
				// Ignore
			}
		}
	}
}

export const syncTelemetry = SyncTelemetry.getInstance();
