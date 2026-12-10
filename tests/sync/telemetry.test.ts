import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { db, resetTestEnv, testEnvState } from './test_env';
import { PullSyncService } from '../../src/core/sync/pull_sync_service';
import { realtimeSyncListener } from '../../src/core/sync/realtime_sync_listener';
import { syncCoordinator } from '../../src/core/sync/sync_coordinator';
import { syncTelemetry, maskOrgId } from '../../src/core/sync/sync_telemetry';

function installMockLocalStorage() {
	const store = new Map<string, string>();
	const mock = {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => {
			store.set(k, v);
		},
		removeItem: (k: string) => {
			store.delete(k);
		},
		clear: () => store.clear(),
		key: (i: number) => Array.from(store.keys())[i] ?? null,
		get length() {
			return store.size;
		}
	};
	Object.defineProperty(globalThis, 'localStorage', {
		value: mock,
		configurable: true,
		writable: true
	});
	return store;
}

describe('Phase 2 Telemetry Suite', () => {
	let store: Map<string, string>;

	beforeEach(() => {
		resetTestEnv();
		realtimeSyncListener.stop();
		store = installMockLocalStorage();
		syncTelemetry.clear();
	});

	afterEach(() => {
		realtimeSyncListener.stop();
		syncTelemetry.clear();
	});

	it('captures all 13 sync metrics across Pull, Push, Queue, and Realtime without leaking raw orgId', async () => {
		const secretOrgId = '7902c35a-575b-49a4-8e6b-9425eca2c24a';

		// Seed one queue item + cloud rows
		await db.sync_queue.put({
			id: 'q-tel-1',
			entity_table: 'contacts',
			entity_id: 'c-1',
			operation: 'upsert',
			payload: JSON.stringify({
				id: 'c-1',
				org_id: secretOrgId,
				name: 'Sensitive Customer Name',
				phone: '01099999999'
			}),
			status: 'pending',
			retry_count: 0,
			last_error: null,
			created_at: new Date(Date.now() - 2500).toISOString(),
			updated_at: new Date().toISOString()
		});

		testEnvState.queryHandler = async (req) => {
			if (req.action === 'select' && req.table === 'products') {
				return {
					data: [
						{
							id: 'p-1',
							org_id: secretOrgId,
							name: 'Secret Product',
							updated_at: new Date(Date.now() - 5000).toISOString()
						}
					],
					error: null
				};
			}
			if (req.action === 'select' && req.table === 'brands_error_none') {
				return { data: [], error: null };
			}
			return { data: [], error: null };
		};

		// 1. Concurrent pullAll triggers sync_lock_skips + pull_skipped_or_queued + pullAll_duration + table_pull_duration + pulled_rows + pull_watermark_lag + local_write_duration
		await Promise.all([
			PullSyncService.pullAll(secretOrgId),
			PullSyncService.pullAll(secretOrgId)
		]);

		// 2. Pull error triggers pull_errors
		testEnvState.queryHandler = async (req) => {
			if (req.table === 'products') {
				return { data: null, error: { message: 'simulated pull err' } };
			}
			return { data: [], error: null };
		};
		await assert.rejects(() => PullSyncService.pullAll(secretOrgId));

		// 3. Push triggers queue_pending + queue_oldest_age + push_duration
		testEnvState.queryHandler = async () => ({ data: [], error: null });
		await syncCoordinator.triggerSync({ skipPull: true });

		// 4. Realtime triggers realtime_events + realtime_notify_count + local_write_duration
		realtimeSyncListener.start(secretOrgId);
		const ch = testEnvState.channels[0];
		const listener = ch.listeners.find((l) => l.table === 'products');
		assert.ok(listener);
		await listener.callback({
			eventType: 'UPDATE',
			new: {
				id: 'p-1',
				org_id: secretOrgId,
				name: 'Updated Secret Customer Item',
				updated_at: new Date().toISOString()
			},
			old: {}
		});
		// Wait for 300ms debounce notify
		await new Promise((r) => setTimeout(r, 360));

		const exported = syncTelemetry.exportJson();
		const parsed = JSON.parse(exported) as {
			deviceId: string;
			windows: Array<{
				orgRef?: string;
				counters: Record<string, number>;
				durations: Record<string, { count: number }>;
				gauges: Record<string, number>;
			}>;
		};

		assert.ok(parsed.deviceId.length > 0);
		assert.equal(parsed.windows.length, 1);
		const win = parsed.windows[0];

		// Privacy checks
		assert.equal(exported.includes(secretOrgId), false, 'Raw orgId must NOT appear in exported JSON');
		assert.equal(exported.includes('Sensitive Customer Name'), false, 'Payload text must NOT appear');
		assert.equal(exported.includes('01099999999'), false, 'Customer phone must NOT appear');
		assert.equal(win.orgRef, maskOrgId(secretOrgId));

		// Verify all 13 metrics exist
		assert.ok(win.durations.pullAll_duration?.count >= 1);
		assert.ok(win.durations.table_pull_duration?.count >= 1);
		assert.ok(win.durations.push_duration?.count >= 1);
		assert.ok(win.durations.local_write_duration?.count >= 1);
		assert.ok((win.counters.pulled_rows ?? 0) >= 1);
		assert.ok((win.counters.pull_errors ?? 0) >= 1);
		assert.ok((win.counters.realtime_events ?? 0) >= 1);
		assert.ok((win.counters.realtime_notify_count ?? 0) >= 1);
		assert.ok((win.counters.sync_lock_skips ?? 0) >= 1);
		assert.ok((win.counters.pull_skipped_or_queued ?? 0) >= 1);
		assert.ok(typeof win.gauges.queue_pending === 'number');
		assert.ok(typeof win.gauges.queue_oldest_age === 'number');
		assert.ok(typeof win.gauges.pull_watermark_lag === 'number');

		// Verify persisted to localStorage
		assert.ok(store.has('falcon_sync_telemetry_v1'));
	});

	it('caps stored windows at 50 and prunes oldest', () => {
		const realNow = Date.now;
		try {
			const base = 1_765_000_000_000;
			for (let i = 0; i < 65; i++) {
				Date.now = () => base + i * 60_000;
				syncTelemetry.record('realtime_events', 1, 'products', 'org-1');
			}
			const snap = syncTelemetry.snapshot();
			assert.equal(snap.windows.length, 50);
			// Oldest retained should be window #15 (65 - 50)
			const expectedFirstIso = new Date(Math.floor((base + 15 * 60_000) / 60_000) * 60_000).toISOString();
			assert.equal(snap.windows[0].startedAt, expectedFirstIso);
		} finally {
			Date.now = realNow;
		}
	});
});
