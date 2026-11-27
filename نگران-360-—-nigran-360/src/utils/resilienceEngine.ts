export type AnswerSyncStatus = 'unanswered' | 'synced' | 'syncing' | 'pending_offline' | 'error';

export interface AnswerPayload {
  selected_option_ids: string[];
  written_text: string;
  marked_for_review: boolean;
}

export interface QuestionSyncState {
  snapshot_id: string;
  /** Current local working value visible to the candidate */
  local: AnswerPayload;
  /** Last value explicitly confirmed by the server */
  serverConfirmed: AnswerPayload | null;
  serverVersion: number;
  serverSavedAt: string | null;
  clientSeq: number;
  pendingIdempotencyKey: string | null;
  syncStatus: AnswerSyncStatus;
  lastError: string | null;
}

export interface AttemptResilienceState {
  attemptId: string;
  questions: Record<string, QuestionSyncState>;
  pendingQueue: string[]; // snapshot IDs awaiting server confirmation
}

export function isAnswerNonEmpty(payload: AnswerPayload | null | undefined): boolean {
  if (!payload) return false;
  return payload.selected_option_ids.length > 0 || payload.written_text.trim().length > 0;
}

export function generateIdempotencyKey(attemptId: string, snapshotId: string, seq: number): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `ans-${attemptId.slice(0, 8)}-${snapshotId.slice(0, 8)}-s${seq}-${rand}`;
}

export function initializeResilienceState(
  attemptId: string,
  snapshotIds: string[],
  serverAnswers: Array<{
    snapshot_id: string;
    selected_option_ids: string[];
    written_text: string;
    marked_for_review: boolean;
    client_seq: number;
    server_version: number;
    saved_at: string;
  }>,
  recoveredLocalDrafts?: Record<string, QuestionSyncState> | null
): AttemptResilienceState {
  const serverMap = new Map(serverAnswers.map((a) => [a.snapshot_id, a]));
  const questions: Record<string, QuestionSyncState> = {};
  const pendingQueue: string[] = [];

  for (const sid of snapshotIds) {
    const srv = serverMap.get(sid);
    const localDraft = recoveredLocalDrafts?.[sid];

    const serverPayload: AnswerPayload | null = srv
      ? {
          selected_option_ids: [...srv.selected_option_ids],
          written_text: srv.written_text,
          marked_for_review: srv.marked_for_review,
        }
      : null;

    // If a local unsynced draft exists from before refresh/outage with a higher clientSeq than server, preserve it as pending_offline!
    const hasNewerLocalDraft =
      localDraft &&
      localDraft.pendingIdempotencyKey !== null &&
      localDraft.clientSeq > (srv?.client_seq ?? 0);

    if (hasNewerLocalDraft) {
      questions[sid] = {
        snapshot_id: sid,
        local: {
          selected_option_ids: [...localDraft.local.selected_option_ids],
          written_text: localDraft.local.written_text,
          marked_for_review: localDraft.local.marked_for_review,
        },
        serverConfirmed: serverPayload,
        serverVersion: srv?.server_version ?? 0,
        serverSavedAt: srv?.saved_at ?? null,
        clientSeq: localDraft.clientSeq,
        pendingIdempotencyKey: localDraft.pendingIdempotencyKey,
        syncStatus: 'pending_offline',
        lastError: 'Restored unsynced local draft after refresh — ready to synchronize.',
      };
      pendingQueue.push(sid);
    } else if (serverPayload) {
      questions[sid] = {
        snapshot_id: sid,
        local: {
          selected_option_ids: [...serverPayload.selected_option_ids],
          written_text: serverPayload.written_text,
          marked_for_review: serverPayload.marked_for_review,
        },
        serverConfirmed: serverPayload,
        serverVersion: srv!.server_version,
        serverSavedAt: srv!.saved_at,
        clientSeq: srv!.client_seq,
        pendingIdempotencyKey: null,
        syncStatus: isAnswerNonEmpty(serverPayload) || serverPayload.marked_for_review ? 'synced' : 'unanswered',
        lastError: null,
      };
    } else {
      questions[sid] = {
        snapshot_id: sid,
        local: { selected_option_ids: [], written_text: '', marked_for_review: false },
        serverConfirmed: null,
        serverVersion: 0,
        serverSavedAt: null,
        clientSeq: 0,
        pendingIdempotencyKey: null,
        syncStatus: 'unanswered',
        lastError: null,
      };
    }
  }

  return { attemptId, questions, pendingQueue };
}

export function applyLocalEdit(
  state: AttemptResilienceState,
  snapshotId: string,
  nextLocal: AnswerPayload,
  isOffline: boolean
): AttemptResilienceState {
  const prev = state.questions[snapshotId];
  if (!prev) return state;

  const nextSeq = prev.clientSeq + 1;
  const idemKey = generateIdempotencyKey(state.attemptId, snapshotId, nextSeq);

  const updatedQuestion: QuestionSyncState = {
    ...prev,
    local: {
      selected_option_ids: [...nextLocal.selected_option_ids],
      written_text: nextLocal.written_text,
      marked_for_review: nextLocal.marked_for_review,
    },
    clientSeq: nextSeq,
    pendingIdempotencyKey: idemKey,
    syncStatus: isOffline ? 'pending_offline' : 'syncing',
    lastError: isOffline ? 'Offline — saved as pending local draft.' : null,
  };

  const nextQueue = state.pendingQueue.includes(snapshotId)
    ? state.pendingQueue
    : [...state.pendingQueue, snapshotId];

  return {
    ...state,
    questions: { ...state.questions, [snapshotId]: updatedQuestion },
    pendingQueue: nextQueue,
  };
}

export function markSyncConfirmed(
  state: AttemptResilienceState,
  snapshotId: string,
  confirmedSeq: number,
  serverVersion: number,
  savedAt: string,
  confirmedPayload: AnswerPayload
): AttemptResilienceState {
  const prev = state.questions[snapshotId];
  if (!prev) return state;

  // If the candidate kept typing while an earlier request was in-flight, record the server confirmation
  // without clobbering the newer local edit!
  const hasNewerUnconfirmedEdit = prev.clientSeq > confirmedSeq;

  const updated: QuestionSyncState = {
    ...prev,
    serverConfirmed: {
      selected_option_ids: [...confirmedPayload.selected_option_ids],
      written_text: confirmedPayload.written_text,
      marked_for_review: confirmedPayload.marked_for_review,
    },
    serverVersion: Math.max(prev.serverVersion, serverVersion),
    serverSavedAt: savedAt,
    pendingIdempotencyKey: hasNewerUnconfirmedEdit ? prev.pendingIdempotencyKey : null,
    syncStatus: hasNewerUnconfirmedEdit
      ? prev.syncStatus
      : isAnswerNonEmpty(confirmedPayload) || confirmedPayload.marked_for_review
        ? 'synced'
        : 'unanswered',
    lastError: hasNewerUnconfirmedEdit ? prev.lastError : null,
  };

  const nextQueue = hasNewerUnconfirmedEdit
    ? state.pendingQueue
    : state.pendingQueue.filter((id) => id !== snapshotId);

  return {
    ...state,
    questions: { ...state.questions, [snapshotId]: updated },
    pendingQueue: nextQueue,
  };
}

export function markSyncFailed(
  state: AttemptResilienceState,
  snapshotId: string,
  reason: string,
  isOfflineOrTransient: boolean
): AttemptResilienceState {
  const prev = state.questions[snapshotId];
  if (!prev) return state;

  const updated: QuestionSyncState = {
    ...prev,
    syncStatus: isOfflineOrTransient ? 'pending_offline' : 'error',
    lastError: reason,
  };

  const nextQueue = state.pendingQueue.includes(snapshotId)
    ? state.pendingQueue
    : [...state.pendingQueue, snapshotId];

  return {
    ...state,
    questions: { ...state.questions, [snapshotId]: updated },
    pendingQueue: nextQueue,
  };
}

export function summarizeSyncHealth(state: AttemptResilienceState): {
  answeredCount: number;
  serverConfirmedCount: number;
  pendingCount: number;
  markedForReviewCount: number;
  unansweredCount: number;
} {
  const values = Object.values(state.questions);
  let answeredCount = 0;
  let serverConfirmedCount = 0;
  let pendingCount = 0;
  let markedForReviewCount = 0;

  for (const q of values) {
    if (isAnswerNonEmpty(q.local)) answeredCount += 1;
    if (q.syncStatus === 'synced' && isAnswerNonEmpty(q.serverConfirmed)) serverConfirmedCount += 1;
    if (q.syncStatus === 'pending_offline' || q.syncStatus === 'error' || q.syncStatus === 'syncing') {
      pendingCount += 1;
    }
    if (q.local.marked_for_review) markedForReviewCount += 1;
  }

  return {
    answeredCount,
    serverConfirmedCount,
    pendingCount,
    markedForReviewCount,
    unansweredCount: values.length - answeredCount,
  };
}

const DRAFT_STORAGE_PREFIX = 'nigran360_attempt_drafts_';

export function persistDraftsLocally(state: AttemptResilienceState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    // Store ONLY non-sensitive local exam answer drafts for offline/refresh recovery (never auth tokens!)
    window.localStorage.setItem(
      `${DRAFT_STORAGE_PREFIX}${state.attemptId}`,
      JSON.stringify(state.questions)
    );
  } catch {
    // Storage quota exceeded — ignore gracefully
  }
}

export function loadLocalDrafts(attemptId: string): Record<string, QuestionSyncState> | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${attemptId}`);
    if (!raw) return null;
    return JSON.parse(raw) as Record<string, QuestionSyncState>;
  } catch {
    return null;
  }
}

export function clearLocalDrafts(attemptId: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${attemptId}`);
  } catch {
    // ignore
  }
}
