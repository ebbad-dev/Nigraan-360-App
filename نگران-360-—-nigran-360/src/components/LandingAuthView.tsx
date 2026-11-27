import React, { useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, ShieldCheck, RefreshCw, FileCheck2, Lock, AlertCircle } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { FluidWaveCanvas } from './FluidWaveCanvas';
import { apiRequest, ApiError } from '../utils/api';
import type { UserProfile } from '../types';

interface LandingAuthViewProps {
  onLoginSuccess: (token: string, user: UserProfile) => void;
  onOpenVerify: () => void;
}

const DEMO_ACCOUNTS = [
  {
    roleLabel: 'Administrator',
    name: 'Dr. Tariq Mahmood',
    email: 'admin@nigran360.edu',
    summary: 'Governance, roles, audit logs, settings',
  },
  {
    roleLabel: 'Examiner',
    name: 'Prof. Sana Farooq',
    email: 'examiner@nigran360.edu',
    summary: 'Exams, question bank, sandbox, monitoring, grading',
  },
  {
    roleLabel: 'Candidate',
    name: 'Ayesha Khan',
    email: 'candidate@nigran360.edu',
    summary: 'Resilient exam workspace, offline sync, results',
  },
];

export const LandingAuthView: React.FC<LandingAuthViewProps> = ({
  onLoginSuccess,
  onOpenVerify,
}) => {
  const [email, setEmail] = useState('examiner@nigran360.edu');
  const [password, setPassword] = useState('Nigran360!Demo');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async (e?: React.FormEvent, overrideEmail?: string, overridePassword?: string) => {
    if (e) e.preventDefault();
    const targetEmail = (overrideEmail ?? email).trim();
    const targetPassword = overridePassword ?? password;

    if (!targetEmail || !targetPassword) {
      setError('Enter both your institutional email and password.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/login', {
        method: 'POST',
        body: { email: targetEmail, password: targetPassword },
      });
      onLoginSuccess(res.token, res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in right now.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F5F2] text-[#161B22] flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#F6F5F2]/90 backdrop-blur-md border-b border-[#E2DFD8]">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a href="#top" aria-label="Nigran 360 Home" className="whitespace-nowrap shrink-0">
            <BrandMark size="md" />
          </a>

          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-7 text-sm font-medium text-[#434B54]">
            <a href="#capabilities" className="hover:text-[#161B22] transition-colors whitespace-nowrap shrink-0">
              Capabilities
            </a>
            <a href="#resilience" className="hover:text-[#161B22] transition-colors whitespace-nowrap shrink-0">
              Failure Resilience
            </a>
            <a href="#roles" className="hover:text-[#161B22] transition-colors whitespace-nowrap shrink-0">
              Role Portals
            </a>
            <button
              type="button"
              onClick={onOpenVerify}
              className="hover:text-[#0D7377] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Verify Report
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            <a
              href="#signin"
              className="px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Sign In
            </a>
          </div>
        </div>
      </header>

      {/* Hero Split with Interactive Fluid Wave Surface */}
      <section id="top" className="relative overflow-hidden border-b border-[#E2DFD8]">
        <div className="absolute inset-0 pointer-events-auto">
          <FluidWaveCanvas />
        </div>

        <div className="relative z-10 max-w-7xl mx-auto px-6 py-10 lg:py-14 pointer-events-none">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
            {/* Left Editorial Narrative */}
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-7 flex flex-col gap-6 pointer-events-auto"
            >
              <div>
                <p className="text-sm font-medium text-[#0D7377] mb-3">
                  Institutional Examination Governance · Server-Authoritative Timing · Verifiable Reports
                </p>
                <h1 className="font-display text-4xl sm:text-5xl lg:text-[52px] font-bold text-[#161B22] leading-[1.08] text-balance mb-5">
                  Examinations engineered to remain fair when networks fail.
                </h1>
                <p className="text-base sm:text-lg text-[#434B54] leading-relaxed max-w-2xl mb-7">
                  <span dir="rtl" lang="ur" className="font-urdu font-semibold text-[#161B22]">
                    نگران
                  </span>{' '}
                  <span className="font-display font-semibold text-[#0D7377]">360</span> unifies exam authoring,
                  immutable attempt snapshots, fault-tolerant offline answer queuing, neutral live monitoring,
                  rubric-guided grading, and QR-verifiable certificates in one disciplined platform.
                </p>

                <div className="flex flex-wrap items-center gap-4">
                  <a
                    href="#signin"
                    className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-[#161B22] hover:bg-[#27303C] rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Enter Examination Portal
                    <ArrowRight className="w-4 h-4" />
                  </a>
                  <button
                    type="button"
                    onClick={onOpenVerify}
                    className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-[#161B22] bg-white border border-[#D8D4CB] hover:border-[#0D7377] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4 text-[#0D7377]" />
                    Verify Issued Certificate
                  </button>
                </div>
              </div>

              <div className="rounded-xl overflow-hidden border border-[#E2DFD8] bg-[#EBE8E1] aspect-[16/8.5]">
                <img
                  src="/src/assets/images/nigran_hero_visual_1795786365007.jpg"
                  alt="Architectural sculpture representing Nigran 360 examination precision and integrity"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            </motion.div>

            {/* Right Sign-In Console */}
            <motion.div
              id="signin"
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-5 flex flex-col gap-6 bg-white border border-[#E2DFD8] rounded-2xl p-6 sm:p-7 pointer-events-auto"
            >
              <div>
                <div className="flex items-center justify-between mb-5 pb-4 border-b border-[#EAE7E0]">
                  <div>
                    <h2 className="font-display text-2xl font-bold text-[#161B22]">Portal Sign In</h2>
                    <p className="text-sm text-[#646D78] mt-0.5">Role-based access enforced on server</p>
                  </div>
                  <Lock className="w-5 h-5 text-[#0D7377]" aria-hidden="true" />
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 p-3.5 mb-4 rounded-lg bg-[#FDF2F2] border border-[#F5C2C2] text-sm text-[#991B1B]"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <form onSubmit={(e) => handleLogin(e)} className="space-y-4">
                  <div>
                    <label htmlFor="login-email" className="block text-sm font-medium text-[#161B22] mb-1.5">
                      Institutional Email
                    </label>
                    <input
                      id="login-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full px-4 py-2.5 text-base bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg text-[#161B22] focus:bg-white focus:border-[#0D7377] transition-colors"
                    />
                  </div>

                  <div>
                    <label htmlFor="login-password" className="block text-sm font-medium text-[#161B22] mb-1.5">
                      Password
                    </label>
                    <input
                      id="login-password"
                      type="password"
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full px-4 py-2.5 text-base bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg text-[#161B22] focus:bg-white focus:border-[#0D7377] transition-colors"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3 px-5 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    {submitting ? 'Authenticating...' : 'Sign In to Workspace'}
                  </button>
                </form>
              </div>

              <div className="pt-5 border-t border-[#EAE7E0]">
                <p className="text-xs font-semibold text-[#525B65] mb-3">
                  Synthetic Evaluation Accounts (click to enter directly)
                </p>
                <div className="space-y-2">
                  {DEMO_ACCOUNTS.map((acc) => (
                    <button
                      key={acc.email}
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setEmail(acc.email);
                        setPassword('Nigran360!Demo');
                        handleLogin(undefined, acc.email, 'Nigran360!Demo');
                      }}
                      className="w-full text-left px-3.5 py-2.5 rounded-lg bg-[#F6F5F2] hover:bg-[#E6F3F3] border border-[#E2DFD8] hover:border-[#0D7377]/40 transition-colors cursor-pointer flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#161B22]">
                          {acc.roleLabel} · {acc.name}
                        </div>
                        <div className="text-xs text-[#646D78] truncate mt-0.5">{acc.summary}</div>
                      </div>
                      <ArrowRight className="w-4 h-4 text-[#0D7377] shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          </div>
        </div>
      </section>

      {/* Capabilities Strip (Full-Width 4-Column Row below Hero Split) */}
      <section id="capabilities" className="max-w-7xl mx-auto px-6 py-16 w-full">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8 pb-16 border-b border-[#E2DFD8]">
          <div>
            <p className="font-mono-num text-sm font-semibold text-[#0D7377] mb-2">01</p>
            <h3 className="font-display text-lg font-bold text-[#161B22] mb-2">Immutable Snapshots</h3>
            <p className="text-sm text-[#525B65] leading-relaxed">
              Every active attempt locks its assigned question set and marking rubric at entry so question-bank edits never affect live candidates.
            </p>
          </div>
          <div>
            <p className="font-mono-num text-sm font-semibold text-[#0D7377] mb-2">02</p>
            <h3 className="font-display text-lg font-bold text-[#161B22] mb-2">Neutral Telemetry</h3>
            <p className="text-sm text-[#525B65] leading-relaxed">
              Live progress, connection events, and announcements are logged with neutral human-review workflows rather than automated misconduct verdicts.
            </p>
          </div>
          <div>
            <p className="font-mono-num text-sm font-semibold text-[#0D7377] mb-2">03</p>
            <h3 className="font-display text-lg font-bold text-[#161B22] mb-2">Hybrid Evaluation</h3>
            <p className="text-sm text-[#525B65] leading-relaxed">
              Instant objective grading for single-answer and partial-credit multi-select questions paired with audited manual rubric grading for written responses.
            </p>
          </div>
          <div>
            <p className="font-mono-num text-sm font-semibold text-[#0D7377] mb-2">04</p>
            <h3 className="font-display text-lg font-bold text-[#161B22] mb-2">QR-Verifiable PDFs</h3>
            <p className="text-sm text-[#525B65] leading-relaxed">
              Every downloaded result certificate carries a unique identifier and QR code backed by a privacy-safe public authenticity registry.
            </p>
          </div>
        </div>

        {/* Innovation 5.3 Feature Spotlight */}
        <div id="resilience" className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center pt-16">
          <div className="lg:col-span-5 rounded-2xl overflow-hidden border border-[#E2DFD8] bg-[#EBE8E1] aspect-[4/3]">
            <img
              src="/src/assets/images/nigran_resilience_visual_1795786363886.jpg"
              alt="Isometric architectural illustration of fault-tolerant answer synchronization"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="lg:col-span-7">
            <p className="text-sm font-medium text-[#0D7377] mb-2">Open Innovation Challenge 5.3</p>
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-[#161B22] text-balance mb-4">
              Failure-Resilient Examinations with Server-Authoritative Fairness
            </h2>
            <p className="text-base text-[#434B54] leading-relaxed mb-6">
              Real-world connectivity drops, browser refreshes, and timed-out API calls should never erase a candidate&apos;s effort or compromise exam timing integrity.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              <div className="bg-white border border-[#E2DFD8] rounded-xl p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#161B22] mb-2">
                  <RefreshCw className="w-4 h-4 text-[#0D7377]" />
                  Explicit Sync Separation
                </div>
                <p className="text-sm text-[#525B65] leading-relaxed">
                  Local pending drafts are clearly distinguished from server-confirmed answers and reconciled idempotently on reconnect.
                </p>
              </div>
              <div className="bg-white border border-[#E2DFD8] rounded-xl p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#161B22] mb-2">
                  <FileCheck2 className="w-4 h-4 text-[#0D7377]" />
                  Strict Server Deadlines
                </div>
                <p className="text-sm text-[#525B65] leading-relaxed">
                  Deadlines are enforced exclusively by the server clock without unfair extensions, auto-finalizing confirmed answers at expiry.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Role Overview Footer */}
      <footer id="roles" className="mt-auto border-t border-[#E2DFD8] bg-white">
        <div className="max-w-7xl mx-auto px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-[#646D78]">
          <div className="flex items-center gap-3">
            <BrandMark size="sm" />
            <span>· Full-Stack Examination Management Platform</span>
          </div>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={onOpenVerify}
              className="hover:text-[#0D7377] transition-colors cursor-pointer"
            >
              Public Report Verification
            </button>
            <a href="#signin" className="hover:text-[#161B22] transition-colors">
              Portal Access
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};
