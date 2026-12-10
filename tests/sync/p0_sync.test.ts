import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { db, resetTestEnv, testEnvState, type RowRecord, type SupabaseQueryRequest } from './test_env';
import { PullSyncService } from '../../src/core/sync/pull_sync_service';
import { realtimeSyncListener } from '../../src/core/sync/realtime_sync_listener';
import { SyncQueueManager } from '../../src/core/sync/sync_queue_manager';
import { syncCoordinator } from '../../src/core/sync/sync_coordinator';
import { createReconcileController } from '../../src/core/sync/reconcile_controller';

function makeRows(prefix: string, count: number, extra: Record<string, unknown> = {}): RowRecord[] {
	const out: RowRecord[] = [];
	for (let i = 0; i < count; i++) {
		const idx = String(i).padStart(4, '0');
		out.push({
			id: `${prefix}-${idx}`,
			org_id: 'org-1',
			updated_at: `2026-12-10T10:00:${String(i % 60).padStart(2, '0')}.000Z`,
			created_at: `2026-12-10T10:00:${String(i % 60).padStart(2, '0')}.000Z`,
			...extra
		});
	}
	return out;
}

function makeDeferred<T = void>() {
	let resolve!: (val: T | PromiseLike<T>) => void;
	let reject!: (err: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe('P0 Sync Suite — Falcon ERP', () => {
	beforeEach(() => {
		resetTestEnv();
		realtimeSyncListener.stop();
	});

	afterEach(() => {
		realtimeSyncListener.stop();
	});

	describe('A. Single-flight PullSyncService.pullAll', () => {
		it('coalesces two concurrent requests for same org into shared promise + single rerun', async () => {
			let orgQueryCount = 0;
			const firstGate = makeDeferred<void>();

			testEnvState.queryHandler = async (req: SupabaseQueryRequest) => {
				if (req.table === 'organizations' && req.action === 'select') {
					orgQueryCount += 1;
					if (orgQueryCount === 1) {
						await firstGate.promise;
					}
					return {
						data: [{ id: 'org-1', name: 'Org 1', updated_at: '2026-12-10T10:00:00.000Z' }],
						error: null
					};
				}
				return { data: [], error: null };
			};

			const p1 = PullSyncService.pullAll('org-1');
			// Yield a microtask so pullOnce enters organizations query and awaits firstGate
			await new Promise((r) => setTimeout(r, 15));
			const p2 = PullSyncService.pullAll('org-1');

			assert.equal(p1, p2, 'Concurrent callers for same org should receive the same Promise');

			firstGate.resolve();
			const [r1, r2] = await Promise.all([p1, p2]);
			assert.equal(orgQueryCount, 2, 'Pending rerun should execute one follow-up pass');
			assert.equal(r1.organizations, 1);
			assert.equal(r2.organizations, 1);
		});

		it('coalesces multiple requests during an active cycle without dropping or multiplying passes', async () => {
			let cycleCount = 0;
			const gate = makeDeferred<void>();

			testEnvState.queryHandler = async (req) => {
				if (req.table === 'organizations') {
					cycleCount += 1;
					if (cycleCount === 1) {
						await gate.promise;
					}
					return { data: [{ id: 'org-1', updated_at: '2026-12-10T10:00:00.000Z' }], error: null };
				}
				return { data: [], error: null };
			};

			const p1 = PullSyncService.pullAll('org-1');
			await new Promise((r) => setTimeout(r, 15));
			const p2 = PullSyncService.pullAll('org-1');
			const p3 = PullSyncService.pullAll('org-1');
			const p4 = PullSyncService.pullAll('org-1');

			assert.equal(p1, p2);
			assert.equal(p2, p3);
			assert.equal(p3, p4);

			gate.resolve();
			await Promise.all([p1, p2, p3, p4]);
			assert.equal(cycleCount, 2, 'Multiple overlapping requests coalesce into 1 rerun');
		});

		it('captures a request arriving during the rerun pass', async () => {
			let cycleCount = 0;
			const gate1 = makeDeferred<void>();
			const gate2 = makeDeferred<void>();

			testEnvState.queryHandler = async (req) => {
				if (req.table === 'organizations') {
					cycleCount += 1;
					if (cycleCount === 1) await gate1.promise;
					if (cycleCount === 2) await gate2.promise;
					return { data: [{ id: 'org-1', updated_at: '2026-12-10T10:00:00.000Z' }], error: null };
				}
				return { data: [], error: null };
			};

			const p1 = PullSyncService.pullAll('org-1');
			await new Promise((r) => setTimeout(r, 15));
			const p2 = PullSyncService.pullAll('org-1'); // schedules rerun #2
			gate1.resolve();

			// Wait until rerun #2 is in-flight
			await new Promise((r) => setTimeout(r, 15));
			const p3 = PullSyncService.pullAll('org-1'); // arrives during rerun -> schedules rerun #3
			assert.equal(p3, p1);
			assert.equal(p2, p1);

			gate2.resolve();
			await p1;
			assert.equal(cycleCount, 3, 'Request during rerun triggers 3rd pass before shared promise settles');
		});

		it('cleans lock on mid-pull exception and allows subsequent pull to start fresh', async () => {
			let failNow = true;
			testEnvState.queryHandler = async (req) => {
				if (req.table === 'products' && failNow) {
					return { data: null, error: { message: 'boom products' } };
				}
				if (req.table === 'organizations') {
					return { data: [{ id: 'org-1', updated_at: '2026-12-10T10:00:00.000Z' }], error: null };
				}
				return { data: [], error: null };
			};

			await assert.rejects(() => PullSyncService.pullAll('org-1'), /Incomplete page fetch/);

			failNow = false;
			const res = await PullSyncService.pullAll('org-1');
			assert.equal(res.organizations, 1);
		});

		it('runs two different organizations in parallel independently', async () => {
			const orgAGate = makeDeferred<void>();
			const orgBStartedFirst = makeDeferred<void>();
			let orgBFinished = false;

			testEnvState.queryHandler = async (req) => {
				const orgFilter = req.filters.find((f) => f.op === 'eq' && (f.col === 'org_id' || f.col === 'id'));
				const org = orgFilter?.val;
				if (req.table === 'organizations') {
					if (org === 'org-A') {
						await orgAGate.promise;
					}
					return { data: [{ id: String(org), updated_at: '2026-12-10T10:00:00.000Z' }], error: null };
				}
				return { data: [], error: null };
			};

			const pA = PullSyncService.pullAll('org-A');
			const pB = PullSyncService.pullAll('org-B').then((r) => {
				orgBFinished = true;
				orgBStartedFirst.resolve();
				return r;
			});

			await orgBStartedFirst.promise;
			assert.equal(orgBFinished, true, 'org-B must complete while org-A is still blocked');
			orgAGate.resolve();
			const [resA, resB] = await Promise.all([pA, pB]);
			assert.equal(resA.organizations, 1);
			assert.equal(resB.organizations, 1);
		});
	});

	describe('B. Page failures never advance watermark, merge partial data, or delete children', () => {
		for (const failPage of ['first', 'middle', 'last'] as const) {
			it(`pullTable fails cleanly on ${failPage} page without merging or moving watermark`, async () => {
				const initialWatermark = '2026-12-09T00:00:00.000Z';
				await db.app_settings.put({
					id: 'last_pull_contacts_org-1',
					org_id: 'org-1',
					value: initialWatermark
				});

				const allContacts = makeRows('c', 1200, { name: 'Contact' });
				testEnvState.queryHandler = async (req) => {
					if (req.table === 'contacts' && req.range) {
						const { from, to } = req.range;
						if (failPage === 'first' && from === 0) {
							return { data: null, error: { message: 'page 1 failed' } };
						}
						if (failPage === 'middle' && from === 500) {
							return { data: null, error: { message: 'page 2 failed' } };
						}
						if (failPage === 'last' && from === 1000) {
							return { data: null, error: { message: 'page 3 failed' } };
						}
						return { data: allContacts.slice(from, to + 1), error: null };
					}
					return { data: [], error: null };
				};

				await assert.rejects(() => PullSyncService.pullAll('org-1'), /Incomplete page fetch/);

				assert.equal(db.contacts.rows.size, 0, 'Partial pages must NOT be written to Dexie');
				const wm = await db.app_settings.get('last_pull_contacts_org-1');
				assert.equal(wm?.value, initialWatermark, 'Watermark must remain unchanged on page failure');
			});
		}

		for (const failPage of ['first', 'middle', 'last'] as const) {
			it(`pullFull (cashier_shifts) fails cleanly on ${failPage} page without partial merge`, async () => {
				const allShifts = makeRows('sh', 1200, { opened_at: '2026-12-10T08:00:00.000Z' });
				testEnvState.queryHandler = async (req) => {
					if (req.table === 'cashier_shifts' && req.range) {
						const { from, to } = req.range;
						if (failPage === 'first' && from === 0) {
							return { data: null, error: { message: 'shift p1 fail' } };
						}
						if (failPage === 'middle' && from === 500) {
							return { data: null, error: { message: 'shift p2 fail' } };
						}
						if (failPage === 'last' && from === 1000) {
							return { data: null, error: { message: 'shift p3 fail' } };
						}
						return { data: allShifts.slice(from, to + 1), error: null };
					}
					return { data: [], error: null };
				};

				await assert.rejects(() => PullSyncService.pullAll('org-1'), /Full refresh failed/);
				assert.equal(db.cashier_shifts.rows.size, 0, 'Partial shifts must NOT be merged');
			});
		}

		for (const failPage of ['first', 'middle', 'last'] as const) {
			it(`pullChildren fails cleanly on ${failPage} page without deleting existing local children`, async () => {
				await db.sales_invoice_items.put({
					id: 'local-item-keep',
					invoice_id: 'inv-1',
					sync_status: 'synced'
				});

				const allItems = makeRows('it', 1200, { invoice_id: 'inv-1' });
				testEnvState.queryHandler = async (req) => {
					if (req.table === 'sales_invoices') {
						return { data: [{ id: 'inv-1', org_id: 'org-1', updated_at: '2026-12-10T10:00:00.000Z' }], error: null };
					}
					if (req.table === 'sales_invoice_items' && req.range) {
						const { from, to } = req.range;
						if (failPage === 'first' && from === 0) {
							return { data: null, error: { message: 'child p1 fail' } };
						}
						if (failPage === 'middle' && from === 500) {
							return { data: null, error: { message: 'child p2 fail' } };
						}
						if (failPage === 'last' && from === 1000) {
							return { data: null, error: { message: 'child p3 fail' } };
						}
						return { data: allItems.slice(from, to + 1), error: null };
					}
					return { data: [], error: null };
				};

				await assert.rejects(() => PullSyncService.pullAll('org-1'), /Incomplete child fetch/);
				const kept = await db.sales_invoice_items.get('local-item-keep');
				assert.ok(kept, 'Existing local child must NOT be deleted when child pagination fails');
			});
		}
	});

	describe('C. Realtime DELETE conflict vs Outbox', () => {
		function getListenerFor(tableName: string) {
			const ch = testEnvState.channels[0];
			assert.ok(ch, 'Realtime channel should be created');
			const listener = ch.listeners.find((l) => l.table === tableName);
			assert.ok(listener, `Listener for ${tableName} should exist`);
			return listener;
		}

		for (const status of ['pending', 'in_flight', 'failed'] as const) {
			it(`preserves local record and fails outbox item when DELETE arrives while status=${status}`, async () => {
				await db.products.put({
					id: 'prod-1',
					org_id: 'org-1',
					name: 'Local Edited Product',
					sync_status: status
				});
				await db.sync_queue.put({
					id: 'q-1',
					entity_table: 'products',
					entity_id: 'prod-1',
					operation: 'update',
					payload: JSON.stringify({ id: 'prod-1', org_id: 'org-1', name: 'Local Edited Product' }),
					status,
					retry_count: 1,
					last_error: status === 'failed' ? 'previous_net_err' : null,
					created_at: '2026-12-10T09:00:00.000Z',
					updated_at: '2026-12-10T09:00:00.000Z'
				});

				let supabaseWrites = 0;
				testEnvState.queryHandler = async (req) => {
					if (req.action !== 'select') supabaseWrites += 1;
					return { data: [], error: null };
				};

				realtimeSyncListener.start('org-1');
				const listener = getListenerFor('products');
				await listener.callback({
					eventType: 'DELETE',
					new: {},
					old: { id: 'prod-1' }
				});

				const local = await db.products.get('prod-1');
				assert.ok(local, 'Local record must NOT be deleted');
				assert.equal(local.sync_status, 'failed');
				assert.equal(local.last_error, 'cloud_delete_conflict');

				const q = await db.sync_queue.get('q-1');
				assert.equal(q?.status, 'failed');
				assert.equal(q?.last_error, 'cloud_delete_conflict');

				// Even if triggerSync runs afterwards, Outbox must NOT recreate it on cloud
				const syncRes = await syncCoordinator.triggerSync({ skipPull: true });
				assert.equal(syncRes.pushed, 0);
				assert.equal(supabaseWrites, 0, 'Outbox must not send write to Supabase for conflicted item');
			});
		}

		it('does NOT allow SyncQueueManager.markFailed to revive cloud_delete_conflict back to pending', async () => {
			await db.sync_queue.put({
				id: 'q-conflict',
				entity_table: 'products',
				entity_id: 'prod-9',
				operation: 'upsert',
				payload: JSON.stringify({ id: 'prod-9', org_id: 'org-1' }),
				status: 'failed',
				retry_count: 0,
				last_error: 'cloud_delete_conflict',
				created_at: '2026-12-10T09:00:00.000Z',
				updated_at: '2026-12-10T09:00:00.000Z'
			});

			await SyncQueueManager.markFailed('q-conflict', 'timeout');
			const q = await db.sync_queue.get('q-conflict');
			assert.equal(q?.status, 'failed');
			assert.equal(q?.last_error, 'cloud_delete_conflict');
		});

		it('stops outbox item even when DELETE arrives after getPendingItems snapshot was already loaded', async () => {
			await db.products.put({
				id: 'prod-snap',
				org_id: 'org-1',
				name: 'Snap Product',
				sync_status: 'pending'
			});
			await db.sync_queue.put({
				id: 'q-snap',
				entity_table: 'products',
				entity_id: 'prod-snap',
				operation: 'upsert',
				payload: JSON.stringify({ id: 'prod-snap', org_id: 'org-1', name: 'Snap Product' }),
				status: 'pending',
				retry_count: 0,
				last_error: null,
				created_at: '2026-12-10T09:00:00.000Z',
				updated_at: '2026-12-10T09:00:00.000Z'
			});

			const snapshot = await SyncQueueManager.getPendingItems(50);
			assert.equal(snapshot.length, 1);

			// Now DELETE arrives BEFORE processSyncItem executes on the loaded snapshot
			realtimeSyncListener.start('org-1');
			const listener = getListenerFor('products');
			await listener.callback({
				eventType: 'DELETE',
				new: {},
				old: { id: 'prod-snap' }
			});

			let upsertCalled = false;
			testEnvState.queryHandler = async (req) => {
				if (req.table === 'products' && req.action === 'upsert') {
					upsertCalled = true;
				}
				return { data: [], error: null };
			};

			// Invoke processSyncItem via triggerSync (or directly on private method for exact snapshot test)
			const coordinatorPriv = syncCoordinator as unknown as {
				processSyncItem: (item: unknown) => Promise<boolean>;
			};
			const ok = await coordinatorPriv.processSyncItem(snapshot[0]);
			assert.equal(ok, false);
			assert.equal(upsertCalled, false, 'Conflicted snapshot item must NOT upsert to Supabase');
		});

		it('handles in-flight HTTP push racing with DELETE (documents server-side requirement)', async () => {
			await db.products.put({
				id: 'prod-race',
				org_id: 'org-1',
				name: 'Race Product',
				sync_status: 'pending'
			});
			await db.sync_queue.put({
				id: 'q-race',
				entity_table: 'products',
				entity_id: 'prod-race',
				operation: 'upsert',
				payload: JSON.stringify({ id: 'prod-race', org_id: 'org-1', name: 'Race Product' }),
				status: 'pending',
				retry_count: 0,
				last_error: null,
				created_at: '2026-12-10T09:00:00.000Z',
				updated_at: '2026-12-10T09:00:00.000Z'
			});

			const upsertStarted = makeDeferred<void>();
			const allowUpsertReturn = makeDeferred<void>();
			let upsertReachedServer = false;

			testEnvState.queryHandler = async (req) => {
				if (req.table === 'products' && req.action === 'upsert') {
					upsertReachedServer = true;
					upsertStarted.resolve();
					await allowUpsertReturn.promise;
					return { data: null, error: { message: 'simulated network failure after delete' } };
				}
				return { data: [], error: null };
			};

			realtimeSyncListener.start('org-1');
			const listener = getListenerFor('products');

			const pushPromise = syncCoordinator.triggerSync({ skipPull: true });
			await upsertStarted.promise;

			// DELETE arrives while HTTP upsert is already mid-flight
			await listener.callback({
				eventType: 'DELETE',
				new: {},
				old: { id: 'prod-race' }
			});

			allowUpsertReturn.resolve();
			await pushPromise;

			// Upsert already left client before DELETE arrived (proving server-side tombstone/revision is needed),
			// AND failed response must NOT clear cloud_delete_conflict!
			assert.equal(upsertReachedServer, true);
			const q = await db.sync_queue.get('q-race');
			assert.equal(q?.status, 'failed');
			assert.equal(q?.last_error, 'cloud_delete_conflict');
		});

		it('deletes local record normally when synced and no active outbox item exists', async () => {
			await db.products.put({
				id: 'prod-clean',
				org_id: 'org-1',
				name: 'Clean Product',
				sync_status: 'synced'
			});

			realtimeSyncListener.start('org-1');
			const listener = getListenerFor('products');
			await listener.callback({
				eventType: 'DELETE',
				new: {},
				old: { id: 'prod-clean' }
			});

			const local = await db.products.get('prod-clean');
			assert.equal(local, undefined);
		});

		it('stops pending outbox item on cloud DELETE even if local row sync_status is synced', async () => {
			await db.products.put({
				id: 'prod-desync',
				org_id: 'org-1',
				name: 'Outbox Pending Only',
				sync_status: 'synced'
			});
			await db.sync_queue.put({
				id: 'q-desync',
				entity_table: 'products',
				entity_id: 'prod-desync',
				operation: 'update',
				payload: JSON.stringify({ id: 'prod-desync', org_id: 'org-1', name: 'Edited' }),
				status: 'pending',
				retry_count: 0,
				last_error: null,
				created_at: '2026-12-10T09:00:00.000Z',
				updated_at: '2026-12-10T09:00:00.000Z'
			});

			realtimeSyncListener.start('org-1');
			const listener = getListenerFor('products');
			await listener.callback({
				eventType: 'DELETE',
				new: {},
				old: { id: 'prod-desync' }
			});

			const local = await db.products.get('prod-desync');
			assert.ok(local);
			assert.equal(local.sync_status, 'failed');
			assert.equal(local.last_error, 'cloud_delete_conflict');
			const q = await db.sync_queue.get('q-desync');
			assert.equal(q?.status, 'failed');
			assert.equal(q?.last_error, 'cloud_delete_conflict');
		});
	});

	describe('D. AppShell Reconcile Controller & Deterministic Pagination', () => {
		it('passes explicit deterministic id ordering in pullFull and pullChildren', async () => {
			const observedOrders: Record<string, Array<{ col: string; ascending: boolean }>> = {};
			testEnvState.queryHandler = async (req) => {
				if (req.table === 'cashier_shifts' || req.table === 'sales_invoice_items') {
					observedOrders[req.table] = req.orders;
				}
				if (req.table === 'sales_invoices') {
					return {
						data: [{ id: 'inv-ord', org_id: 'org-1', updated_at: '2026-12-10T10:00:00.000Z' }],
						error: null
					};
				}
				return { data: [], error: null };
			};

			await PullSyncService.pullAll('org-1');
			assert.deepEqual(observedOrders.cashier_shifts, [
				{ col: 'opened_at', ascending: true },
				{ col: 'id', ascending: true }
			]);
			assert.deepEqual(observedOrders.sales_invoice_items, [{ col: 'id', ascending: true }]);
		});
		it('defers push when pull fails, and reruns when requested mid-cycle', async () => {
			let pullCalls = 0;
			let pushCalls = 0;
			let notifyCalls = 0;
			const firstPullGate = makeDeferred<void>();

			const controller = createReconcileController({
				pullAll: async () => {
					pullCalls += 1;
					if (pullCalls === 1) {
						await firstPullGate.promise;
						throw new Error('pull failed');
					}
				},
				pushAll: async () => {
					pushCalls += 1;
				},
				onNotify: () => {
					notifyCalls += 1;
				}
			});

			const p1 = controller.reconcile();
			await new Promise((r) => setTimeout(r, 10));
			// Request while active -> must NOT drop, must schedule rerun
			const p2 = controller.reconcile();

			firstPullGate.resolve();
			await Promise.all([p1, p2]);

			assert.equal(pullCalls, 2, 'Queued reconcile request must trigger 2nd pull');
			assert.equal(pushCalls, 1, 'Push must be deferred on failed pull #1 and run on successful pull #2');
			assert.equal(notifyCalls, 1);
		});
	});

	describe('E. Delete Conflict Resolution & Extended Realtime Listeners', () => {
		it('resolveDeleteConflictAcceptCloud deletes local row and clears outbox item', async () => {
			await db.products.put({
				id: 'prod-acc',
				org_id: 'org-1',
				name: 'Local To Drop',
				sync_status: 'failed',
				last_error: 'cloud_delete_conflict'
			});
			await db.sync_queue.put({
				id: 'q-acc',
				entity_table: 'products',
				entity_id: 'prod-acc',
				operation: 'update',
				payload: JSON.stringify({ id: 'prod-acc', org_id: 'org-1' }),
				status: 'failed',
				retry_count: 1,
				last_error: 'cloud_delete_conflict',
				created_at: '2026-12-10T09:00:00.000Z',
				updated_at: '2026-12-10T09:00:00.000Z'
			});

			await SyncQueueManager.resolveDeleteConflictAcceptCloud('q-acc');

			assert.equal(await db.products.get('prod-acc'), undefined);
			assert.equal(await db.sync_queue.get('q-acc'), undefined);
		});

		it('resolveDeleteConflictKeepLocal resets local row and outbox item back to pending', async () => {
			await db.products.put({
				id: 'prod-keep',
				org_id: 'org-1',
				name: 'Local To Keep',
				sync_status: 'failed',
				last_error: 'cloud_delete_conflict'
			});
			await db.sync_queue.put({
				id: 'q-keep',
				entity_table: 'products',
				entity_id: 'prod-keep',
				operation: 'upsert',
				payload: JSON.stringify({ id: 'prod-keep', org_id: 'org-1' }),
				status: 'failed',
				retry_count: 3,
				last_error: 'cloud_delete_conflict',
				created_at: '2026-12-10T09:00:00.000Z',
				updated_at: '2026-12-10T09:00:00.000Z'
			});

			await SyncQueueManager.resolveDeleteConflictKeepLocal('q-keep');

			const local = await db.products.get('prod-keep');
			assert.equal(local?.sync_status, 'pending');
			assert.equal(local?.last_error, undefined);
			const q = await db.sync_queue.get('q-keep');
			assert.equal(q?.status, 'pending');
			assert.equal(q?.retry_count, 0);
			assert.equal(q?.last_error, null);
		});

		it('retryFailedItem resets failed queue item and local entity to pending', async () => {
			await db.products.put({
				id: 'prod-retry',
				org_id: 'org-1',
				name: 'Retry Me',
				sync_status: 'failed',
				last_error: 'network timeout'
			});
			await db.sync_queue.put({
				id: 'q-retry',
				entity_table: 'products',
				entity_id: 'prod-retry',
				operation: 'upsert',
				payload: JSON.stringify({ id: 'prod-retry', org_id: 'org-1' }),
				status: 'failed',
				retry_count: 5,
				last_error: 'network timeout',
				created_at: '2026-12-10T09:00:00.000Z',
				updated_at: '2026-12-10T09:00:00.000Z'
			});

			await SyncQueueManager.retryFailedItem('q-retry');

			const local = await db.products.get('prod-retry');
			assert.equal(local?.sync_status, 'pending');
			assert.equal(local?.last_error, undefined);
			const q = await db.sync_queue.get('q-retry');
			assert.equal(q?.status, 'pending');
			assert.equal(q?.retry_count, 0);
			assert.equal(q?.last_error, null);
		});

		it('subscribes to extended modules and enforces parent org isolation for quotation_items', async () => {
			await db.quotations.put({ id: 'quot-org1', org_id: 'org-1', sync_status: 'synced' });
			await db.quotations.put({ id: 'quot-org2', org_id: 'org-2', sync_status: 'synced' });

			realtimeSyncListener.start('org-1');

			const findListener = (tableName: string) => {
				const ch = testEnvState.channels[0];
				assert.ok(ch, 'Realtime channel should be created');
				const found = ch.listeners.find((l) => l.table === tableName);
				assert.ok(found, `Listener for ${tableName} should exist`);
				return found;
			};

			// Ensure extended tables are subscribed
			findListener('owner_loans');
			findListener('purchase_order_items');
			const qiListener = findListener('quotation_items');

			await qiListener.callback({
				eventType: 'INSERT',
				new: { id: 'qi-foreign', quotation_id: 'quot-org2', quantity: 2 },
				old: {}
			});
			assert.equal(
				await db.quotation_items.get('qi-foreign'),
				undefined,
				'Foreign org quotation item must be ignored'
			);

			await qiListener.callback({
				eventType: 'INSERT',
				new: { id: 'qi-own', quotation_id: 'quot-org1', quantity: 5 },
				old: {}
			});
			const ownItem = await db.quotation_items.get('qi-own');
			assert.equal(ownItem?.quantity, 5);
			assert.equal(ownItem?.sync_status, 'synced');
		});
	});
});
