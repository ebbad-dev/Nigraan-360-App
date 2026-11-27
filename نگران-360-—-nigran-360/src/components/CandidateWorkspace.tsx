import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  Clock,
  CheckCircle2,
  Calendar,
  ArrowRight,
  Download,
  ShieldCheck,
  LogOut,
  FileText,
  ArrowLeft,
  AlertCircle,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { ActiveExamWorkspace } from './ActiveExamWorkspace';
import { apiRequest, downloadProtectedPdf, ApiError } from '../utils/api';
import type { UserProfile, CandidateExamCard, WorkspacePreferences } from '../types';

interface CandidateWorkspaceProps {
  user: UserProfile;
  preferences: WorkspacePreferences;
  onPreferencesChange: (prefs: WorkspacePreferences) => void;
  onLogout: () => void;
  onOpenVerify: (code?: string) => void;
}

type CandTab = 'available' | 'upcoming' | 'completed';

const ACTIVE_ATTEMPT_KEY = 'nigran360_active_attempt_id';

export const CandidateWorkspace: React.FC<CandidateWorkspaceProps> = ({
  user,
  preferences,
  onPreferencesChange,
  onLogout,
  onOpenVerify,
}) => {
  const [tab, setTab] = useState<CandTab>('available');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [available, setAvailable] = useState<CandidateExamCard[]>([]);
  const [upcoming, setUpcoming] = useState<CandidateExamCard[]>([]);
  const [completed, setCompleted] = useState<CandidateExamCard[]>([]);

  // Sub-views
  const [readinessExam, setReadinessExam] = useState<CandidateExamCard | null>(null);
  const [startingExam, setStartingExam] = useState(false);
  const [activeAttemptId, setActiveAttemptId] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem(ACTIVE_ATTEMPT_KEY);
    } catch {
      return null;
    }
  });
  const [submissionReceipt, setSubmissionReceipt] = useState<any>(null);
  const [selectedResult, setSelectedResult] = useState<any>(null);

  const loadDashboard = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{
        available: CandidateExamCard[];
        upcoming: CandidateExamCard[];
        completed: CandidateExamCard[];
      }>('/api/candidate/dashboard');
      setAvailable(data.available);
      setUpcoming(data.upcoming);
      setCompleted(data.completed);

      // Automatic refresh recovery: if an in-progress attempt exists on server and user had it open
      const savedActive = window.sessionStorage.getItem(ACTIVE_ATTEMPT_KEY);
      if (savedActive) {
        const stillInProgress = data.available.some(
          (ex) => ex.attempt_id === savedActive && ex.attempt_status === 'in_progress'
        );
        if (!stillInProgress) {
          window.sessionStorage.removeItem(ACTIVE_ATTEMPT_KEY);
          setActiveAttemptId(null);
        }
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load candidate dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, []);

  const enterAttempt = async (examId: string) => {
    setStartingExam(true);
    setError(null);
    try {
      const res = await apiRequest<{ attempt_id: string }>(`/api/exams/${examId}/start`, {
        method: 'POST',
      });
      window.sessionStorage.setItem(ACTIVE_ATTEMPT_KEY, res.attempt_id);
      setActiveAttemptId(res.attempt_id);
      setReadinessExam(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to start examination.');
    } finally {
      setStartingExam(false);
    }
  };

  const openPublishedResult = async (attemptId: string) => {
    setError(null);
    try {
      const res = await apiRequest(`/api/candidate/results/${attemptId}`);
      setSelectedResult(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Result not available yet.');
    }
  };

  // Active Exam Full-Screen Focus Mode
  if (activeAttemptId) {
    return (
      <ActiveExamWorkspace
        attemptId={activeAttemptId}
        initialPreferences={preferences}
        onPreferencesChange={onPreferencesChange}
        onFinished={(receipt) => {
          window.sessionStorage.removeItem(ACTIVE_ATTEMPT_KEY);
          setActiveAttemptId(null);
          setSubmissionReceipt(receipt);
          loadDashboard();
        }}
        onExit={() => {
          window.sessionStorage.removeItem(ACTIVE_ATTEMPT_KEY);
          setActiveAttemptId(null);
          loadDashboard();
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F6F5F2] text-[#161B22] flex flex-col">
      {/* Clean 3-Zone Top Bar */}
      <header className="bg-white border-b border-[#E2DFD8] sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-6">
          <BrandMark size="md" />

          <nav aria-label="Candidate navigation" className="hidden sm:flex items-center gap-6 text-sm font-medium text-[#434B54]">
            <button
              type="button"
              onClick={() => {
                setSelectedResult(null);
                setReadinessExam(null);
                setSubmissionReceipt(null);
                setTab('available');
              }}
              className={`hover:text-[#161B22] cursor-pointer whitespace-nowrap shrink-0 ${
                tab === 'available' && !selectedResult ? 'text-[#0D7377] font-semibold' : ''
              }`}
            >
              Available ({available.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedResult(null);
                setReadinessExam(null);
                setTab('upcoming');
              }}
              className={`hover:text-[#161B22] cursor-pointer whitespace-nowrap shrink-0 ${
                tab === 'upcoming' && !selectedResult ? 'text-[#0D7377] font-semibold' : ''
              }`}
            >
              Upcoming ({upcoming.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedResult(null);
                setReadinessExam(null);
                setTab('completed');
              }}
              className={`hover:text-[#161B22] cursor-pointer whitespace-nowrap shrink-0 ${
                tab === 'completed' && !selectedResult ? 'text-[#0D7377] font-semibold' : ''
              }`}
            >
              Completed &amp; Results ({completed.length})
            </button>
          </nav>

          <div className="flex items-center gap-4 shrink-0">
            <div className="hidden md:block text-right">
              <div className="text-sm font-semibold text-[#161B22] leading-tight">{user.full_name}</div>
              <div className="text-xs font-mono-num text-[#646D78]">{user.roll_number || user.email}</div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#434B54] border border-[#D8D4CB] hover:border-[#161B22] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl w-full mx-auto px-6 py-10 flex-1 space-y-8">
        {error && (
          <div role="alert" className="p-4 rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] text-sm text-[#991B1B] flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Submission Receipt Banner */}
        {submissionReceipt && (
          <motion.section
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-white border border-[#BFE7CA] rounded-2xl p-6 space-y-3"
          >
            <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#15803D]">
              <CheckCircle2 className="w-5 h-5" />
              Examination Submitted &amp; Receipt Issued
            </div>
            <p className="text-sm text-[#434B54]">
              Your responses are locked and stored on the server. Objective items have been graded automatically; full scores will appear once your examiner publishes results.
            </p>
            <div className="flex flex-wrap gap-6 text-xs font-mono-num text-[#161B22] pt-1">
              <span>Receipt Hash: <strong>{submissionReceipt.receipt_hash}</strong></span>
              <span>Status: <strong className="capitalize">{String(submissionReceipt.status || '').replace('_', ' ')}</strong></span>
              {submissionReceipt.submitted_at && (
                <span>Confirmed At: <strong>{new Date(submissionReceipt.submitted_at).toLocaleString()}</strong></span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSubmissionReceipt(null)}
              className="text-xs font-semibold text-[#0D7377] underline cursor-pointer"
            >
              Dismiss Receipt
            </button>
          </motion.section>
        )}

        {/* Readiness & Instructions Screen */}
        {readinessExam ? (
          <motion.section
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="max-w-3xl mx-auto bg-white border border-[#E2DFD8] rounded-2xl p-8 space-y-6"
          >
            <button
              type="button"
              onClick={() => setReadinessExam(null)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#525B65] hover:text-[#161B22] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Available Examinations
            </button>

            <div>
              <p className="text-xs font-mono-num font-semibold text-[#0D7377]">{readinessExam.code}</p>
              <h1 className="font-display text-3xl font-bold text-[#161B22] mt-1">{readinessExam.title}</h1>
              <p className="text-base text-[#525B65] mt-2">{readinessExam.description}</p>
            </div>

            <dl className="grid grid-cols-3 gap-4 py-4 border-y border-[#EAE7E0] text-sm">
              <div>
                <dt className="text-xs text-[#646D78]">Duration</dt>
                <dd className="font-mono-num text-lg font-bold text-[#161B22]">{readinessExam.duration_minutes} min</dd>
              </div>
              <div>
                <dt className="text-xs text-[#646D78]">Questions</dt>
                <dd className="font-mono-num text-lg font-bold text-[#161B22]">{readinessExam.question_count}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#646D78]">Total Marks</dt>
                <dd className="font-mono-num text-lg font-bold text-[#0D7377]">{readinessExam.total_marks}</dd>
              </div>
            </dl>

            <div className="space-y-2">
              <h2 className="font-display text-base font-bold text-[#161B22]">Official Instructions</h2>
              <p className="text-sm text-[#434B54] leading-relaxed">{readinessExam.instructions}</p>
            </div>

            <div className="bg-[#FAF9F6] border border-[#EAE7E0] rounded-xl p-4 text-xs text-[#434B54] space-y-1.5">
              <p className="font-semibold text-[#161B22]">Failure-Resilient Session Guarantees:</p>
              <p>• Your deadline is tracked authoritatively on the server and never extends during outages.</p>
              <p>• Refreshing the browser automatically restores your active attempt, timer, and confirmed answers.</p>
              <p>• If connectivity drops, continue working—unsynced local drafts are clearly marked and queued for automatic reconciliation.</p>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setReadinessExam(null)}
                className="px-4 py-2.5 text-sm font-medium text-[#434B54] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={startingExam}
                onClick={() => enterAttempt(readinessExam.id)}
                className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
              >
                {startingExam
                  ? 'Entering Session...'
                  : readinessExam.attempt_id
                    ? 'Resume Examination'
                    : 'Begin Examination Now'}
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </motion.section>
        ) : selectedResult ? (
          /* Published Result Detailed View (Req 3.8, 4.2, 4.6) */
          <motion.section initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            <button
              type="button"
              onClick={() => setSelectedResult(null)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#525B65] hover:text-[#161B22] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Completed Examinations
            </button>

            <div className="bg-white border border-[#E2DFD8] rounded-2xl p-7 flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div>
                <p className="text-xs font-mono-num font-semibold text-[#0D7377]">
                  {selectedResult.result.exam_code} · Official Published Result
                </p>
                <h1 className="font-display text-3xl font-bold text-[#161B22] mt-1">
                  {selectedResult.result.exam_title}
                </h1>
                <p className="text-sm text-[#525B65] mt-2 font-mono-num">
                  Score: <strong className="text-[#161B22]">{selectedResult.result.total_score} / {selectedResult.result.max_possible_score}</strong>
                  {' · '}Objective {selectedResult.result.objective_score} · Written {selectedResult.result.written_score}
                  {' · '}
                  <span className={selectedResult.result.passed ? 'text-[#15803D] font-bold' : 'text-[#B91C1C] font-bold'}>
                    {selectedResult.result.passed ? 'PASSED' : 'DID NOT PASS'}
                  </span>
                </p>
                <div className="flex flex-wrap items-center gap-3 mt-5">
                  <button
                    type="button"
                    onClick={() =>
                      downloadProtectedPdf(
                        `/api/reports/attempt/${selectedResult.result.attempt_id}/pdf`,
                        `Nigran360-Result-${selectedResult.result.exam_code}.pdf`
                      )
                    }
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    Download Verifiable PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenVerify(selectedResult.verification.verification_code)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-[#161B22] border border-[#D8D4CB] hover:border-[#0D7377] rounded-lg cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4 text-[#0D7377]" />
                    Verify Code: {selectedResult.verification.verification_code}
                  </button>
                </div>
              </div>

              {selectedResult.verification?.qr_data_url && (
                <div className="text-center shrink-0">
                  <img
                    src={selectedResult.verification.qr_data_url}
                    alt={`QR code for ${selectedResult.verification.verification_code}`}
                    className="w-28 h-28 mx-auto rounded-lg border border-[#E2DFD8] p-1.5 bg-white"
                  />
                  <p className="font-mono-num text-[11px] text-[#646D78] mt-1.5">
                    {selectedResult.verification.verification_code}
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-4">
              {selectedResult.breakdown.map((item: any) => (
                <article key={item.snapshot_id} className="bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#161B22]">
                      Question {item.display_order} · {item.category} · {item.question_type.replace('_', ' ')}
                    </span>
                    <span className="font-mono-num font-bold text-[#0D7377]">
                      {item.awarded_marks} / {item.marks} marks
                    </span>
                  </div>
                  <p className="text-base font-medium text-[#161B22]">{item.prompt}</p>
                  {item.question_type === 'written' && (
                    <div className="p-3.5 rounded-lg bg-[#FAF9F6] border border-[#EAE7E0] text-sm text-[#434B54]">
                      {item.written_text || '(No response submitted)'}
                    </div>
                  )}
                  <p className="text-xs text-[#525B65]">
                    <strong>Evaluation Feedback:</strong> {item.grader_feedback || 'Evaluated'}
                  </p>
                </article>
              ))}
            </div>
          </motion.section>
        ) : (
          /* Main Candidate Dashboard */
          <div className="space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-[#0D7377]">Candidate Portal · {user.department || 'Enrolled Student'}</p>
                <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#161B22] mt-1">
                  Welcome, {user.full_name}
                </h1>
              </div>

              {/* Mobile / Inline Tab Switcher */}
              <div className="flex items-center gap-1 p-1 bg-[#EAE7E0] rounded-lg self-start">
                {(
                  [
                    { id: 'available', label: `Available (${available.length})` },
                    { id: 'upcoming', label: `Upcoming (${upcoming.length})` },
                    { id: 'completed', label: `Completed (${completed.length})` },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      tab === t.id ? 'bg-white text-[#161B22]' : 'text-[#525B65]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="h-48 bg-white border border-[#E2DFD8] rounded-xl animate-pulse" />
                <div className="h-48 bg-white border border-[#E2DFD8] rounded-xl animate-pulse" />
              </div>
            ) : (
              <>
                {tab === 'available' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {available.map((ex) => (
                      <article key={ex.id} className="bg-white border border-[#E2DFD8] rounded-2xl p-6 flex flex-col justify-between gap-5">
                        <div>
                          <div className="flex items-center justify-between text-xs text-[#646D78] mb-2">
                            <span className="font-mono-num font-semibold text-[#0D7377]">{ex.code}</span>
                            <span className="font-mono-num">{ex.duration_minutes} min · {ex.total_marks} marks</span>
                          </div>
                          <h2 className="font-display text-xl font-bold text-[#161B22]">{ex.title}</h2>
                          <p className="text-sm text-[#525B65] mt-2 leading-relaxed">{ex.description}</p>
                        </div>

                        <div className="pt-4 border-t border-[#EAE7E0] flex items-center justify-between gap-3">
                          <span className="text-xs text-[#646D78] inline-flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-[#0D7377]" />
                            {ex.attempt_id ? 'Attempt in progress' : `${ex.question_count} questions · Open now`}
                          </span>
                          <button
                            type="button"
                            onClick={() => setReadinessExam(ex)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {ex.attempt_id ? 'Resume Exam' : 'Enter Readiness'}
                            <ArrowRight className="w-4 h-4" />
                          </button>
                        </div>
                      </article>
                    ))}
                    {available.length === 0 && (
                      <div className="md:col-span-2 bg-white border border-[#E2DFD8] rounded-2xl p-10 flex flex-col sm:flex-row items-center gap-8">
                        <img
                          src="/src/assets/images/nigran_empty_state_1795786365765.jpg"
                          alt="Calm academic study desk representing no active examinations"
                          referrerPolicy="no-referrer"
                          className="w-44 h-32 rounded-xl object-cover border border-[#E2DFD8] shrink-0"
                        />
                        <div>
                          <h2 className="font-display text-xl font-bold text-[#161B22]">No Active Examinations Right Now</h2>
                          <p className="text-sm text-[#525B65] mt-1">
                            Check your Upcoming tab for scheduled access windows, or inspect published scores under Completed.
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {tab === 'upcoming' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {upcoming.map((ex) => (
                      <article key={ex.id} className="bg-white border border-[#E2DFD8] rounded-2xl p-6 space-y-4">
                        <div className="flex items-center justify-between text-xs text-[#646D78]">
                          <span className="font-mono-num font-semibold text-[#0D7377]">{ex.code}</span>
                          <span>Scheduled Window</span>
                        </div>
                        <h2 className="font-display text-xl font-bold text-[#161B22]">{ex.title}</h2>
                        <p className="text-sm text-[#525B65]">{ex.description}</p>
                        <div className="pt-4 border-t border-[#EAE7E0] flex items-center gap-2 text-xs font-mono-num text-[#434B54]">
                          <Calendar className="w-4 h-4 text-[#0D7377]" />
                          Opens: {new Date(ex.start_window).toLocaleString()} ({ex.duration_minutes} min)
                        </div>
                      </article>
                    ))}
                    {upcoming.length === 0 && (
                      <div className="md:col-span-2 bg-white border border-[#E2DFD8] rounded-2xl p-8 text-center text-sm text-[#525B65]">
                        No upcoming examinations are scheduled for your enrollment yet.
                      </div>
                    )}
                  </div>
                )}

                {tab === 'completed' && (
                  <div className="space-y-4">
                    {completed.map((ex) => (
                      <article
                        key={ex.id}
                        className="bg-white border border-[#E2DFD8] rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div>
                          <div className="text-xs font-mono-num text-[#646D78] mb-1">
                            {ex.code} · Submitted {ex.submitted_at ? new Date(ex.submitted_at).toLocaleString() : 'Closed'}
                          </div>
                          <h2 className="font-display text-lg font-bold text-[#161B22]">{ex.title}</h2>
                          <p className="text-sm text-[#525B65] mt-1">
                            {ex.results_published && ex.published_score !== null ? (
                              <span className="font-mono-num font-semibold text-[#0D7377]">
                                Published Score: {ex.published_score} / {ex.max_possible_score ?? ex.total_marks}
                              </span>
                            ) : (
                              'Submitted — awaiting examiner review and result publication.'
                            )}
                          </p>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          {ex.results_published && ex.attempt_id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => openPublishedResult(ex.attempt_id!)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                              >
                                <FileText className="w-4 h-4" />
                                View Detailed Result
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  downloadProtectedPdf(
                                    `/api/reports/attempt/${ex.attempt_id}/pdf`,
                                    `Nigran360-Result-${ex.code}.pdf`
                                  )
                                }
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[#161B22] border border-[#D8D4CB] rounded-lg cursor-pointer"
                              >
                                <Download className="w-4 h-4" />
                                PDF
                              </button>
                            </>
                          ) : (
                            <span className="text-xs font-medium text-[#646D78]">Results Pending</span>
                          )}
                        </div>
                      </article>
                    ))}
                    {completed.length === 0 && (
                      <div className="bg-white border border-[#E2DFD8] rounded-2xl p-8 text-center text-sm text-[#525B65]">
                        Completed examinations and published certificates will appear here.
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
};
