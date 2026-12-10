import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { db, resetTestEnv, testEnvState } from './test_env';
import { PullSyncService } from '../../src/core/sync/pull_sync_service';
import { realtimeSyncListener } from '../../src/core/sync/realtime_sync_listener';
import { syncCoordinator } from '../../src/core/sync/sync_coordinator';

describe('Efficiency & Queue Drain Suite', () => {
	beforeEach(() => {
		resetTestEnv();
		realtimeSyncListener.stop();
	});

	afterEach(() => {
		realtimeSyncListener.stop();
	});

	it('pulls 44 tables with bounded concurrency much faster than serial execution', async () => {
		const DELAY_MS = 18;
		let selectCalls = 0;

		testEnvState.queryHandler = async (req) => {
			if (req.action === 'select') {
				selectCalls += 1;
				await new Promise((r) => setTimeout(r, DELAY_MS));
			}
			return { data: [], error: null };
		};

		const t0 = performance.now();
		await PullSyncService.pullAll('org-perf');
		const elapsedMs = performance.now() - t0;

		// 44 parent/full tables * 18ms serial would be ~800ms+; with concurrency=6 it should be < 380ms
		assert.ok(selectCalls >= 44, `Expected >=44 table queries, got ${selectCalls}`);
		assert.ok(elapsedMs < 420, `Expected bounded parallel pull <420ms, got ${elapsedMs.toFixed(1)}ms`);
	});

	it('skips redundant IndexedDB bulkPut when lookback returns unchanged synced rows', async () => {
		const ts = '2026-12-10T12:00:00.000Z';
		testEnvState.queryHandler = async (req) => {
			if (req.action === 'select' && req.table === 'contacts') {
				return {
					data: [
						{ id: 'c-1', org_id: 'org-1', name: 'A', updated_at: ts },
						{ id: 'c-2', org_id: 'org-1', name: 'B', updated_at: ts }
					],
					error: null
				};
			}
			return { data: [], error: null };
		};

		await PullSyncService.pullAll('org-1');
		assert.equal(db.contacts.bulkPutCalls, 1, 'First pull must write to IndexedDB');

		// Second pull returns identical updated_at for already-synced rows
		await PullSyncService.pullAll('org-1');
		assert.equal(db.contacts.bulkPutCalls, 1, 'Unchanged synced rows must skip redundant bulkPut');

		// Third pull with newer updated_at must write
		testEnvState.queryHandler = async (req) => {
			if (req.action === 'select' && req.table === 'contacts') {
				return {
					data: [{ id: 'c-1', org_id: 'org-1', name: 'A2', updated_at: '2026-12-10T12:05:00.000Z' }],
					error: null
				};
			}
			return { data: [], error: null };
		};
		await PullSyncService.pullAll('org-1');
		assert.equal(db.contacts.bulkPutCalls, 2, 'Modified row with newer updated_at must write');
	});

	it('deduplicates parent upserts per sync run and drains >50 queued items in one cycle', async () => {
		await db.purchase_invoices.put({
			id: 'pinv-1',
			org_id: 'org-1',
			supplier_id: 'sup-1',
			warehouse_id: 'wh-1',
			system_invoice_number: 'PUR-000100',
			sync_status: 'pending'
		});

		const baseTs = Date.now() - 60_000;
		// Enqueue 55 items referencing the same parent purchase invoice
		for (let i = 0; i < 55; i++) {
			await db.sync_queue.put({
				id: `q-batch-${i}`,
				entity_table: 'purchase_invoice_items',
				entity_id: `item-${i}`,
				operation: 'insert',
				payload: JSON.stringify({
					id: `item-${i}`,
					invoice_id: 'pinv-1',
					product_id: `prod-${i}`,
					quantity: 1,
					unit_cost: 10
				}),
				status: 'pending',
				retry_count: 0,
				last_error: null,
				created_at: new Date(baseTs + i).toISOString(),
				updated_at: new Date(baseTs + i).toISOString()
			});
		}

		let parentUpserts = 0;
		let itemUpserts = 0;
		testEnvState.queryHandler = async (req) => {
			if (req.action === 'upsert' && req.table === 'purchase_invoices') {
				parentUpserts += 1;
			}
			if (req.action === 'upsert' && req.table === 'purchase_invoice_items') {
				itemUpserts += 1;
			}
			return { data: [], error: null };
		};

		const res = await syncCoordinator.triggerSync({ skipPull: true });
		assert.equal(res.success, true);
		assert.equal(res.pushed, 55, 'All 55 items must drain across multi-batch loop');
		assert.equal(itemUpserts, 55);
		assert.equal(parentUpserts, 1, 'Parent purchase_invoice must be ensured ONCE instead of 55 times');
		assert.equal(db.sync_queue.rows.size, 0, 'Sync queue must be completely drained');
	});
});
