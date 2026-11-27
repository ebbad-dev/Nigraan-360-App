import React, { useEffect, useState } from 'react';
import {
  LayoutGrid,
  BookOpen,
  Upload,
  Radio,
  CheckSquare,
  BarChart3,
  LogOut,
  Plus,
  FlaskConical,
  Send,
  Download,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Users,
  FileCheck2,
  RefreshCw,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { BrandMark } from './BrandMark';
import { SandboxModal } from './SandboxModal';
import { apiRequest, downloadProtectedPdf, ApiError } from '../utils/api';
import type {
  UserProfile,
  ExaminationSummary,
  BankQuestion,
  QuestionType,
  DifficultyLevel,
} from '../types';

interface ExaminerWorkspaceProps {
  user: UserProfile;
  onLogout: () => void;
  onOpenVerify: (code?: string) => void;
}

type ExaminerTab = 'exams' | 'questions' | 'import' | 'monitoring' | 'grading' | 'analytics';

const SAMPLE_CANDIDATE_CSV = `full_name,email,roll_number,department
Hamza Tariq,hamza.tariq@nigran360.edu,CS-2026-041,Computer Science
Fatima Noor,fatima.noor@nigran360.edu,SE-2026-018,Software Engineering
Ayesha Khan,candidate@nigran360.edu,CS-2026-014,Computer Science
Invalid Row,not-an-email,,Computer Science`;

const SAMPLE_QUESTION_CSV = `prompt,category,topic,difficulty,question_type,marks,negative_marks,partial_credit,options,correct_options,rubric
"Which database property guarantees that an active attempt snapshot remains isolated from concurrent edits?",Database Architecture,Isolation,medium,single_mcq,2,0.5,false,"Atomicity|Snapshot Isolation|Eventual Consistency|Sharding",opt_2,""
"Select all valid techniques for handling interrupted exam submissions.",Distributed Systems,Idempotency,hard,multi_select,3,0,true,"Client-generated idempotency keys|Server-side submission receipts|Extending deadlines automatically on disconnect|Atomic database transactions",opt_1|opt_2|opt_4,""`;

export const ExaminerWorkspace: React.FC<ExaminerWorkspaceProps> = ({
  user,
  onLogout,
  onOpenVerify,
}) => {
  const [tab, setTab] = useState<ExaminerTab>('exams');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [exams, setExams] = useState<ExaminationSummary[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [examDetail, setExamDetail] = useState<any>(null);
  const [questions, setQuestions] = useState<BankQuestion[]>([]);
  const [allCandidates, setAllCandidates] = useState<UserProfile[]>([]);

  // Monitoring state
  const [monitoring, setMonitoring] = useState<any>(null);
  const [annTitle, setAnnTitle] = useState('');
  const [annMessage, setAnnMessage] = useState('');
  const [annPriority, setAnnPriority] = useState<'normal' | 'important'>('normal');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  // Grading state
  const [gradingData, setGradingData] = useState<any>(null);
  const [gradeInputs, setGradeInputs] = useState<Record<string, { marks: string; feedback: string }>>({});

  // Analytics & reports state
  const [analyticsData, setAnalyticsData] = useState<any>(null);
  const [verifications, setVerifications] = useState<any[]>([]);

  // Bulk import state
  const [importType, setImportType] = useState<'candidates' | 'questions'>('candidates');
  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importContent, setImportContent] = useState(SAMPLE_CANDIDATE_CSV);
  const [importPreview, setImportPreview] = useState<any>(null);
  const [importJobs, setImportJobs] = useState<any[]>([]);
  const [enrollImportedExamId, setEnrollImportedExamId] = useState('');

  // Modals
  const [showCreateExam, setShowCreateExam] = useState(false);
  const [showCreateQuestion, setShowCreateQuestion] = useState(false);
  const [sandboxData, setSandboxData] = useState<any>(null);

  // Create Exam form
  const [exCode, setExCode] = useState('');
  const [exTitle, setExTitle] = useState('');
  const [exDesc, setExDesc] = useState('');
  const [exInstr, setExInstr] = useState(
    'Read each question carefully. Your answers autosave continuously. If connectivity drops, local drafts will sync upon reconnection without altering your deadline.'
  );
  const [exDuration, setExDuration] = useState('45');
  const [exPassing, setExPassing] = useState('5');
  const [exSelectedQIds, setExSelectedQIds] = useState<string[]>([]);

  // Create Question form
  const [qCategory, setQCategory] = useState('Distributed Systems');
  const [qTopic, setQTopic] = useState('Resilience');
  const [qDifficulty, setQDifficulty] = useState<DifficultyLevel>('medium');
  const [qType, setQType] = useState<QuestionType>('single_mcq');
  const [qPrompt, setQPrompt] = useState('');
  const [qMarks, setQMarks] = useState('2');
  const [qNegMarks, setQNegMarks] = useState('0');
  const [qPartial, setQPartial] = useState(false);
  const [qRubric, setQRubric] = useState('');
  const [qOptions, setQOptions] = useState([
    { id: 'opt_1', label: '' },
    { id: 'opt_2', label: '' },
    { id: 'opt_3', label: '' },
    { id: 'opt_4', label: '' },
  ]);
  const [qCorrectIds, setQCorrectIds] = useState<string[]>(['opt_1']);
  const [qFilterType, setQFilterType] = useState<string>('all');

  const loadBaseData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [exRes, qRes, candRes, impRes, verRes] = await Promise.all([
        apiRequest<{ examinations: ExaminationSummary[] }>('/api/exams'),
        apiRequest<{ questions: BankQuestion[] }>('/api/questions'),
        apiRequest<{ users: UserProfile[] }>('/api/admin/users?role=candidate'),
        apiRequest<{ jobs: any[] }>('/api/imports/history'),
        apiRequest<{ verifications: any[] }>('/api/reports/verifications'),
      ]);
      setExams(exRes.examinations);
      setQuestions(qRes.questions);
      setAllCandidates(candRes.users);
      setImportJobs(impRes.jobs);
      setVerifications(verRes.verifications);

      const firstId = selectedExamId || exRes.examinations[0]?.id || '';
      if (firstId) {
        setSelectedExamId(firstId);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load examiner workspace.');
    } finally {
      setLoading(false);
    }
  };

  const loadSelectedExamDetail = async (examId: string) => {
    if (!examId) return;
    try {
      const detail = await apiRequest(`/api/exams/${examId}`);
      setExamDetail(detail);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load examination detail.');
    }
  };

  const loadMonitoring = async (examId: string) => {
    if (!examId) return;
    try {
      const data = await apiRequest(`/api/exams/${examId}/monitoring`);
      setMonitoring(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load live monitoring.');
    }
  };

  const loadGrading = async (examId: string) => {
    if (!examId) return;
    try {
      const data = await apiRequest(`/api/exams/${examId}/grading`);
      setGradingData(data);
      const nextInputs: Record<string, { marks: string; feedback: string }> = {};
      for (const att of data.attempts ?? []) {
        for (const ans of att.answers ?? []) {
          if (ans.question_type === 'written' && ans.answer_id) {
            nextInputs[ans.answer_id] = {
              marks: ans.awarded_marks !== null && ans.awarded_marks !== undefined ? String(ans.awarded_marks) : '',
              feedback: ans.grader_feedback || '',
            };
          }
        }
      }
      setGradeInputs(nextInputs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load grading queue.');
    }
  };

  const loadAnalytics = async (examId: string) => {
    if (!examId) return;
    try {
      const [an, ver] = await Promise.all([
        apiRequest(`/api/exams/${examId}/analytics`),
        apiRequest<{ verifications: any[] }>('/api/reports/verifications'),
      ]);
      setAnalyticsData(an);
      setVerifications(ver.verifications);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load analytics.');
    }
  };

  useEffect(() => {
    loadBaseData();
  }, []);

  useEffect(() => {
    if (!selectedExamId) return;
    if (tab === 'exams') loadSelectedExamDetail(selectedExamId);
    if (tab === 'monitoring') loadMonitoring(selectedExamId);
    if (tab === 'grading') loadGrading(selectedExamId);
    if (tab === 'analytics') loadAnalytics(selectedExamId);
  }, [selectedExamId, tab]);

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const chosenMarks = questions
      .filter((q) => exSelectedQIds.includes(q.id))
      .reduce((s, q) => s + q.marks, 0);
    const totalMarks = chosenMarks > 0 ? chosenMarks : 10;
    const now = Date.now();
    try {
      const res = await apiRequest<{ examination: ExaminationSummary }>('/api/exams', {
        method: 'POST',
        body: {
          code: exCode,
          title: exTitle,
          description: exDesc,
          instructions: exInstr,
          start_window: new Date(now - 5 * 60 * 1000).toISOString(),
          end_window: new Date(now + 48 * 3600 * 1000).toISOString(),
          duration_minutes: Number(exDuration),
          total_marks: totalMarks,
          passing_marks: Math.min(Number(exPassing), totalMarks),
          question_ids: exSelectedQIds,
        },
      });
      setShowCreateExam(false);
      setExCode('');
      setExTitle('');
      setExDesc('');
      setExSelectedQIds([]);
      setNotice(`Examination ${res.examination.code} created as Draft.`);
      await loadBaseData();
      setSelectedExamId(res.examination.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create examination.');
    }
  };

  const handleTransitionExam = async (examId: string, nextStatus: string) => {
    setError(null);
    try {
      await apiRequest(`/api/exams/${examId}/transition`, {
        method: 'POST',
        body: { status: nextStatus },
      });
      setNotice(`Examination status updated to '${nextStatus}'.`);
      await loadBaseData();
      await loadSelectedExamDetail(examId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Status transition blocked.');
    }
  };

  const handleEnrollAllCandidates = async (examId: string) => {
    if (allCandidates.length === 0) return;
    try {
      const res = await apiRequest<{ enrolled_count: number }>(`/api/exams/${examId}/enroll`, {
        method: 'POST',
        body: { candidate_ids: allCandidates.map((c) => c.id), eligible: true },
      });
      setNotice(`Enrolled ${res.enrolled_count} candidate(s) into examination.`);
      await loadSelectedExamDetail(examId);
      await loadBaseData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Enrollment failed.');
    }
  };

  const handleLaunchSandbox = async (examId: string) => {
    setError(null);
    try {
      const data = await apiRequest(`/api/exams/${examId}/sandbox`, { method: 'POST' });
      setSandboxData(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open sandbox.');
    }
  };

  const handleCreateQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanedOptions = qType === 'written' ? [] : qOptions.filter((o) => o.label.trim().length > 0);
    try {
      await apiRequest('/api/questions', {
        method: 'POST',
        body: {
          category: qCategory,
          topic: qTopic,
          difficulty: qDifficulty,
          question_type: qType,
          prompt: qPrompt,
          options: cleanedOptions,
          correct_option_ids: qType === 'written' ? [] : qCorrectIds.filter((id) => cleanedOptions.some((o) => o.id === id)),
          rubric: qRubric,
          marks: Number(qMarks),
          negative_marks: Number(qNegMarks),
          partial_credit: qPartial,
        },
      });
      setShowCreateQuestion(false);
      setQPrompt('');
      setQRubric('');
      setNotice('Question added to reusable Question Bank.');
      await loadBaseData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create question.');
    }
  };

  const handlePreviewImport = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ preview: any }>('/api/imports/preview', {
        method: 'POST',
        body: { import_type: importType, format: importFormat, content: importContent },
      });
      setImportPreview(res.preview);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import preview failed.');
    }
  };

  const handleCommitImport = async () => {
    setError(null);
    try {
      const res = await apiRequest<any>('/api/imports/commit', {
        method: 'POST',
        body: {
          import_type: importType,
          format: importFormat,
          content: importContent,
          enroll_exam_id: importType === 'candidates' && enrollImportedExamId ? enrollImportedExamId : undefined,
        },
      });
      setNotice(
        `Bulk import completed: ${res.imported_count} imported, ${res.duplicate_count} duplicate(s) skipped, ${res.error_count} invalid row(s) blocked.`
      );
      setImportPreview(null);
      await loadBaseData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import commit failed.');
    }
  };

  const handlePostAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExamId) return;
    try {
      await apiRequest(`/api/exams/${selectedExamId}/announcements`, {
        method: 'POST',
        body: { title: annTitle, message: annMessage, priority: annPriority },
      });
      setAnnTitle('');
      setAnnMessage('');
      setNotice('Announcement broadcasted to active candidates.');
      await loadMonitoring(selectedExamId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to broadcast announcement.');
    }
  };

  const handleReviewIncident = async (eventId: string, reviewStatus: 'acknowledged' | 'noted') => {
    try {
      await apiRequest(`/api/monitoring/events/${eventId}/review`, {
        method: 'PATCH',
        body: { review_status: reviewStatus, reviewer_note: reviewNotes[eventId] || '' },
      });
      setNotice('Monitoring event reviewed and logged.');
      await loadMonitoring(selectedExamId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Review update failed.');
    }
  };

  const handleSaveWrittenGrade = async (answerId: string) => {
    const entry = gradeInputs[answerId];
    if (!entry || entry.marks === '') {
      setError('Enter awarded marks before saving grade.');
      return;
    }
    setError(null);
    try {
      await apiRequest(`/api/grading/answers/${answerId}`, {
        method: 'POST',
        body: { awarded_marks: Number(entry.marks), grader_feedback: entry.feedback },
      });
      setNotice('Written response graded and attempt score recalculated.');
      await loadGrading(selectedExamId);
      await loadBaseData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Grade validation failed.');
    }
  };

  const handlePublishResults = async (examId: string) => {
    setError(null);
    try {
      await apiRequest(`/api/exams/${examId}/publish-results`, { method: 'POST' });
      setNotice('Results published! Candidates can now inspect their scores and download verified PDFs.');
      await loadBaseData();
      await loadGrading(examId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not publish results.');
    }
  };

  const handleDownloadExamPdf = async (examId: string, code: string) => {
    try {
      const vCode = await downloadProtectedPdf(
        `/api/reports/exam/${examId}/pdf`,
        `Nigran360-Summary-${code}.pdf`
      );
      setNotice(
        vCode
          ? `PDF Report downloaded with Verification Code ${vCode}.`
          : 'PDF Examination Summary Report downloaded.'
      );
      await loadAnalytics(examId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'PDF download failed.');
    }
  };

  const handleDownloadAttemptPdf = async (attemptId: string, label: string) => {
    try {
      const vCode = await downloadProtectedPdf(
        `/api/reports/attempt/${attemptId}/pdf`,
        `Nigran360-Candidate-${label}.pdf`
      );
      setNotice(
        vCode ? `Candidate PDF downloaded (Verification ID: ${vCode}).` : 'Candidate PDF downloaded.'
      );
      await loadAnalytics(selectedExamId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'PDF download failed.');
    }
  };

  const navItems: Array<{ id: ExaminerTab; label: string; icon: React.ReactNode }> = [
    { id: 'exams', label: 'Examinations', icon: <LayoutGrid className="w-4 h-4" /> },
    { id: 'questions', label: 'Question Bank', icon: <BookOpen className="w-4 h-4" /> },
    { id: 'import', label: 'Bulk Import', icon: <Upload className="w-4 h-4" /> },
    { id: 'monitoring', label: 'Live Monitoring', icon: <Radio className="w-4 h-4" /> },
    { id: 'grading', label: 'Grading & Results', icon: <CheckSquare className="w-4 h-4" /> },
    { id: 'analytics', label: 'Analytics & Reports', icon: <BarChart3 className="w-4 h-4" /> },
  ];

  const filteredQuestions =
    qFilterType === 'all' ? questions : questions.filter((q) => q.question_type === qFilterType);

  return (
    <div className="min-h-screen bg-[#F6F5F2] text-[#161B22] flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="lg:w-64 bg-white border-b lg:border-b-0 lg:border-r border-[#E2DFD8] flex flex-col shrink-0">
        <div className="px-6 py-5 border-b border-[#EAE7E0]">
          <BrandMark size="sm" />
        </div>
        <div className="px-5 py-4 border-b border-[#EAE7E0]">
          <p className="text-xs font-medium text-[#0D7377]">Examiner Workbench</p>
          <p className="text-sm font-semibold text-[#161B22] mt-0.5 truncate">{user.full_name}</p>
          <p className="text-xs text-[#646D78] truncate">{user.department || user.email}</p>
        </div>

        <nav aria-label="Examiner navigation" className="p-3 flex lg:flex-col gap-1 overflow-x-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === item.id
                  ? 'bg-[#E6F3F3] text-[#0A5B5E]'
                  : 'text-[#434B54] hover:bg-[#F6F5F2] hover:text-[#161B22]'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>

        <div className="mt-auto p-4 border-t border-[#EAE7E0] hidden lg:flex flex-col gap-2">
          <button
            type="button"
            onClick={() => onOpenVerify()}
            className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#434B54] hover:text-[#0D7377] cursor-pointer"
          >
            Verify Report Code
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 text-sm font-medium text-[#525B65] hover:text-[#B91C1C] rounded-lg hover:bg-[#FDF2F2] transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-[#E2DFD8] px-6 lg:px-10 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-sm">
            <span className="text-[#646D78]">Examiner</span>
            <span className="text-[#B5B1A8]">/</span>
            <span className="font-semibold text-[#161B22]">
              {navItems.find((n) => n.id === tab)?.label}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {['monitoring', 'grading', 'analytics'].includes(tab) && exams.length > 0 && (
              <select
                aria-label="Select examination context"
                value={selectedExamId}
                onChange={(e) => setSelectedExamId(e.target.value)}
                className="px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg max-w-[260px] truncate"
              >
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.code} — {ex.title}
                  </option>
                ))}
              </select>
            )}

            {tab === 'exams' && (
              <button
                type="button"
                onClick={() => setShowCreateExam(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                New Examination
              </button>
            )}
            {tab === 'questions' && (
              <button
                type="button"
                onClick={() => setShowCreateQuestion(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                New Question
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#434B54] border border-[#E2DFD8] rounded-lg"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </header>

        <main className="p-6 lg:p-10 max-w-6xl w-full mx-auto space-y-8">
          {error && (
            <div role="alert" className="p-4 rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] text-sm text-[#991B1B] flex items-center justify-between gap-4">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)} className="text-xs underline cursor-pointer">
                Dismiss
              </button>
            </div>
          )}
          {notice && (
            <div className="p-4 rounded-xl bg-[#EEF9F1] border border-[#BFE7CA] text-sm text-[#15803D] flex items-center justify-between gap-4">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="text-xs underline cursor-pointer">
                Dismiss
              </button>
            </div>
          )}

          {loading ? (
            <div className="space-y-4">
              <div className="h-32 bg-white border border-[#E2DFD8] rounded-xl animate-pulse" />
              <div className="h-64 bg-white border border-[#E2DFD8] rounded-xl animate-pulse" />
            </div>
          ) : (
            <>
              {/* 1. EXAMINATIONS TAB */}
              {tab === 'exams' && (
                <div className="space-y-8">
                  <div>
                    <h1 className="font-display text-3xl font-bold text-[#161B22]">Examinations Lifecycle</h1>
                    <p className="text-sm text-[#525B65] mt-1">
                      Author examinations, verify pre-publication readiness, enroll candidates, preview in isolated sandbox, and govern live sessions.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    {/* Exam List */}
                    <div className="lg:col-span-5 space-y-3">
                      {exams.map((ex) => {
                        const active = ex.id === selectedExamId;
                        return (
                          <button
                            key={ex.id}
                            type="button"
                            onClick={() => setSelectedExamId(ex.id)}
                            className={`w-full text-left p-5 rounded-xl border transition-colors cursor-pointer ${
                              active
                                ? 'bg-white border-[#0D7377] ring-1 ring-[#0D7377]/20'
                                : 'bg-white border-[#E2DFD8] hover:border-[#B9B4A8]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs text-[#646D78] mb-1.5">
                              <span className="font-mono-num font-semibold text-[#0D7377]">{ex.code}</span>
                              <span className="capitalize font-semibold text-[#161B22]">{ex.status}</span>
                            </div>
                            <h2 className="font-display text-base font-bold text-[#161B22]">{ex.title}</h2>
                            <p className="text-xs text-[#525B65] mt-2 font-mono-num">
                              {ex.duration_minutes} min · {ex.total_marks} marks · {ex.enrolled_count ?? 0} enrolled · {ex.submitted_count ?? 0} submitted
                            </p>
                          </button>
                        );
                      })}
                    </div>

                    {/* Selected Exam Configuration & Pre-Publication Review */}
                    <div className="lg:col-span-7">
                      {examDetail ? (
                        <div className="bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-6">
                          <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#EAE7E0]">
                            <div>
                              <p className="text-xs font-mono-num text-[#0D7377] font-semibold">
                                {examDetail.examination.code} · Status: {examDetail.examination.status.toUpperCase()}
                              </p>
                              <h2 className="font-display text-2xl font-bold text-[#161B22] mt-1">
                                {examDetail.examination.title}
                              </h2>
                              <p className="text-sm text-[#525B65] mt-1">{examDetail.examination.description}</p>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleLaunchSandbox(examDetail.examination.id)}
                              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-[#0D7377] bg-[#E6F3F3] hover:bg-[#D5ECEC] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <FlaskConical className="w-4 h-4" />
                              Preview in Sandbox
                            </button>
                          </div>

                          {/* Pre-Publication Readiness Review */}
                          <div>
                            <h3 className="font-display text-sm font-bold text-[#161B22] mb-3">
                              Pre-Publication Verification Checklist
                            </h3>
                            <div className="space-y-2">
                              {examDetail.pre_publication_review.checks.map((c: any) => (
                                <div
                                  key={c.key}
                                  className="flex items-start justify-between gap-3 py-2 border-b border-[#F1EFEA] last:border-b-0 text-sm"
                                >
                                  <div className="flex items-start gap-2.5">
                                    {c.passed ? (
                                      <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
                                    ) : (
                                      <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                                    )}
                                    <div>
                                      <div className="font-medium text-[#161B22]">{c.label}</div>
                                      <div className="text-xs text-[#646D78]">{c.detail}</div>
                                    </div>
                                  </div>
                                  <span className="text-xs font-medium text-[#646D78] capitalize shrink-0">
                                    {c.passed ? 'Verified' : c.severity}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>

                          {/* Lifecycle Controls */}
                          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[#EAE7E0]">
                            {examDetail.examination.status === 'draft' && (
                              <button
                                type="button"
                                onClick={() => handleTransitionExam(examDetail.examination.id, 'published')}
                                className="px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                              >
                                Publish Examination
                              </button>
                            )}
                            {examDetail.examination.status === 'published' && (
                              <button
                                type="button"
                                onClick={() => handleTransitionExam(examDetail.examination.id, 'ongoing')}
                                className="px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                              >
                                Open Live Session (Ongoing)
                              </button>
                            )}
                            {examDetail.examination.status === 'ongoing' && (
                              <button
                                type="button"
                                onClick={() => handleTransitionExam(examDetail.examination.id, 'completed')}
                                className="px-4 py-2 text-sm font-semibold text-white bg-[#161B22] hover:bg-[#2A3340] rounded-lg cursor-pointer"
                              >
                                Mark Completed
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleEnrollAllCandidates(examDetail.examination.id)}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-[#161B22] border border-[#D8D4CB] hover:border-[#0D7377] rounded-lg cursor-pointer"
                            >
                              <Users className="w-4 h-4 text-[#0D7377]" />
                              Enroll All Cohort Candidates ({allCandidates.length})
                            </button>
                          </div>

                          {/* Assigned Questions & Enrollments Summary */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4 border-t border-[#EAE7E0]">
                            <div>
                              <h4 className="text-xs font-semibold text-[#646D78] mb-2">
                                Assigned Questions ({examDetail.questions.length})
                              </h4>
                              <ul className="space-y-2 text-sm">
                                {examDetail.questions.map((q: any) => (
                                  <li key={q.id} className="text-[#434B54]">
                                    <span className="font-mono-num text-xs text-[#0D7377] mr-1.5">
                                      Q{q.display_order}
                                    </span>
                                    {q.prompt.slice(0, 68)}...{' '}
                                    <span className="font-mono-num text-xs text-[#646D78]">({q.marks}m)</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                            <div>
                              <h4 className="text-xs font-semibold text-[#646D78] mb-2">
                                Enrolled Candidates ({examDetail.enrollments.length})
                              </h4>
                              <ul className="space-y-2 text-sm">
                                {examDetail.enrollments.map((en: any) => (
                                  <li key={en.id} className="flex items-center justify-between gap-2 text-[#434B54]">
                                    <span className="truncate">{en.full_name}</span>
                                    <span className="font-mono-num text-xs text-[#646D78] shrink-0">
                                      {en.attempt_status || 'enrolled'}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="bg-white border border-[#E2DFD8] rounded-xl p-10 text-center text-[#525B65]">
                          Select an examination to inspect configuration and readiness.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* 2. QUESTION BANK TAB */}
              {tab === 'questions' && (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="font-display text-3xl font-bold text-[#161B22]">Reusable Question Bank</h1>
                      <p className="text-sm text-[#525B65] mt-1">
                        Single-answer MCQ, Multiple-Select (with partial credit), and Written-Response items. Active attempts lock immutable snapshots.
                      </p>
                    </div>
                    <div className="flex items-center gap-1 p-1 bg-[#EAE7E0] rounded-lg">
                      {[
                        { id: 'all', label: 'All Types' },
                        { id: 'single_mcq', label: 'Single MCQ' },
                        { id: 'multi_select', label: 'Multi-Select' },
                        { id: 'written', label: 'Written' },
                      ].map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setQFilterType(f.id)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                            qFilterType === f.id ? 'bg-white text-[#161B22]' : 'text-[#525B65]'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-4">
                    {filteredQuestions.map((q) => (
                      <article key={q.id} className="bg-white border border-[#E2DFD8] rounded-xl p-6">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#646D78] mb-2">
                          <span>
                            {q.category} · {q.topic} · <span className="capitalize">{q.difficulty}</span> ·{' '}
                            <span className="font-semibold text-[#0D7377]">{q.question_type.replace('_', ' ')}</span>
                          </span>
                          <span className="font-mono-num font-semibold text-[#161B22]">
                            {q.marks} marks
                            {q.negative_marks > 0 ? ` · -${q.negative_marks} penalty` : ''}
                            {q.partial_credit ? ' · Partial credit' : ''}
                          </span>
                        </div>
                        <p className="text-base font-medium text-[#161B22] leading-relaxed">{q.prompt}</p>
                        {q.options.length > 0 && (
                          <ul className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
                            {q.options.map((opt) => {
                              const isCorrect = q.correct_option_ids.includes(opt.id);
                              return (
                                <li
                                  key={opt.id}
                                  className={`px-3.5 py-2 rounded-lg border ${
                                    isCorrect
                                      ? 'bg-[#EEF9F1] border-[#BFE7CA] text-[#15803D] font-medium'
                                      : 'bg-[#FAF9F6] border-[#EAE7E0] text-[#434B54]'
                                  }`}
                                >
                                  {opt.label}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                        {q.question_type === 'written' && q.rubric && (
                          <p className="mt-3 text-xs text-[#525B65] bg-[#FAF9F6] border border-[#EAE7E0] rounded-lg p-3">
                            <span className="font-semibold text-[#161B22]">Grading Rubric:</span> {q.rubric}
                          </p>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              )}

              {/* 3. BULK DATA IMPORT TAB (Req 4.4) */}
              {tab === 'import' && (
                <div className="space-y-6">
                  <div>
                    <h1 className="font-display text-3xl font-bold text-[#161B22]">Bulk CSV &amp; JSON Import</h1>
                    <p className="text-sm text-[#525B65] mt-1">
                      Validate schemas, catch duplicate records, inspect row-level errors, and commit only verified rows safely.
                    </p>
                  </div>

                  <div className="bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-2">
                        <div className="flex items-center gap-1 p-1 bg-[#EAE7E0] rounded-lg">
                          <button
                            type="button"
                            onClick={() => {
                              setImportType('candidates');
                              setImportContent(SAMPLE_CANDIDATE_CSV);
                              setImportFormat('csv');
                              setImportPreview(null);
                            }}
                            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                              importType === 'candidates' ? 'bg-white text-[#161B22]' : 'text-[#525B65]'
                            }`}
                          >
                            Candidates
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setImportType('questions');
                              setImportContent(SAMPLE_QUESTION_CSV);
                              setImportFormat('csv');
                              setImportPreview(null);
                            }}
                            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                              importType === 'questions' ? 'bg-white text-[#161B22]' : 'text-[#525B65]'
                            }`}
                          >
                            Questions
                          </button>
                        </div>

                        <select
                          aria-label="Import format"
                          value={importFormat}
                          onChange={(e) => setImportFormat(e.target.value as 'csv' | 'json')}
                          className="px-3 py-1.5 text-xs font-medium bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                        >
                          <option value="csv">CSV Format</option>
                          <option value="json">JSON Array</option>
                        </select>
                      </div>

                      {importType === 'candidates' && (
                        <select
                          aria-label="Optional auto-enroll examination"
                          value={enrollImportedExamId}
                          onChange={(e) => setEnrollImportedExamId(e.target.value)}
                          className="px-3 py-1.5 text-xs bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                        >
                          <option value="">Do not auto-enroll in exam</option>
                          {exams.map((ex) => (
                            <option key={ex.id} value={ex.id}>
                              Auto-enroll into {ex.code}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div>
                      <label htmlFor="bulk-import-text" className="block text-xs font-semibold text-[#525B65] mb-2">
                        Paste {importFormat.toUpperCase()} data or upload a file
                      </label>
                      <input
                        type="file"
                        accept=".csv,.json,.txt"
                        aria-label="Upload CSV or JSON file"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const text = await file.text();
                          setImportContent(text);
                          setImportFormat(file.name.endsWith('.json') ? 'json' : 'csv');
                          setImportPreview(null);
                        }}
                        className="block text-xs text-[#525B65] mb-3"
                      />
                      <textarea
                        id="bulk-import-text"
                        rows={7}
                        value={importContent}
                        onChange={(e) => {
                          setImportContent(e.target.value);
                          setImportPreview(null);
                        }}
                        className="w-full p-4 text-xs font-mono-num bg-[#FAF9F6] border border-[#D8D4CB] rounded-lg"
                      />
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={handlePreviewImport}
                        className="px-5 py-2.5 text-sm font-semibold text-white bg-[#161B22] hover:bg-[#28313E] rounded-lg cursor-pointer"
                      >
                        Validate &amp; Preview Rows
                      </button>
                      {importPreview && importPreview.validCount > 0 && (
                        <button
                          type="button"
                          onClick={handleCommitImport}
                          className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                        >
                          Commit {importPreview.validCount} Valid Row(s)
                        </button>
                      )}
                    </div>

                    {importPreview && (
                      <div className="pt-4 border-t border-[#EAE7E0] space-y-4">
                        <div className="flex flex-wrap gap-6 text-sm font-mono-num">
                          <span>Total: <strong>{importPreview.totalRows}</strong></span>
                          <span className="text-[#15803D]">Valid: <strong>{importPreview.validCount}</strong></span>
                          <span className="text-[#B45309]">Duplicates Skipped: <strong>{importPreview.duplicateCount}</strong></span>
                          <span className="text-[#B91C1C]">Errors Blocked: <strong>{importPreview.errorCount}</strong></span>
                        </div>
                        <div className="overflow-x-auto border border-[#EAE7E0] rounded-lg">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead>
                              <tr className="bg-[#FAF9F6] border-b border-[#EAE7E0] text-[#646D78]">
                                <th className="py-2.5 px-3">Row</th>
                                <th className="py-2.5 px-3">Validation</th>
                                <th className="py-2.5 px-3">Summary</th>
                                <th className="py-2.5 px-3">Diagnostic Notes</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#EAE7E0]">
                              {importPreview.rows.map((r: any) => (
                                <tr key={r.rowNumber}>
                                  <td className="py-2.5 px-3 font-mono-num">#{r.rowNumber}</td>
                                  <td className="py-2.5 px-3 font-semibold capitalize">
                                    <span
                                      className={
                                        r.status === 'valid'
                                          ? 'text-[#15803D]'
                                          : r.status === 'duplicate'
                                            ? 'text-[#B45309]'
                                            : 'text-[#B91C1C]'
                                      }
                                    >
                                      {r.status}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3 text-[#161B22]">
                                    {importType === 'candidates'
                                      ? `${r.data.full_name || '—'} (${r.data.email || 'no email'})`
                                      : `${String(r.data.prompt || '').slice(0, 65)}...`}
                                  </td>
                                  <td className="py-2.5 px-3 text-[#525B65]">
                                    {r.errors.length > 0 ? r.errors.join(' ') : 'Ready for safe transactional import.'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>

                  {importJobs.length > 0 && (
                    <section className="bg-white border border-[#E2DFD8] rounded-xl p-6">
                      <h2 className="font-display text-lg font-bold text-[#161B22] mb-3">Import Job History</h2>
                      <div className="divide-y divide-[#EAE7E0] text-sm">
                        {importJobs.map((j) => (
                          <div key={j.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <span className="font-semibold capitalize">{j.import_type}</span> ({j.format.toUpperCase()})
                              <span className="text-[#646D78]"> · by {j.author_name}</span>
                            </div>
                            <div className="font-mono-num text-xs text-[#434B54]">
                              {j.imported_count} imported · {j.duplicate_count} duplicates · {j.error_count} errors ·{' '}
                              {new Date(j.created_at).toLocaleString()}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}

              {/* 4. LIVE MONITORING & ANNOUNCEMENTS TAB (Req 3.6) */}
              {tab === 'monitoring' && monitoring && (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="font-display text-3xl font-bold text-[#161B22]">Live Examination Monitoring</h1>
                      <p className="text-sm text-[#525B65] mt-1">
                        {monitoring.examination.title} ({monitoring.examination.code})
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => loadMonitoring(selectedExamId)}
                      className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-white border border-[#D8D4CB] rounded-lg hover:border-[#0D7377] cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" />
                      Refresh Telemetry
                    </button>
                  </div>

                  {/* Neutral Interpretation Policy Notice */}
                  <div className="bg-white border border-[#E2DFD8] rounded-xl p-4 flex items-start gap-3 text-sm text-[#434B54]">
                    <ShieldCheck className="w-5 h-5 text-[#0D7377] shrink-0 mt-0.5" />
                    <p>
                      <strong className="text-[#161B22]">Neutral Indicator Standard:</strong>{' '}
                      {monitoring.neutral_policy_notice}
                    </p>
                  </div>

                  {/* Active Attempts Table */}
                  <section className="bg-white border border-[#E2DFD8] rounded-xl overflow-x-auto">
                    <div className="px-6 py-4 border-b border-[#EAE7E0]">
                      <h2 className="font-display text-lg font-bold text-[#161B22]">
                        Candidate Session Progress ({monitoring.attempts.length})
                      </h2>
                    </div>
                    <table className="w-full text-left text-sm border-collapse">
                      <thead>
                        <tr className="bg-[#FAF9F6] border-b border-[#EAE7E0] text-xs text-[#646D78]">
                          <th className="py-3 px-5">Candidate</th>
                          <th className="py-3 px-4">Session State</th>
                          <th className="py-3 px-4">Progress</th>
                          <th className="py-3 px-4">Server Remaining</th>
                          <th className="py-3 px-4">Network Interruptions</th>
                          <th className="py-3 px-5 text-right">Unreviewed Signals</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE7E0]">
                        {monitoring.attempts.map((a: any) => (
                          <tr key={a.id}>
                            <td className="py-3.5 px-5">
                              <div className="font-semibold text-[#161B22]">{a.full_name}</div>
                              <div className="text-xs font-mono-num text-[#646D78]">{a.roll_number || a.email}</div>
                            </td>
                            <td className="py-3.5 px-4 capitalize text-xs font-semibold text-[#0D7377]">
                              {a.status.replace('_', ' ')} · {a.connection_health}
                            </td>
                            <td className="py-3.5 px-4 font-mono-num">
                              {a.answered_count} / {a.total_questions}
                            </td>
                            <td className="py-3.5 px-4 font-mono-num">
                              {a.status === 'in_progress'
                                ? `${Math.floor(a.remaining_seconds / 60)}m ${a.remaining_seconds % 60}s`
                                : 'Finalized'}
                            </td>
                            <td className="py-3.5 px-4 font-mono-num">{a.network_interruptions}</td>
                            <td className="py-3.5 px-5 text-right font-mono-num">{a.unreviewed_events}</td>
                          </tr>
                        ))}
                        {monitoring.attempts.length === 0 && (
                          <tr>
                            <td colSpan={6} className="py-8 text-center text-[#646D78]">
                              No candidates have entered this examination yet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </section>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    {/* Broadcast Announcement */}
                    <section className="lg:col-span-5 bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-4">
                      <h2 className="font-display text-lg font-bold text-[#161B22]">Broadcast Announcement</h2>
                      <form onSubmit={handlePostAnnouncement} className="space-y-3">
                        <input
                          required
                          value={annTitle}
                          onChange={(e) => setAnnTitle(e.target.value)}
                          placeholder="Announcement heading"
                          aria-label="Announcement heading"
                          className="w-full px-3.5 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                        />
                        <textarea
                          required
                          rows={3}
                          value={annMessage}
                          onChange={(e) => setAnnMessage(e.target.value)}
                          placeholder="Clarification or timing update visible live to all active candidates..."
                          aria-label="Announcement message"
                          className="w-full px-3.5 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                        />
                        <div className="flex items-center justify-between gap-3">
                          <select
                            aria-label="Announcement priority"
                            value={annPriority}
                            onChange={(e) => setAnnPriority(e.target.value as 'normal' | 'important')}
                            className="px-3 py-2 text-xs bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                          >
                            <option value="normal">Standard Notice</option>
                            <option value="important">Important Clarification</option>
                          </select>
                          <button
                            type="submit"
                            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                          >
                            <Send className="w-4 h-4" />
                            Broadcast
                          </button>
                        </div>
                      </form>

                      <div className="pt-4 border-t border-[#EAE7E0] space-y-3">
                        <h3 className="text-xs font-semibold text-[#646D78]">Sent Announcements</h3>
                        {(monitoring.announcements ?? []).map((an: any) => (
                          <div key={an.id} className="text-sm pb-3 border-b border-[#F1EFEA] last:border-b-0">
                            <div className="font-semibold text-[#161B22]">{an.title}</div>
                            <p className="text-xs text-[#525B65] mt-0.5">{an.message}</p>
                          </div>
                        ))}
                      </div>
                    </section>

                    {/* Incident / Signal Review Queue */}
                    <section className="lg:col-span-7 bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-4">
                      <h2 className="font-display text-lg font-bold text-[#161B22]">Neutral Event &amp; Incident Review</h2>
                      <div className="divide-y divide-[#EAE7E0]">
                        {(monitoring.events ?? []).map((ev: any) => (
                          <div key={ev.id} className="py-4 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-[#161B22]">
                                {ev.candidate_name} · {ev.event_type.replace(/_/g, ' ')}
                              </span>
                              <span className="font-mono-num text-[#646D78]">
                                {new Date(ev.created_at).toLocaleTimeString()} · {ev.review_status}
                              </span>
                            </div>
                            <p className="text-sm text-[#434B54]">{ev.summary}</p>
                            {ev.review_status === 'unreviewed' ? (
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <input
                                  type="text"
                                  placeholder="Optional neutral context note..."
                                  value={reviewNotes[ev.id] ?? ''}
                                  onChange={(e) => setReviewNotes({ ...reviewNotes, [ev.id]: e.target.value })}
                                  className="flex-1 min-w-[180px] px-3 py-1.5 text-xs bg-[#F6F5F2] border border-[#D8D4CB] rounded-md"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleReviewIncident(ev.id, 'acknowledged')}
                                  className="px-3 py-1.5 text-xs font-semibold text-[#0D7377] bg-[#E6F3F3] rounded-md cursor-pointer"
                                >
                                  Acknowledge
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleReviewIncident(ev.id, 'noted')}
                                  className="px-3 py-1.5 text-xs font-semibold text-[#161B22] border border-[#D8D4CB] rounded-md cursor-pointer"
                                >
                                  Log Note
                                </button>
                              </div>
                            ) : ev.reviewer_note ? (
                              <p className="text-xs text-[#646D78]">Reviewer note: {ev.reviewer_note}</p>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </section>
                  </div>
                </div>
              )}

              {/* 5. EVALUATION, WRITTEN GRADING & PUBLICATION (Req 3.7 & 3.8) */}
              {tab === 'grading' && gradingData && (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="font-display text-3xl font-bold text-[#161B22]">Evaluation &amp; Result Publication</h1>
                      <p className="text-sm text-[#525B65] mt-1">
                        {gradingData.examination.title} · Objective items auto-graded; review written responses before publishing results.
                      </p>
                    </div>
                    {gradingData.examination.results_published ? (
                      <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#15803D]">
                        <CheckCircle2 className="w-5 h-5" />
                        Results Published
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handlePublishResults(gradingData.examination.id)}
                        className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                      >
                        <FileCheck2 className="w-4 h-4" />
                        Publish Results to Candidates
                      </button>
                    )}
                  </div>

                  {gradingData.attempts.length === 0 ? (
                    <div className="bg-white border border-[#E2DFD8] rounded-xl p-10 text-center text-[#525B65]">
                      No submitted attempts to evaluate for this examination yet.
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {gradingData.attempts.map((att: any) => (
                        <section key={att.id} className="bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-5">
                          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#EAE7E0]">
                            <div>
                              <h2 className="font-display text-xl font-bold text-[#161B22]">{att.full_name}</h2>
                              <p className="text-xs font-mono-num text-[#646D78]">
                                {att.roll_number || att.email} · Status: {att.grading_status.replace('_', ' ')} · Receipt: {att.receipt_hash}
                              </p>
                            </div>
                            <div className="text-right font-mono-num">
                              <div className="text-2xl font-bold text-[#0D7377]">
                                {att.total_score} / {att.max_possible_score}
                              </div>
                              <div className="text-xs text-[#646D78]">
                                Objective {att.objective_score} · Written {att.written_score}
                              </div>
                            </div>
                          </div>

                          <div className="space-y-4">
                            {att.answers.map((ans: any) => (
                              <div key={ans.snapshot_id} className="p-4 rounded-xl bg-[#FAF9F6] border border-[#EAE7E0] space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <span className="font-semibold text-[#161B22]">
                                    Q{ans.display_order} · {ans.question_type.replace('_', ' ')}
                                  </span>
                                  <span className="font-mono-num font-semibold text-[#0D7377]">
                                    {ans.awarded_marks !== null && ans.awarded_marks !== undefined
                                      ? `${ans.awarded_marks} / ${ans.marks}`
                                      : `Pending Manual / ${ans.marks}`}
                                  </span>
                                </div>
                                <p className="text-sm font-medium text-[#161B22]">{ans.prompt}</p>

                                {ans.question_type === 'written' ? (
                                  <div className="space-y-3 pt-1">
                                    <div className="p-3.5 rounded-lg bg-white border border-[#E2DFD8] text-sm text-[#161B22] whitespace-pre-wrap">
                                      {ans.written_text || '(No written response submitted)'}
                                    </div>
                                    {ans.rubric && (
                                      <p className="text-xs text-[#525B65]">
                                        <strong>Rubric:</strong> {ans.rubric}
                                      </p>
                                    )}
                                    {ans.answer_id && (
                                      <div className="flex flex-wrap items-center gap-3 pt-1">
                                        <input
                                          type="number"
                                          step="0.5"
                                          min="0"
                                          max={ans.marks}
                                          aria-label={`Awarded marks for ${att.full_name} Q${ans.display_order}`}
                                          placeholder={`0 – ${ans.marks}`}
                                          value={gradeInputs[ans.answer_id]?.marks ?? ''}
                                          onChange={(e) =>
                                            setGradeInputs({
                                              ...gradeInputs,
                                              [ans.answer_id]: {
                                                marks: e.target.value,
                                                feedback: gradeInputs[ans.answer_id]?.feedback ?? '',
                                              },
                                            })
                                          }
                                          className="w-28 px-3 py-2 text-sm font-mono-num bg-white border border-[#D8D4CB] rounded-lg"
                                        />
                                        <input
                                          type="text"
                                          placeholder="Examiner feedback..."
                                          value={gradeInputs[ans.answer_id]?.feedback ?? ''}
                                          onChange={(e) =>
                                            setGradeInputs({
                                              ...gradeInputs,
                                              [ans.answer_id]: {
                                                marks: gradeInputs[ans.answer_id]?.marks ?? '',
                                                feedback: e.target.value,
                                              },
                                            })
                                          }
                                          className="flex-1 min-w-[200px] px-3 py-2 text-sm bg-white border border-[#D8D4CB] rounded-lg"
                                        />
                                        <button
                                          type="button"
                                          onClick={() => handleSaveWrittenGrade(ans.answer_id)}
                                          className="px-4 py-2 text-sm font-semibold text-white bg-[#161B22] hover:bg-[#2A3340] rounded-lg cursor-pointer"
                                        >
                                          Save Mark
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <p className="text-xs text-[#525B65]">
                                    Auto-graded: {ans.grader_feedback || 'Evaluated'}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        </section>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 6. ANALYTICS & VERIFIABLE REPORTS (Req 3.8, 4.2, 4.5, 4.6) */}
              {tab === 'analytics' && analyticsData && (
                <div className="space-y-8">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="font-display text-3xl font-bold text-[#161B22]">Analytics &amp; Verifiable Reports</h1>
                      <p className="text-sm text-[#525B65] mt-1">
                        Submission-grounded cohort statistics, question difficulty analytics, and QR-verifiable PDF reports.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleDownloadExamPdf(analyticsData.examination.id, analyticsData.examination.code)
                      }
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                      Download Exam Summary PDF
                    </button>
                  </div>

                  {/* Summary KPIs */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
                    {[
                      { label: 'Submitted Attempts', value: analyticsData.summary.submitted_count },
                      { label: 'Mean Score', value: `${analyticsData.summary.mean_score} / ${analyticsData.examination.total_marks}` },
                      { label: 'Median Score', value: `${analyticsData.summary.median_score}` },
                      { label: 'Pass Rate', value: `${analyticsData.summary.pass_rate}%` },
                    ].map((s) => (
                      <div key={s.label} className="bg-white border border-[#E2DFD8] rounded-xl p-5">
                        <p className="text-xs font-medium text-[#646D78]">{s.label}</p>
                        <p className="font-mono-num text-2xl font-bold text-[#161B22] mt-2">{s.value}</p>
                      </div>
                    ))}
                  </div>

                  {/* Score Distribution Chart */}
                  <section className="bg-white border border-[#E2DFD8] rounded-xl p-6">
                    <h2 className="font-display text-lg font-bold text-[#161B22] mb-4">
                      Score Distribution (Real Submitted Attempts)
                    </h2>
                    <div className="h-64 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={analyticsData.distribution}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#EAE7E0" />
                          <XAxis dataKey="range" tick={{ fill: '#525B65', fontSize: 12 }} />
                          <YAxis allowDecimals={false} tick={{ fill: '#525B65', fontSize: 12 }} />
                          <Tooltip />
                          <Bar dataKey="candidates" fill="#0D7377" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </section>

                  {/* Question Analytics (Req 4.5) */}
                  <section className="bg-white border border-[#E2DFD8] rounded-xl overflow-x-auto">
                    <div className="px-6 py-4 border-b border-[#EAE7E0]">
                      <h2 className="font-display text-lg font-bold text-[#161B22]">
                        Question Performance &amp; Observed Difficulty Analytics
                      </h2>
                    </div>
                    <table className="w-full text-left text-sm border-collapse">
                      <thead>
                        <tr className="bg-[#FAF9F6] border-b border-[#EAE7E0] text-xs text-[#646D78]">
                          <th className="py-3 px-5">Question</th>
                          <th className="py-3 px-4">Intended vs Observed</th>
                          <th className="py-3 px-4 text-right">Skip Rate</th>
                          <th className="py-3 px-4 text-right">Incorrect Rate</th>
                          <th className="py-3 px-5 text-right">Avg Marks</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE7E0]">
                        {analyticsData.question_analytics.map((qa: any) => (
                          <tr key={qa.question_id}>
                            <td className="py-3.5 px-5 max-w-md">
                              <div className="font-medium text-[#161B22] line-clamp-2">{qa.prompt}</div>
                              <div className="text-xs text-[#646D78] mt-0.5">
                                {qa.category} · {qa.question_type.replace('_', ' ')}
                              </div>
                            </td>
                            <td className="py-3.5 px-4 text-xs">
                              <span className="capitalize text-[#646D78]">{qa.intended_difficulty}</span>
                              {' → '}
                              <span className="font-semibold text-[#0D7377]">
                                {qa.observed_difficulty_label} (p={qa.observed_difficulty_index})
                              </span>
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono-num">{qa.skip_rate}%</td>
                            <td className="py-3.5 px-4 text-right font-mono-num text-[#B91C1C]">
                              {qa.incorrect_rate}%
                            </td>
                            <td className="py-3.5 px-5 text-right font-mono-num font-semibold">
                              {qa.average_marks} / {qa.max_marks}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </section>

                  {/* Candidate Score Ledger + Individual PDF Reports */}
                  <section className="bg-white border border-[#E2DFD8] rounded-xl overflow-x-auto">
                    <div className="px-6 py-4 border-b border-[#EAE7E0]">
                      <h2 className="font-display text-lg font-bold text-[#161B22]">Candidate Scores &amp; Certificates</h2>
                    </div>
                    <table className="w-full text-left text-sm border-collapse">
                      <thead>
                        <tr className="bg-[#FAF9F6] border-b border-[#EAE7E0] text-xs text-[#646D78]">
                          <th className="py-3 px-5">Candidate</th>
                          <th className="py-3 px-4 text-right">Objective</th>
                          <th className="py-3 px-4 text-right">Written</th>
                          <th className="py-3 px-4 text-right">Total</th>
                          <th className="py-3 px-4">Outcome</th>
                          <th className="py-3 px-5 text-right">PDF Report</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE7E0]">
                        {analyticsData.candidate_scores.map((cs: any) => (
                          <tr key={cs.attempt_id}>
                            <td className="py-3.5 px-5">
                              <div className="font-semibold text-[#161B22]">{cs.full_name}</div>
                              <div className="text-xs font-mono-num text-[#646D78]">{cs.roll_number}</div>
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono-num">{cs.objective_score}</td>
                            <td className="py-3.5 px-4 text-right font-mono-num">{cs.written_score}</td>
                            <td className="py-3.5 px-4 text-right font-mono-num font-semibold">
                              {cs.total_score} / {cs.max_possible_score}
                            </td>
                            <td className="py-3.5 px-4 text-xs font-semibold">
                              <span className={cs.passed ? 'text-[#15803D]' : 'text-[#B91C1C]'}>
                                {cs.passed ? 'Passed' : 'Below Pass'}
                              </span>
                            </td>
                            <td className="py-3.5 px-5 text-right">
                              <button
                                type="button"
                                onClick={() => handleDownloadAttemptPdf(cs.attempt_id, cs.roll_number || cs.attempt_id)}
                                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0D7377] hover:underline cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                Download PDF
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </section>

                  {/* Verification Codes Registry */}
                  {verifications.length > 0 && (
                    <section className="bg-white border border-[#E2DFD8] rounded-xl p-6">
                      <h2 className="font-display text-lg font-bold text-[#161B22] mb-3">
                        Issued Report Verification Identifiers
                      </h2>
                      <div className="divide-y divide-[#EAE7E0] text-sm">
                        {verifications.slice(0, 8).map((v) => (
                          <div key={v.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <span className="font-mono-num font-semibold text-[#0D7377]">{v.verification_code}</span>
                              <span className="text-[#434B54]"> · {v.masked_subject} · {v.exam_code}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => onOpenVerify(v.verification_code)}
                              className="text-xs font-semibold text-[#161B22] hover:text-[#0D7377] underline cursor-pointer"
                            >
                              Open Public Verification
                            </button>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Create Examination Modal */}
      {showCreateExam && (
        <div role="dialog" aria-modal="true" aria-label="Create New Examination" className="fixed inset-0 z-50 bg-[#161B22]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2DFD8] rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-7">
            <h2 className="font-display text-xl font-bold text-[#161B22] mb-4">Create New Examination</h2>
            <form onSubmit={handleCreateExam} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="ex-code" className="block text-xs font-semibold mb-1">Exam Code</label>
                  <input
                    id="ex-code"
                    required
                    placeholder="CS-410-SPRING26"
                    value={exCode}
                    onChange={(e) => setExCode(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="ex-title" className="block text-xs font-semibold mb-1">Title</label>
                  <input
                    id="ex-title"
                    required
                    placeholder="Operating Systems & Concurrency"
                    value={exTitle}
                    onChange={(e) => setExTitle(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="ex-desc" className="block text-xs font-semibold mb-1">Summary Description</label>
                <input
                  id="ex-desc"
                  value={exDesc}
                  onChange={(e) => setExDesc(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="ex-instr" className="block text-xs font-semibold mb-1">Candidate Instructions</label>
                <textarea
                  id="ex-instr"
                  required
                  rows={3}
                  value={exInstr}
                  onChange={(e) => setExInstr(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="ex-dur" className="block text-xs font-semibold mb-1">Duration (minutes)</label>
                  <input
                    id="ex-dur"
                    type="number"
                    min={5}
                    required
                    value={exDuration}
                    onChange={(e) => setExDuration(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="ex-pass" className="block text-xs font-semibold mb-1">Passing Marks</label>
                  <input
                    id="ex-pass"
                    type="number"
                    min={0}
                    required
                    value={exPassing}
                    onChange={(e) => setExPassing(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                  />
                </div>
              </div>

              <div>
                <p className="text-xs font-semibold text-[#161B22] mb-2">
                  Assign Questions from Bank ({exSelectedQIds.length} selected)
                </p>
                <div className="max-h-44 overflow-y-auto border border-[#E2DFD8] rounded-lg divide-y divide-[#EAE7E0]">
                  {questions.map((q) => {
                    const checked = exSelectedQIds.includes(q.id);
                    return (
                      <label key={q.id} className="flex items-start gap-2.5 p-2.5 text-xs cursor-pointer hover:bg-[#FAF9F6]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setExSelectedQIds(
                              checked ? exSelectedQIds.filter((id) => id !== q.id) : [...exSelectedQIds, q.id]
                            )
                          }
                          className="mt-0.5 accent-[#0D7377]"
                        />
                        <span>
                          <strong className="text-[#0D7377]">{q.marks}m</strong> · {q.question_type.replace('_', ' ')} · {q.prompt.slice(0, 85)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={() => setShowCreateExam(false)} className="px-4 py-2 text-sm text-[#525B65] cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-5 py-2 text-sm font-semibold text-white bg-[#0D7377] rounded-lg cursor-pointer">
                  Create Draft Examination
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Question Modal */}
      {showCreateQuestion && (
        <div role="dialog" aria-modal="true" aria-label="Create Bank Question" className="fixed inset-0 z-50 bg-[#161B22]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2DFD8] rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-7">
            <h2 className="font-display text-xl font-bold text-[#161B22] mb-4">Author Question Bank Item</h2>
            <form onSubmit={handleCreateQuestion} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="q-cat" className="block text-xs font-semibold mb-1">Category</label>
                  <input id="q-cat" required value={qCategory} onChange={(e) => setQCategory(e.target.value)} className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg" />
                </div>
                <div>
                  <label htmlFor="q-topic" className="block text-xs font-semibold mb-1">Topic</label>
                  <input id="q-topic" required value={qTopic} onChange={(e) => setQTopic(e.target.value)} className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg" />
                </div>
                <div>
                  <label htmlFor="q-diff" className="block text-xs font-semibold mb-1">Difficulty</label>
                  <select id="q-diff" value={qDifficulty} onChange={(e) => setQDifficulty(e.target.value as DifficultyLevel)} className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg">
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="q-type" className="block text-xs font-semibold mb-1">Question Type</label>
                  <select id="q-type" value={qType} onChange={(e) => setQType(e.target.value as QuestionType)} className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg">
                    <option value="single_mcq">Single-Answer MCQ</option>
                    <option value="multi_select">Multiple-Select MCQ</option>
                    <option value="written">Written Response</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="q-marks" className="block text-xs font-semibold mb-1">Marks</label>
                  <input id="q-marks" type="number" step="0.5" min={0.5} required value={qMarks} onChange={(e) => setQMarks(e.target.value)} className="w-full px-3 py-2 text-sm font-mono-num bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg" />
                </div>
                <div>
                  <label htmlFor="q-neg" className="block text-xs font-semibold mb-1">Negative Penalty</label>
                  <input id="q-neg" type="number" step="0.25" min={0} value={qNegMarks} onChange={(e) => setQNegMarks(e.target.value)} className="w-full px-3 py-2 text-sm font-mono-num bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg" />
                </div>
              </div>

              <div>
                <label htmlFor="q-prompt" className="block text-xs font-semibold mb-1">Question Prompt</label>
                <textarea id="q-prompt" required minLength={8} rows={3} value={qPrompt} onChange={(e) => setQPrompt(e.target.value)} className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg" />
              </div>

              {qType === 'written' ? (
                <div>
                  <label htmlFor="q-rubric" className="block text-xs font-semibold mb-1">Examiner Grading Rubric</label>
                  <textarea id="q-rubric" rows={3} value={qRubric} onChange={(e) => setQRubric(e.target.value)} className="w-full px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg" />
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Answer Options (check correct answer{qType === 'multi_select' ? 's' : ''})</span>
                    {qType === 'multi_select' && (
                      <label className="inline-flex items-center gap-1.5 text-xs text-[#434B54]">
                        <input type="checkbox" checked={qPartial} onChange={(e) => setQPartial(e.target.checked)} className="accent-[#0D7377]" />
                        Enable partial credit
                      </label>
                    )}
                  </div>
                  {qOptions.map((opt, idx) => {
                    const isCorr = qCorrectIds.includes(opt.id);
                    return (
                      <div key={opt.id} className="flex items-center gap-2.5">
                        <input
                          type={qType === 'single_mcq' ? 'radio' : 'checkbox'}
                          name="correct-opt"
                          checked={isCorr}
                          onChange={() => {
                            if (qType === 'single_mcq') setQCorrectIds([opt.id]);
                            else
                              setQCorrectIds(
                                isCorr ? qCorrectIds.filter((i) => i !== opt.id) : [...qCorrectIds, opt.id]
                              );
                          }}
                          className="accent-[#0D7377]"
                        />
                        <input
                          type="text"
                          placeholder={`Option ${idx + 1}`}
                          value={opt.label}
                          onChange={(e) => {
                            const next = [...qOptions];
                            next[idx] = { ...opt, label: e.target.value };
                            setQOptions(next);
                          }}
                          className="flex-1 px-3 py-2 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={() => setShowCreateQuestion(false)} className="px-4 py-2 text-sm text-[#525B65] cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-5 py-2 text-sm font-semibold text-white bg-[#0D7377] rounded-lg cursor-pointer">
                  Save to Question Bank
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Isolated Sandbox Modal */}
      {sandboxData && <SandboxModal sandboxData={sandboxData} onClose={() => setSandboxData(null)} />}
    </div>
  );
};
