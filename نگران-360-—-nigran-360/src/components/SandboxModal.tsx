import React, { useState } from 'react';
import { FlaskConical, X, CheckCircle2, ArrowRight, ArrowLeft } from 'lucide-react';
import { apiRequest, ApiError } from '../utils/api';

interface SandboxModalProps {
  sandboxData: {
    sandbox_session_id: string;
    examination: {
      id: string;
      code: string;
      title: string;
      instructions: string;
      duration_minutes: number;
      total_marks: number;
    };
    questions: Array<{
      id: string;
      display_order: number;
      category: string;
      topic: string;
      difficulty: string;
      question_type: 'single_mcq' | 'multi_select' | 'written';
      prompt: string;
      options: Array<{ id: string; label: string }>;
      marks: number;
      partial_credit: boolean;
    }>;
  };
  onClose: () => void;
}

export const SandboxModal: React.FC<SandboxModalProps> = ({ sandboxData, onClose }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<
    Record<string, { selected_option_ids: string[]; written_text: string }>
  >({});
  const [evaluating, setEvaluating] = useState(false);
  const [evaluation, setEvaluation] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const currentQ = sandboxData.questions[currentIndex];
  const currentAns = currentQ
    ? answers[currentQ.id] ?? { selected_option_ids: [], written_text: '' }
    : { selected_option_ids: [], written_text: '' };

  const toggleOption = (optId: string) => {
    if (!currentQ) return;
    const prev = answers[currentQ.id] ?? { selected_option_ids: [], written_text: '' };
    const nextIds =
      currentQ.question_type === 'single_mcq'
        ? [optId]
        : prev.selected_option_ids.includes(optId)
          ? prev.selected_option_ids.filter((id) => id !== optId)
          : [...prev.selected_option_ids, optId];
    setAnswers({ ...answers, [currentQ.id]: { ...prev, selected_option_ids: nextIds } });
  };

  const handleEvaluate = async () => {
    setEvaluating(true);
    setError(null);
    try {
      const res = await apiRequest(`/api/sandbox/${sandboxData.sandbox_session_id}/evaluate`, {
        method: 'POST',
        body: { answers },
      });
      setEvaluation(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sandbox evaluation failed.');
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Isolated Examination Sandbox Preview"
      className="fixed inset-0 z-50 bg-[#161B22]/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="bg-[#F6F5F2] border border-[#E2DFD8] rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        {/* Sandbox Isolation Banner */}
        <div className="bg-[#161B22] text-white px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <FlaskConical className="w-5 h-5 text-[#6AD1D4] shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#6AD1D4]">
                Isolated Examination Sandbox · Zero Impact on Real Attempts or Analytics
              </p>
              <h2 className="font-display text-base font-bold truncate">
                {sandboxData.examination.title} ({sandboxData.examination.code})
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Exit sandbox preview"
            className="p-2 text-[#CBD5E1] hover:text-white rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div className="p-4 rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] text-sm text-[#991B1B]">
              {error}
            </div>
          )}

          {evaluation ? (
            <div className="bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-5">
              <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#EAE7E0]">
                <div>
                  <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#0D7377] mb-1">
                    <CheckCircle2 className="w-4 h-4" />
                    Sandbox Evaluation Summary
                  </div>
                  <p className="text-sm text-[#525B65]">{evaluation.note}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-[#646D78]">Objective Preview Score</p>
                  <p className="font-mono-num text-2xl font-bold text-[#161B22]">
                    {evaluation.objective_earned} / {evaluation.max_objective_marks}
                  </p>
                </div>
              </div>

              <div className="divide-y divide-[#EAE7E0]">
                {evaluation.details.map((d: any) => (
                  <div key={d.question_id} className="py-3 flex items-center justify-between gap-4 text-sm">
                    <div>
                      <span className="font-semibold text-[#161B22]">Question {d.display_order}</span>
                      <span className="text-[#646D78]"> · {d.question_type.replace('_', ' ')} · {d.feedback}</span>
                    </div>
                    <span className="font-mono-num font-semibold text-[#161B22] shrink-0">
                      {d.awarded_marks === null ? 'Manual Rubric' : `${d.awarded_marks} / ${d.marks}`}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setEvaluation(null)}
                  className="px-4 py-2 text-sm font-medium text-[#434B54] border border-[#D8D4CB] rounded-lg cursor-pointer"
                >
                  Continue Previewing
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2 text-sm font-semibold text-white bg-[#161B22] rounded-lg cursor-pointer"
                >
                  Close Sandbox
                </button>
              </div>
            </div>
          ) : !currentQ ? (
            <div className="bg-white border border-[#E2DFD8] rounded-xl p-8 text-center text-[#525B65]">
              Assign at least one question to preview this examination in the sandbox.
            </div>
          ) : (
            <div className="bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-5">
              <div className="flex items-center justify-between text-xs text-[#646D78] border-b border-[#EAE7E0] pb-3">
                <span>
                  Question {currentIndex + 1} of {sandboxData.questions.length} · {currentQ.category} · {currentQ.difficulty}
                </span>
                <span className="font-mono-num font-semibold text-[#161B22]">
                  {currentQ.marks} marks
                </span>
              </div>

              <p className="text-lg font-medium text-[#161B22] leading-relaxed">{currentQ.prompt}</p>

              {currentQ.question_type === 'written' ? (
                <textarea
                  rows={5}
                  value={currentAns.written_text}
                  onChange={(e) =>
                    setAnswers({
                      ...answers,
                      [currentQ.id]: { ...currentAns, written_text: e.target.value },
                    })
                  }
                  placeholder="Test candidate written-response input..."
                  className="w-full p-4 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                />
              ) : (
                <div className="space-y-2.5">
                  {currentQ.options.map((opt) => {
                    const checked = currentAns.selected_option_ids.includes(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className={`flex items-start gap-3 p-4 rounded-xl border cursor-pointer transition-colors ${
                          checked
                            ? 'bg-[#E6F3F3] border-[#0D7377]'
                            : 'bg-[#FAF9F6] border-[#E2DFD8] hover:border-[#B9B4A8]'
                        }`}
                      >
                        <input
                          type={currentQ.question_type === 'single_mcq' ? 'radio' : 'checkbox'}
                          checked={checked}
                          onChange={() => toggleOption(opt.id)}
                          className="mt-1 accent-[#0D7377]"
                        />
                        <span className="text-sm text-[#161B22]">{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between pt-4 border-t border-[#EAE7E0]">
                <button
                  type="button"
                  disabled={currentIndex === 0}
                  onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-[#434B54] border border-[#D8D4CB] rounded-lg disabled:opacity-40 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Previous
                </button>
                <div className="flex items-center gap-3">
                  {currentIndex < sandboxData.questions.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => setCurrentIndex((i) => i + 1)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-[#161B22] rounded-lg cursor-pointer"
                    >
                      Next
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={evaluating}
                      onClick={handleEvaluate}
                      className="px-5 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                    >
                      {evaluating ? 'Scoring Sandbox...' : 'Test Auto-Grading (Isolated)'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
