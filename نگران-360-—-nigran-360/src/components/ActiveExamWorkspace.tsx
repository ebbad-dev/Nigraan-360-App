import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Clock,
  Wifi,
  WifiOff,
  CheckCircle2,
  RefreshCw,
  Flag,
  PenTool,
  Sliders,
  Megaphone,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Eraser,
  Trash2,
  ShieldAlert,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import {
  apiRequest,
  ApiError,
  setSimulatedNetworkMode,
  getSimulatedNetworkMode,
  type SimulatedNetworkMode,
} from '../utils/api';
import {
  initializeResilienceState,
  applyLocalEdit,
  markSyncConfirmed,
  markSyncFailed,
  summarizeSyncHealth,
  persistDraftsLocally,
  loadLocalDrafts,
  clearLocalDrafts,
  isAnswerNonEmpty,
  type AttemptResilienceState,
  type AnswerPayload,
} from '../utils/resilienceEngine';
import type { AttemptQuestion, AnnouncementItem, WorkspacePreferences } from '../types';

interface ActiveExamWorkspaceProps {
  attemptId: string;
  initialPreferences: WorkspacePreferences;
  onPreferencesChange: (prefs: WorkspacePreferences) => void;
  onFinished: (receipt: any) => void;
  onExit: () => void;
}

interface Stroke {
  points: Array<{ x: number; y: number }>;
  color: string;
  width: number;
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const ActiveExamWorkspace: React.FC<ActiveExamWorkspaceProps> = ({
  attemptId,
  initialPreferences,
  onPreferencesChange,
  onFinished,
  onExit,
}) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [examTitle, setExamTitle] = useState('');
  const [examCode, setExamCode] = useState('');
  const [deadlineAt, setDeadlineAt] = useState<string>('');
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [questions, setQuestions] = useState<AttemptQuestion[]>([]);
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);

  // Resilience state
  const [resilience, setResilience] = useState<AttemptResilienceState | null>(null);
  const resilienceRef = useRef<AttemptResilienceState | null>(null);
  const [browserOnline, setBrowserOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [simMode, setSimMode] = useState<SimulatedNetworkMode>(getSimulatedNetworkMode());
  const [showResiliencePanel, setShowResiliencePanel] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Workspace preferences (Req 4.7)
  const [prefs, setPrefs] = useState<WorkspacePreferences>(initialPreferences);
  const [showPrefs, setShowPrefs] = useState(false);

  // Digital Scratchpad (Req 4.8) — isolated from official answers
  const [showScratchpad, setShowScratchpad] = useState(false);
  const [scratchNotes, setScratchNotes] = useState('');
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [penMode, setPenMode] = useState<'pen' | 'eraser'>('pen');
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingStrokeRef = useRef<Stroke | null>(null);

  // Submission Review Modal & Idempotency
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submitIdempotencyKeyRef = useRef<string>(`sub-${attemptId}-${Date.now()}`);
  const writeDebounceRef = useRef<number | null>(null);

  const effectivelyOffline = !browserOnline || simMode === 'offline';

  const updateResilience = useCallback((updater: (prev: AttemptResilienceState) => AttemptResilienceState) => {
    setResilience((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      resilienceRef.current = next;
      persistDraftsLocally(next);
      return next;
    });
  }, []);

  // Sync a single question to server with idempotency key
  const syncQuestionToServer = useCallback(
    async (snapshotId: string) => {
      const state = resilienceRef.current;
      if (!state) return;
      const qState = state.questions[snapshotId];
      if (!qState || !qState.pendingIdempotencyKey) return;

      const payloadSnapshot: AnswerPayload = {
        selected_option_ids: [...qState.local.selected_option_ids],
        written_text: qState.local.written_text,
        marked_for_review: qState.local.marked_for_review,
      };
      const seq = qState.clientSeq;
      const idemKey = qState.pendingIdempotencyKey;

      try {
        const ack = await apiRequest<{
          confirmed: boolean;
          server_version: number;
          saved_at: string;
          remaining_seconds: number;
          server_time: string;
        }>(`/api/attempts/${attemptId}/answers/${snapshotId}`, {
          method: 'PUT',
          respectSimulator: true,
          body: {
            selected_option_ids: payloadSnapshot.selected_option_ids,
            written_text: payloadSnapshot.written_text,
            marked_for_review: payloadSnapshot.marked_for_review,
            client_seq: seq,
            idempotency_key: idemKey,
          },
        });

        setServerOffsetMs(new Date(ack.server_time).getTime() - Date.now());
        setRemainingSeconds(ack.remaining_seconds);
        updateResilience((prev) =>
          markSyncConfirmed(prev, snapshotId, seq, ack.server_version, ack.saved_at, payloadSnapshot)
        );
      } catch (err) {
        if (err instanceof ApiError && err.code === 'ATTEMPT_EXPIRED') {
          clearLocalDrafts(attemptId);
          onFinished((err.details as any)?.receipt ?? { status: 'auto_finalized' });
          return;
        }
        const transient = err instanceof ApiError ? err.isNetworkError : true;
        updateResilience((prev) =>
          markSyncFailed(
            prev,
            snapshotId,
            err instanceof Error ? err.message : 'Unable to reach server.',
            transient
          )
        );
      }
    },
    [attemptId, onFinished, updateResilience]
  );

  // Flush all pending drafts in order upon reconnection
  const flushPendingQueue = useCallback(async () => {
    const state = resilienceRef.current;
    if (!state || state.pendingQueue.length === 0) return;
    const queueCopy = [...state.pendingQueue];
    for (const sid of queueCopy) {
      await syncQuestionToServer(sid);
    }
  }, [syncQuestionToServer]);

  // Initial load + refresh recovery
  useEffect(() => {
    let active = true;
    const loadAttempt = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await apiRequest<any>(`/api/attempts/${attemptId}`);
        if (!active) return;

        if (data.attempt.status !== 'in_progress') {
          clearLocalDrafts(attemptId);
          onFinished({
            attempt_id: data.attempt.id,
            receipt_hash: data.attempt.receipt_hash,
            submitted_at: data.attempt.submitted_at,
            status: data.attempt.status,
          });
          return;
        }

        setExamTitle(data.examination.title);
        setExamCode(data.examination.code);
        setDeadlineAt(data.attempt.deadline_at);
        const srvOffset = new Date(data.server_time).getTime() - Date.now();
        setServerOffsetMs(srvOffset);
        setRemainingSeconds(data.attempt.remaining_seconds);
        setQuestions(data.questions);
        setAnnouncements(data.announcements ?? []);
        setScratchNotes(data.scratchpad?.notes_text ?? '');
        setStrokes(Array.isArray(data.scratchpad?.strokes) ? data.scratchpad.strokes : []);

        const recoveredDrafts = loadLocalDrafts(attemptId);
        const initState = initializeResilienceState(
          attemptId,
          data.questions.map((q: AttemptQuestion) => q.id),
          data.answers ?? [],
          recoveredDrafts
        );
        resilienceRef.current = initState;
        setResilience(initState);

        if (initState.pendingQueue.length > 0) {
          setStatusBanner(
            `Recovered ${initState.pendingQueue.length} unsynced local draft(s) after reload — synchronizing with server.`
          );
          setTimeout(() => flushPendingQueue(), 200);
        }
      } catch (err) {
        if (active) {
          setLoadError(err instanceof ApiError ? err.message : 'Unable to load examination session.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadAttempt();
    return () => {
      active = false;
    };
  }, [attemptId, flushPendingQueue, onFinished]);

  // Authoritative server-synced countdown tick (1s)
  useEffect(() => {
    if (!deadlineAt) return;
    const interval = window.setInterval(() => {
      const estimatedServerNow = Date.now() + serverOffsetMs;
      const rem = Math.max(0, Math.floor((new Date(deadlineAt).getTime() - estimatedServerNow) / 1000));
      setRemainingSeconds(rem);
      if (rem === 0) {
        // Trigger authoritative server heartbeat to finalize cleanly
        apiRequest<any>(`/api/attempts/${attemptId}/heartbeat`, { method: 'POST' })
          .then((hb) => {
            if (hb.expired) {
              clearLocalDrafts(attemptId);
              onFinished(hb.receipt ?? { status: 'auto_finalized' });
            }
          })
          .catch(() => {
            // Will finalize when network resumes
          });
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [attemptId, deadlineAt, onFinished, serverOffsetMs]);

  // Periodic server heartbeat & announcement poll (every 12s)
  useEffect(() => {
    const hb = window.setInterval(async () => {
      if (effectivelyOffline) return;
      try {
        const res = await apiRequest<any>(`/api/attempts/${attemptId}/heartbeat`, {
          method: 'POST',
          respectSimulator: true,
        });
        setServerOffsetMs(new Date(res.server_time).getTime() - Date.now());
        setRemainingSeconds(res.remaining_seconds);
        if (res.announcements) setAnnouncements(res.announcements);
        if (res.expired) {
          clearLocalDrafts(attemptId);
          onFinished(res.receipt ?? { status: 'auto_finalized' });
        } else if (resilienceRef.current && resilienceRef.current.pendingQueue.length > 0) {
          flushPendingQueue();
        }
      } catch {
        // Silent retry on next tick
      }
    }, 12000);
    return () => window.clearInterval(hb);
  }, [attemptId, effectivelyOffline, flushPendingQueue, onFinished]);

  // Browser online/offline + tab visibility neutral telemetry listeners
  useEffect(() => {
    const handleOnline = () => {
      setBrowserOnline(true);
      setStatusBanner('Connectivity restored — synchronizing pending local drafts...');
      apiRequest(`/api/attempts/${attemptId}/events`, {
        method: 'POST',
        body: {
          event_type: 'connection_restored',
          summary: 'Browser connectivity restored; pending answer queue reconciled.',
        },
      }).catch(() => {});
      flushPendingQueue();
    };
    const handleOffline = () => {
      setBrowserOnline(false);
      setStatusBanner('Connection lost — continue working. Answers are preserved locally until reconnected.');
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        apiRequest(`/api/attempts/${attemptId}/events`, {
          method: 'POST',
          body: {
            event_type: 'tab_visibility_change',
            summary: 'Browser tab lost foreground visibility (neutral technical signal).',
          },
        }).catch(() => {});
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [attemptId, flushPendingQueue]);

  // Redraw scratchpad canvas when strokes change
  useEffect(() => {
    const canvas = scratchCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of strokes) {
      if (s.points.length < 2) continue;
      ctx.beginPath();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length; i += 1) {
        ctx.lineTo(s.points[i].x, s.points[i].y);
      }
      ctx.stroke();
    }
  }, [strokes, showScratchpad]);

  const handleSimulatorChange = async (mode: SimulatedNetworkMode) => {
    const prevMode = simMode;
    setSimulatedNetworkMode(mode);
    setSimMode(mode);
    if (mode === 'offline') {
      setStatusBanner('Simulated network outage active — edits save locally as Pending Sync.');
    } else if (mode === 'timeout') {
      setStatusBanner('Simulated API timeout active — requests time out safely without losing drafts.');
    } else {
      setStatusBanner('Connection restored — flushing queued local drafts idempotently...');
      if (prevMode !== 'online') {
        apiRequest(`/api/attempts/${attemptId}/events`, {
          method: 'POST',
          body: {
            event_type: 'connection_restored',
            summary: `Recovered from ${prevMode} interruption; reconciling pending drafts.`,
          },
        }).catch(() => {});
      }
      await flushPendingQueue();
      setTimeout(() => setStatusBanner(null), 3500);
    }
  };

  const handleEditAnswer = (snapshotId: string, nextPayload: AnswerPayload, immediate = true) => {
    updateResilience((prev) => applyLocalEdit(prev, snapshotId, nextPayload, effectivelyOffline));

    if (writeDebounceRef.current) {
      window.clearTimeout(writeDebounceRef.current);
      writeDebounceRef.current = null;
    }

    if (effectivelyOffline) return;

    if (immediate) {
      setTimeout(() => syncQuestionToServer(snapshotId), 20);
    } else {
      writeDebounceRef.current = window.setTimeout(() => {
        syncQuestionToServer(snapshotId);
      }, 650);
    }
  };

  const saveScratchpadServer = (nextNotes: string, nextStrokes: Stroke[]) => {
    if (effectivelyOffline) return;
    apiRequest(`/api/attempts/${attemptId}/scratchpad`, {
      method: 'PUT',
      body: { notes_text: nextNotes, strokes: nextStrokes },
    }).catch(() => {});
  };

  const updatePreferences = async (next: WorkspacePreferences) => {
    setPrefs(next);
    onPreferencesChange(next);
    try {
      await apiRequest('/api/candidate/preferences', { method: 'PUT', body: next });
    } catch {
      // Keep local preference active even if temporarily offline
    }
  };

  const handleSubmitExam = async () => {
    setSubmitting(true);
    try {
      // Attempt to flush any pending answers before final submission
      if (!effectivelyOffline && resilienceRef.current && resilienceRef.current.pendingQueue.length > 0) {
        await flushPendingQueue();
      }
      const res = await apiRequest<{ receipt: any }>(`/api/attempts/${attemptId}/submit`, {
        method: 'POST',
        respectSimulator: true,
        body: { idempotency_key: submitIdempotencyKeyRef.current },
      });
      clearLocalDrafts(attemptId);
      setSimulatedNetworkMode('online');
      onFinished(res.receipt);
    } catch (err) {
      setShowSubmitModal(false);
      setStatusBanner(
        err instanceof ApiError
          ? `Submission paused (${err.message}). Reconnect before deadline to finalize—your idempotency key prevents duplicate submission.`
          : 'Submission could not reach server. Retry once connected.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F6F5F2] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <p className="font-display text-lg font-bold text-[#161B22]">Restoring Examination Session...</p>
          <p className="text-sm text-[#525B65]">Synchronizing server-authoritative clock and confirmed answers.</p>
        </div>
      </div>
    );
  }

  if (loadError || !resilience) {
    return (
      <div className="min-h-screen bg-[#F6F5F2] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2DFD8] rounded-xl p-8 max-w-md w-full space-y-4">
          <h1 className="font-display text-xl font-bold text-[#991B1B]">Unable to Open Examination</h1>
          <p className="text-sm text-[#434B54]">{loadError || 'Attempt session unavailable.'}</p>
          <button
            type="button"
            onClick={onExit}
            className="px-4 py-2 text-sm font-semibold text-white bg-[#161B22] rounded-lg cursor-pointer"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  const currentQ = questions[currentIndex];
  const qState = currentQ ? resilience.questions[currentQ.id] : null;
  const summary = summarizeSyncHealth(resilience);

  // Surface theme & font classes from Workspace Preferences (Req 4.7)
  const themeBg =
    prefs.surface_theme === 'high_contrast'
      ? 'bg-white text-black'
      : prefs.surface_theme === 'crisp_light'
        ? 'bg-[#FAFAFA] text-[#111827]'
        : 'bg-[#F6F5F2] text-[#161B22]';
  const fontSizeClass =
    prefs.font_scale === 'extra_large'
      ? 'text-xl'
      : prefs.font_scale === 'large'
        ? 'text-lg'
        : 'text-base';
  const lineHeightClass = prefs.line_spacing === 'relaxed' ? 'leading-loose' : 'leading-relaxed';

  const timerUrgent = remainingSeconds <= 300;

  const navigatorPanel = (
    <aside className="lg:w-72 shrink-0 space-y-4">
      <div className="bg-white border border-[#E2DFD8] rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-bold text-[#161B22]">Question Navigator</h2>
          <span className="font-mono-num text-xs text-[#646D78]">
            {summary.answeredCount}/{questions.length}
          </span>
        </div>

        <div className="grid grid-cols-5 gap-2">
          {questions.map((q, idx) => {
            const st = resilience.questions[q.id];
            const isCurrent = idx === currentIndex;
            const answered = isAnswerNonEmpty(st?.local);
            const pending =
              st?.syncStatus === 'pending_offline' || st?.syncStatus === 'error' || st?.syncStatus === 'syncing';
            const flagged = st?.local.marked_for_review;

            let btnStyle = 'bg-[#F6F5F2] text-[#434B54] border-[#D8D4CB]';
            if (pending) btnStyle = 'bg-[#FEF3C7] text-[#92400E] border-[#D97706]';
            else if (answered) btnStyle = 'bg-[#E6F3F3] text-[#0A5B5E] border-[#0D7377]';

            return (
              <button
                key={q.id}
                type="button"
                aria-label={`Question ${idx + 1}${flagged ? ', marked for review' : ''}${pending ? ', pending sync' : answered ? ', server confirmed' : ', unanswered'}`}
                onClick={() => setCurrentIndex(idx)}
                className={`relative h-10 rounded-lg border text-xs font-mono-num font-semibold transition-all cursor-pointer ${btnStyle} ${
                  isCurrent ? 'ring-2 ring-[#161B22] ring-offset-1' : ''
                }`}
              >
                {idx + 1}
                {flagged && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-[#B45309]"
                  />
                )}
              </button>
            );
          })}
        </div>

        <dl className="pt-3 border-t border-[#EAE7E0] space-y-1.5 text-xs text-[#525B65]">
          <div className="flex justify-between">
            <dt>Server Confirmed</dt>
            <dd className="font-mono-num font-semibold text-[#15803D]">{summary.serverConfirmedCount}</dd>
          </div>
          <div className="flex justify-between">
            <dt>Pending Local Sync</dt>
            <dd className="font-mono-num font-semibold text-[#B45309]">{summary.pendingCount}</dd>
          </div>
          <div className="flex justify-between">
            <dt>Marked for Review</dt>
            <dd className="font-mono-num font-semibold text-[#161B22]">{summary.markedForReviewCount}</dd>
          </div>
          <div className="flex justify-between">
            <dt>Unanswered</dt>
            <dd className="font-mono-num font-semibold text-[#646D78]">{summary.unansweredCount}</dd>
          </div>
        </dl>

        <button
          type="button"
          onClick={() => setShowSubmitModal(true)}
          className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#161B22] hover:bg-[#273140] rounded-lg transition-colors cursor-pointer"
        >
          Review &amp; Submit Exam
        </button>
      </div>

      {/* Resilience Simulator Toggle (for live Web-e-Thon evaluation of Innovation 5.3) */}
      <div className="bg-white border border-[#E2DFD8] rounded-xl p-4 space-y-3">
        <button
          type="button"
          aria-expanded={showResiliencePanel}
          onClick={() => setShowResiliencePanel(!showResiliencePanel)}
          className="w-full flex items-center justify-between text-xs font-semibold text-[#161B22] cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-[#0D7377]" />
            Network Resilience Controls
          </span>
          <span className="text-[#0D7377]">{showResiliencePanel ? 'Hide' : 'Test'}</span>
        </button>
        {showResiliencePanel && (
          <div className="space-y-2.5 pt-2 border-t border-[#EAE7E0]">
            <p className="text-xs text-[#525B65] leading-relaxed">
              Test failure-resilient sync: switch offline, edit an answer (marked Pending Local), then reconnect to watch idempotent reconciliation while the server deadline remains authoritative.
            </p>
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#EAE7E0] rounded-lg">
              {(['online', 'offline', 'timeout'] as SimulatedNetworkMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => handleSimulatorChange(m)}
                  className={`py-1.5 text-xs font-semibold rounded-md capitalize cursor-pointer ${
                    simMode === m ? 'bg-white text-[#161B22]' : 'text-[#525B65]'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
            {summary.pendingCount > 0 && !effectivelyOffline && (
              <button
                type="button"
                onClick={() => flushPendingQueue()}
                className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold text-[#0D7377] bg-[#E6F3F3] rounded-md cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Sync Now ({summary.pendingCount})
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );

  return (
    <div className={`min-h-screen flex flex-col ${themeBg}`}>
      {/* Distraction-Free Focused Examination Header */}
      <header className="sticky top-0 z-30 bg-white border-b border-[#E2DFD8] px-4 sm:px-6 py-3">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <BrandMark size="sm" />
            <div className="hidden sm:block border-l border-[#E2DFD8] pl-4 min-w-0">
              <p className="text-xs font-mono-num text-[#0D7377] font-semibold">{examCode}</p>
              <h1 className="font-display text-sm font-bold text-[#161B22] truncate">{examTitle}</h1>
            </div>
          </div>

          {/* Real Connection / Sync Telemetry & Server-Authoritative Timer */}
          <div className="flex items-center gap-4 sm:gap-5">
            <div
              data-testid="network-sync-status"
              className={`inline-flex items-center gap-2 text-xs font-semibold ${
                effectivelyOffline
                  ? 'text-[#B91C1C]'
                  : summary.pendingCount > 0
                    ? 'text-[#B45309]'
                    : 'text-[#15803D]'
              }`}
            >
              {effectivelyOffline ? <WifiOff className="w-4 h-4" /> : <Wifi className="w-4 h-4" />}
              <span className="whitespace-nowrap">
                {effectivelyOffline
                  ? `Offline · ${summary.pendingCount} Pending Local`
                  : summary.pendingCount > 0
                    ? `Syncing (${summary.pendingCount} Pending)`
                    : 'All Saved on Server'}
              </span>
            </div>

            <div
              data-testid="server-timer"
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg border font-mono-num text-sm font-bold ${
                timerUrgent
                  ? 'bg-[#FDF2F2] border-[#F5C2C2] text-[#B91C1C]'
                  : 'bg-[#F6F5F2] border-[#D8D4CB] text-[#161B22]'
              }`}
            >
              <Clock className="w-4 h-4" />
              <span>{formatTimer(remainingSeconds)}</span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Toggle digital scratchpad"
                onClick={() => setShowScratchpad((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border cursor-pointer ${
                  showScratchpad
                    ? 'bg-[#E6F3F3] border-[#0D7377] text-[#0A5B5E]'
                    : 'bg-white border-[#D8D4CB] text-[#434B54]'
                }`}
              >
                <PenTool className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Scratchpad</span>
              </button>
              <button
                type="button"
                aria-label="Workspace preferences"
                onClick={() => setShowPrefs((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border cursor-pointer ${
                  showPrefs
                    ? 'bg-[#E6F3F3] border-[#0D7377] text-[#0A5B5E]'
                    : 'bg-white border-[#D8D4CB] text-[#434B54]'
                }`}
              >
                <Sliders className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Layout</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Network / Recovery Notice Banner */}
      {statusBanner && (
        <div role="status" className="bg-[#FFFBEB] border-b border-[#FDE68A] px-6 py-2.5 text-xs text-[#92400E]">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
            <span className="font-medium">{statusBanner}</span>
            <button type="button" onClick={() => setStatusBanner(null)} className="underline cursor-pointer">
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Live Examiner Announcements Strip (Req 3.6) */}
      {announcements.length > 0 && (
        <div className="bg-[#E6F3F3] border-b border-[#C6E4E4] px-6 py-2.5 text-xs text-[#0A4F52]">
          <div className="max-w-7xl mx-auto flex items-start gap-2.5">
            <Megaphone className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <strong>Announcement — {announcements[0].title}:</strong> {announcements[0].message}
            </div>
          </div>
        </div>
      )}

      {/* Workspace Preferences Drawer (Req 4.7) */}
      {showPrefs && (
        <div className="bg-white border-b border-[#E2DFD8] px-6 py-4">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center gap-6 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#161B22]">Text Size:</span>
              {(['standard', 'large', 'extra_large'] as const).map((fs) => (
                <button
                  key={fs}
                  type="button"
                  onClick={() => updatePreferences({ ...prefs, font_scale: fs })}
                  className={`px-2.5 py-1 rounded border cursor-pointer capitalize ${
                    prefs.font_scale === fs ? 'bg-[#0D7377] text-white border-[#0D7377]' : 'border-[#D8D4CB]'
                  }`}
                >
                  {fs.replace('_', ' ')}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#161B22]">Contrast:</span>
              {(['warm_paper', 'crisp_light', 'high_contrast'] as const).map((th) => (
                <button
                  key={th}
                  type="button"
                  onClick={() => updatePreferences({ ...prefs, surface_theme: th })}
                  className={`px-2.5 py-1 rounded border cursor-pointer capitalize ${
                    prefs.surface_theme === th ? 'bg-[#0D7377] text-white border-[#0D7377]' : 'border-[#D8D4CB]'
                  }`}
                >
                  {th.replace('_', ' ')}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#161B22]">Navigator:</span>
              {(['left', 'right'] as const).map((pos) => (
                <button
                  key={pos}
                  type="button"
                  onClick={() => updatePreferences({ ...prefs, navigator_position: pos })}
                  className={`px-2.5 py-1 rounded border cursor-pointer capitalize ${
                    prefs.navigator_position === pos ? 'bg-[#0D7377] text-white border-[#0D7377]' : 'border-[#D8D4CB]'
                  }`}
                >
                  {pos}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#161B22]">Line Spacing:</span>
              {(['comfortable', 'relaxed'] as const).map((ls) => (
                <button
                  key={ls}
                  type="button"
                  onClick={() => updatePreferences({ ...prefs, line_spacing: ls })}
                  className={`px-2.5 py-1 rounded border cursor-pointer capitalize ${
                    prefs.line_spacing === ls ? 'bg-[#0D7377] text-white border-[#0D7377]' : 'border-[#D8D4CB]'
                  }`}
                >
                  {ls}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Main Active Examination Layout */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 flex flex-col lg:flex-row gap-8">
        {prefs.navigator_position === 'left' && navigatorPanel}

        {/* Active Question Stage */}
        <section className="flex-1 min-w-0 space-y-6">
          {currentQ && qState && (
            <div className="bg-white border border-[#E2DFD8] rounded-2xl p-6 sm:p-8 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#EAE7E0]">
                <div className="text-xs text-[#646D78]">
                  <span className="font-mono-num font-bold text-[#161B22]">
                    Question {currentIndex + 1} of {questions.length}
                  </span>
                  {' · '}
                  <span>{currentQ.category}</span>
                  {' · '}
                  <span className="capitalize">{currentQ.question_type.replace('_', ' ')}</span>
                </div>

                <div className="flex items-center gap-4">
                  {/* Explicit Per-Question Server-Confirmed vs Pending Local State */}
                  <span
                    data-testid="question-sync-badge"
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      qState.syncStatus === 'synced'
                        ? 'text-[#15803D]'
                        : qState.syncStatus === 'pending_offline' || qState.syncStatus === 'error'
                          ? 'text-[#B45309]'
                          : 'text-[#646D78]'
                    }`}
                  >
                    {qState.syncStatus === 'synced' && (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Server Confirmed (v{qState.serverVersion})
                      </>
                    )}
                    {qState.syncStatus === 'syncing' && 'Saving to server...'}
                    {qState.syncStatus === 'pending_offline' && (
                      <>
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Pending Local Draft (Not yet on server)
                      </>
                    )}
                    {qState.syncStatus === 'error' && 'Sync Retrying...'}
                    {qState.syncStatus === 'unanswered' && 'Not answered yet'}
                  </span>

                  <span className="font-mono-num text-xs font-semibold text-[#0D7377]">
                    {currentQ.marks} marks
                  </span>
                </div>
              </div>

              <h2 className={`font-medium ${fontSizeClass} ${lineHeightClass}`}>{currentQ.prompt}</h2>

              {currentQ.question_type === 'multi_select' && (
                <p className="text-xs text-[#525B65]">
                  Select all options that apply.{currentQ.partial_credit ? ' Partial credit is enabled.' : ''}
                </p>
              )}

              {currentQ.question_type === 'written' ? (
                <div className="space-y-2">
                  <label htmlFor="written-answer-input" className="sr-only">
                    Written response for question {currentIndex + 1}
                  </label>
                  <textarea
                    id="written-answer-input"
                    rows={8}
                    value={qState.local.written_text}
                    onChange={(e) =>
                      handleEditAnswer(
                        currentQ.id,
                        { ...qState.local, written_text: e.target.value },
                        false
                      )
                    }
                    placeholder="Type your response here. Autosave triggers automatically..."
                    className={`w-full p-4 bg-[#FAF9F6] border border-[#D8D4CB] rounded-xl focus:bg-white focus:border-[#0D7377] transition-colors ${fontSizeClass} ${lineHeightClass}`}
                  />
                  <div className="flex justify-between text-xs text-[#646D78] font-mono-num">
                    <span>{qState.local.written_text.trim().split(/\s+/).filter(Boolean).length} words</span>
                    {qState.serverSavedAt && (
                      <span>Last confirmed: {new Date(qState.serverSavedAt).toLocaleTimeString()}</span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3" role={currentQ.question_type === 'single_mcq' ? 'radiogroup' : 'group'}>
                  {currentQ.options.map((opt) => {
                    const checked = qState.local.selected_option_ids.includes(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className={`flex items-start gap-3.5 p-4 rounded-xl border cursor-pointer transition-colors ${
                          checked
                            ? 'bg-[#E6F3F3] border-[#0D7377]'
                            : 'bg-[#FAF9F6] border-[#E2DFD8] hover:border-[#B9B4A8]'
                        }`}
                      >
                        <input
                          type={currentQ.question_type === 'single_mcq' ? 'radio' : 'checkbox'}
                          name={`q-${currentQ.id}`}
                          checked={checked}
                          onChange={() => {
                            const nextIds =
                              currentQ.question_type === 'single_mcq'
                                ? [opt.id]
                                : checked
                                  ? qState.local.selected_option_ids.filter((id) => id !== opt.id)
                                  : [...qState.local.selected_option_ids, opt.id];
                            handleEditAnswer(
                              currentQ.id,
                              { ...qState.local, selected_option_ids: nextIds },
                              true
                            );
                          }}
                          className="mt-1 w-4 h-4 accent-[#0D7377] shrink-0"
                        />
                        <span className={`${fontSizeClass} ${lineHeightClass}`}>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {/* Bottom Navigation Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-5 border-t border-[#EAE7E0]">
                <button
                  type="button"
                  onClick={() =>
                    handleEditAnswer(
                      currentQ.id,
                      { ...qState.local, marked_for_review: !qState.local.marked_for_review },
                      true
                    )
                  }
                  className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border cursor-pointer ${
                    qState.local.marked_for_review
                      ? 'bg-[#FEF3C7] border-[#D97706] text-[#92400E]'
                      : 'bg-white border-[#D8D4CB] text-[#434B54]'
                  }`}
                >
                  <Flag className="w-3.5 h-3.5" />
                  {qState.local.marked_for_review ? 'Marked for Review' : 'Mark for Review'}
                </button>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={currentIndex === 0}
                    onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-white border border-[#D8D4CB] rounded-lg disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Previous
                  </button>
                  {currentIndex < questions.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => setCurrentIndex((i) => Math.min(questions.length - 1, i + 1))}
                      className="inline-flex items-center gap-1.5 px-5 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                    >
                      Next
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowSubmitModal(true)}
                      className="px-5 py-2 text-sm font-semibold text-white bg-[#161B22] hover:bg-[#273140] rounded-lg cursor-pointer"
                    >
                      Review &amp; Submit
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Isolated Digital Scratchpad Panel (Req 4.8) */}
          {showScratchpad && (
            <section
              aria-label="Digital Scratchpad"
              className="bg-white border border-[#E2DFD8] rounded-2xl p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-base font-bold text-[#161B22]">Digital Scratchpad</h3>
                  <p className="text-xs text-[#646D78]">
                    Private rough work area — strictly isolated from your official answers and marks.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPenMode('pen')}
                    className={`px-2.5 py-1.5 text-xs font-semibold rounded border cursor-pointer ${
                      penMode === 'pen' ? 'bg-[#0D7377] text-white border-[#0D7377]' : 'border-[#D8D4CB]'
                    }`}
                  >
                    Pen
                  </button>
                  <button
                    type="button"
                    onClick={() => setPenMode('eraser')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded border cursor-pointer ${
                      penMode === 'eraser' ? 'bg-[#161B22] text-white border-[#161B22]' : 'border-[#D8D4CB]'
                    }`}
                  >
                    <Eraser className="w-3.5 h-3.5" />
                    Eraser
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStrokes([]);
                      saveScratchpadServer(scratchNotes, []);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#B91C1C] border border-[#F5C2C2] rounded cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear Sketch
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <textarea
                  rows={6}
                  aria-label="Scratchpad text notes"
                  value={scratchNotes}
                  onChange={(e) => setScratchNotes(e.target.value)}
                  onBlur={() => saveScratchpadServer(scratchNotes, strokes)}
                  placeholder="Jot formulas, outlines, or calculations here..."
                  className="w-full p-3.5 text-sm bg-[#FAF9F6] border border-[#D8D4CB] rounded-xl"
                />
                <div className="border border-[#D8D4CB] rounded-xl bg-[#FAF9F6] overflow-hidden">
                  <canvas
                    ref={scratchCanvasRef}
                    width={460}
                    height={176}
                    className="w-full h-44 touch-none cursor-crosshair block"
                    onPointerDown={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pt = {
                        x: ((e.clientX - rect.left) / rect.width) * 460,
                        y: ((e.clientY - rect.top) / rect.height) * 176,
                      };
                      drawingStrokeRef.current = {
                        points: [pt],
                        color: penMode === 'eraser' ? '#FAF9F6' : '#0D7377',
                        width: penMode === 'eraser' ? 14 : 2.2,
                      };
                    }}
                    onPointerMove={(e) => {
                      if (!drawingStrokeRef.current) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pt = {
                        x: ((e.clientX - rect.left) / rect.width) * 460,
                        y: ((e.clientY - rect.top) / rect.height) * 176,
                      };
                      drawingStrokeRef.current.points.push(pt);
                      setStrokes((prev) => [...prev.slice(0, -1), { ...drawingStrokeRef.current! }]);
                    }}
                    onPointerUp={() => {
                      if (!drawingStrokeRef.current) return;
                      const finished = drawingStrokeRef.current;
                      drawingStrokeRef.current = null;
                      setStrokes((prev) => {
                        const next = [...prev, finished];
                        saveScratchpadServer(scratchNotes, next);
                        return next;
                      });
                    }}
                  />
                </div>
              </div>
            </section>
          )}
        </section>

        {prefs.navigator_position === 'right' && navigatorPanel}
      </main>

      {/* Pre-Submission Review Modal */}
      {showSubmitModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="submit-review-title"
          className="fixed inset-0 z-50 bg-[#161B22]/55 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white border border-[#E2DFD8] rounded-2xl max-w-lg w-full p-7 space-y-5">
            <h2 id="submit-review-title" className="font-display text-xl font-bold text-[#161B22]">
              Confirm Final Examination Submission
            </h2>

            <dl className="grid grid-cols-2 gap-4 bg-[#FAF9F6] border border-[#EAE7E0] rounded-xl p-4 text-sm">
              <div>
                <dt className="text-xs text-[#646D78]">Answered</dt>
                <dd className="font-mono-num text-xl font-bold text-[#161B22]">
                  {summary.answeredCount} / {questions.length}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[#646D78]">Unanswered</dt>
                <dd className="font-mono-num text-xl font-bold text-[#525B65]">{summary.unansweredCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#646D78]">Marked for Review</dt>
                <dd className="font-mono-num text-lg font-semibold text-[#B45309]">{summary.markedForReviewCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#646D78]">Pending Local Sync</dt>
                <dd className="font-mono-num text-lg font-semibold text-[#0D7377]">{summary.pendingCount}</dd>
              </div>
            </dl>

            {effectivelyOffline && (
              <p className="text-xs text-[#B91C1C] bg-[#FDF2F2] border border-[#F5C2C2] rounded-lg p-3">
                You are currently offline. Restore connectivity before final submission so pending local drafts can synchronize to the server.
              </p>
            )}

            <p className="text-xs text-[#525B65]">
              Submission is idempotent and generates a server-signed receipt hash. Once submitted, answers cannot be edited.
            </p>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowSubmitModal(false)}
                className="px-4 py-2 text-sm font-medium text-[#434B54] cursor-pointer"
              >
                Return to Questions
              </button>
              <button
                type="button"
                disabled={submitting || effectivelyOffline}
                onClick={handleSubmitExam}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] disabled:opacity-50 rounded-lg cursor-pointer"
              >
                {submitting ? 'Finalizing...' : 'Submit Examination'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
