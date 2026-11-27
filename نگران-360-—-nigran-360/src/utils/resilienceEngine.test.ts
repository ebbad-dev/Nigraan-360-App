import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initializeResilienceState,
  applyLocalEdit,
  markSyncConfirmed,
  markSyncFailed,
  summarizeSyncHealth,
} from './resilienceEngine';

test('offline edits are clearly separated from server-confirmed answers and reconciled on reconnect', () => {
  let state = initializeResilienceState('att-1', ['snap-1', 'snap-2'], [
    {
      snapshot_id: 'snap-1',
      selected_option_ids: ['opt_1'],
      written_text: '',
      marked_for_review: false,
      client_seq: 1,
      server_version: 1,
      saved_at: '2026-11-27T10:00:00.000Z',
    },
  ]);

  assert.equal(state.questions['snap-1'].syncStatus, 'synced');
  assert.equal(state.questions['snap-2'].syncStatus, 'unanswered');

  // Candidate goes offline and answers snap-2
  state = applyLocalEdit(
    state,
    'snap-2',
    { selected_option_ids: ['opt_2', 'opt_3'], written_text: '', marked_for_review: true },
    true
  );

  assert.equal(state.questions['snap-2'].syncStatus, 'pending_offline');
  assert.equal(state.questions['snap-2'].serverConfirmed, null);
  assert.deepEqual(state.pendingQueue, ['snap-2']);

  const healthOffline = summarizeSyncHealth(state);
  assert.equal(healthOffline.serverConfirmedCount, 1);
  assert.equal(healthOffline.pendingCount, 1);
  assert.equal(healthOffline.markedForReviewCount, 1);

  // Reconnect & server confirms snap-2
  state = markSyncConfirmed(
    state,
    'snap-2',
    state.questions['snap-2'].clientSeq,
    1,
    '2026-11-27T10:02:00.000Z',
    state.questions['snap-2'].local
  );

  assert.equal(state.questions['snap-2'].syncStatus, 'synced');
  assert.equal(state.pendingQueue.length, 0);
  assert.deepEqual(state.questions['snap-2'].serverConfirmed?.selected_option_ids, ['opt_2', 'opt_3']);
});

test('in-flight confirmation for older clientSeq does not overwrite newer local edit', () => {
  let state = initializeResilienceState('att-2', ['snap-w1'], []);
  state = applyLocalEdit(state, 'snap-w1', { selected_option_ids: [], written_text: 'Draft 1', marked_for_review: false }, false);
  const seq1 = state.questions['snap-w1'].clientSeq;

  // User keeps typing while seq1 is in flight
  state = applyLocalEdit(state, 'snap-w1', { selected_option_ids: [], written_text: 'Draft 1 expanded', marked_for_review: false }, false);

  // seq1 ack arrives late
  state = markSyncConfirmed(state, 'snap-w1', seq1, 1, '2026-11-27T10:01:00.000Z', {
    selected_option_ids: [],
    written_text: 'Draft 1',
    marked_for_review: false,
  });

  // Local edit must remain intact and still queued for seq2!
  assert.equal(state.questions['snap-w1'].local.written_text, 'Draft 1 expanded');
  assert.equal(state.questions['snap-w1'].serverConfirmed?.written_text, 'Draft 1');
  assert.deepEqual(state.pendingQueue, ['snap-w1']);
});

test('refresh recovery preserves newer unsynced local drafts against older server state', () => {
  let beforeRefresh = initializeResilienceState('att-3', ['snap-1'], []);
  beforeRefresh = applyLocalEdit(
    beforeRefresh,
    'snap-1',
    { selected_option_ids: ['opt_2'], written_text: '', marked_for_review: false },
    true
  );
  beforeRefresh = markSyncFailed(beforeRefresh, 'snap-1', 'Network timeout', true);

  // Simulate reload where server has no saved answer for snap-1 yet
  const afterRefresh = initializeResilienceState('att-3', ['snap-1'], [], beforeRefresh.questions);
  assert.equal(afterRefresh.questions['snap-1'].syncStatus, 'pending_offline');
  assert.deepEqual(afterRefresh.questions['snap-1'].local.selected_option_ids, ['opt_2']);
  assert.deepEqual(afterRefresh.pendingQueue, ['snap-1']);
});
