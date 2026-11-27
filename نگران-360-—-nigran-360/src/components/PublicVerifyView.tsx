import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ShieldCheck, Search, ArrowLeft, AlertCircle, Lock } from 'lucide-react';
import { apiRequest, ApiError } from '../utils/api';
import { BrandMark } from './BrandMark';
import type { VerificationInfo } from '../types';

interface PublicVerifyViewProps {
  initialCode?: string;
  onBack: () => void;
}

export const PublicVerifyView: React.FC<PublicVerifyViewProps> = ({ initialCode = '', onBack }) => {
  const [code, setCode] = useState(initialCode || 'NGR-2026-A7F3-9C12');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VerificationInfo | null>(null);

  const runVerification = async (targetCode: string) => {
    const trimmed = targetCode.trim().toUpperCase();
    if (!trimmed) {
      setError('Enter a verification identifier (for example, NGR-2026-A7F3-9C12).');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<VerificationInfo>(`/api/verify/${encodeURIComponent(trimmed)}`);
      setResult(data);
    } catch (err) {
      setResult(null);
      setError(err instanceof ApiError ? err.message : 'Unable to verify code at this time.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialCode) {
      runVerification(initialCode);
    }
  }, [initialCode]);

  return (
    <div className="min-h-screen bg-[#F6F5F2] text-[#161B22]">
      <header className="border-b border-[#E2DFD8] bg-[#FFFFFF]">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <BrandMark size="md" />
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 text-sm font-medium text-[#434B54] hover:text-[#161B22] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Return to Portal
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-14">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        >
          <p className="text-sm font-medium text-[#0D7377] mb-2">Public Authenticity Registry</p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#161B22] text-balance mb-3">
            Verify an Official Report
          </h1>
          <p className="text-base text-[#525B65] leading-relaxed mb-8 max-w-2xl">
            Confirm the authenticity of any PDF examination certificate or cohort summary issued by نگران 360.
            To protect candidate privacy, only masked identifiers and outcome summaries are displayed.
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              runVerification(code);
            }}
            className="bg-white border border-[#E2DFD8] rounded-xl p-6 mb-8"
          >
            <label htmlFor="verify-code-input" className="block text-sm font-medium text-[#161B22] mb-2">
              Report Verification Identifier
            </label>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                id="verify-code-input"
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="NGR-XXXX-XXXX-XXXX"
                className="flex-1 px-4 py-3 text-base font-mono-num uppercase bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg text-[#161B22] focus:border-[#0D7377] focus:bg-white transition-colors"
              />
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Search className="w-4 h-4" />
                {loading ? 'Verifying...' : 'Verify Report'}
              </button>
            </div>
            <p className="mt-3 text-xs text-[#646D78]">
              Sample seeded verification code:{' '}
              <button
                type="button"
                onClick={() => {
                  setCode('NGR-2026-A7F3-9C12');
                  runVerification('NGR-2026-A7F3-9C12');
                }}
                className="font-mono-num text-[#0D7377] underline underline-offset-2 cursor-pointer"
              >
                NGR-2026-A7F3-9C12
              </button>
            </p>
          </form>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-3 bg-white border border-[#F0C9C9] rounded-xl p-5 text-[#991B1B] mb-6"
            >
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-sm">Verification Failed</p>
                <p className="text-sm mt-0.5">{error}</p>
              </div>
            </div>
          )}

          {result && result.verified && (
            <motion.section
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              aria-label="Verified Report Record"
              className="bg-white border border-[#E2DFD8] rounded-xl p-7"
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-6 pb-6 border-b border-[#EAE7E0]">
                <div>
                  <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#15803D] mb-2">
                    <ShieldCheck className="w-5 h-5" />
                    Authentic Record Confirmed
                  </div>
                  <h2 className="font-display text-2xl font-bold text-[#161B22]">{result.exam_title}</h2>
                  <p className="text-sm text-[#525B65] mt-1 font-mono-num">
                    {result.exam_code} · {result.verification_code}
                  </p>
                </div>
                {result.qr_data_url && (
                  <img
                    src={result.qr_data_url}
                    alt={`QR code for verification ${result.verification_code}`}
                    className="w-28 h-28 rounded-lg border border-[#E2DFD8] bg-white p-1.5 shrink-0"
                  />
                )}
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-6">
                <div>
                  <dt className="text-xs font-medium text-[#646D78] mb-1">Masked Subject</dt>
                  <dd className="text-base font-semibold text-[#161B22]">{result.masked_subject}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-[#646D78] mb-1">Report Classification</dt>
                  <dd className="text-base font-medium text-[#161B22]">
                    {result.report_type === 'candidate_result' ? 'Candidate Result Certificate' : 'Examination Cohort Summary'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-[#646D78] mb-1">Score Summary</dt>
                  <dd className="text-lg font-mono-num font-semibold text-[#0D7377]">{result.score_summary}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-[#646D78] mb-1">Recorded Outcome</dt>
                  <dd className="text-base font-semibold text-[#161B22]">{result.outcome_label}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs font-medium text-[#646D78] mb-1">Issued Timestamp</dt>
                  <dd className="text-sm font-mono-num text-[#434B54]">
                    {new Date(result.issued_at).toLocaleString()}
                  </dd>
                </div>
              </dl>

              <div className="mt-6 pt-5 border-t border-[#EAE7E0] flex items-start gap-2.5 text-xs text-[#646D78]">
                <Lock className="w-4 h-4 shrink-0 text-[#0D7377] mt-0.5" />
                <span>
                  Privacy Protection Active: Email addresses, detailed answer sheets, and personal contact records are never disclosed on public verification pages.
                </span>
              </div>
            </motion.section>
          )}
        </motion.div>
      </main>
    </div>
  );
};
