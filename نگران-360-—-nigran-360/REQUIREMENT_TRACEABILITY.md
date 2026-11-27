# Requirement Traceability Matrix — نگران 360

| ID | Requirement | Backend Implementation | Frontend Implementation | Verification |
|---|---|---|---|---|
| 3.1 | Authentication & Authorization | `server/security.ts`, `/api/auth/*`, `/api/admin/users` | `LandingAuthView.tsx`, `AdminWorkspace.tsx` | `api.integration.test.ts` + Browser |
| 3.2 | Examination Management & Lifecycle | `/api/exams`, `/api/exams/:id/transition`, `evaluatePrePublicationChecklist` | `ExaminerWorkspace.tsx` (Examinations tab) | `engine.test.ts` + Browser |
| 3.3 | Question Management & Immutable Snapshots | `/api/questions`, `attempt_question_snapshots` | `ExaminerWorkspace.tsx` (Question Bank tab) | `api.integration.test.ts` |
| 3.4 | Candidate Enrollment & Access Windows | `/api/exams/:id/enroll`, `/api/candidate/dashboard`, `/api/exams/:id/start` | `CandidateWorkspace.tsx` | `api.integration.test.ts` + Browser |
| 3.5 | Examination Interface & Refresh Recovery | `/api/attempts/:id`, `/api/attempts/:id/answers/:snapshotId`, `/submit` | `ActiveExamWorkspace.tsx` | `resilienceEngine.test.ts` + Browser |
| 3.6 | Neutral Examination Monitoring & Announcements | `/api/exams/:id/monitoring`, `/announcements`, `/monitoring/events/:id/review` | `ExaminerWorkspace.tsx` (Monitoring tab), `ActiveExamWorkspace.tsx` | Browser + API |
| 3.7 | Automatic Objective & Manual Written Grading | `gradeObjectiveQuestion`, `/api/grading/answers/:id`, `grading_history` | `ExaminerWorkspace.tsx` (Grading tab) | `engine.test.ts` + Browser |
| 3.8 | Controlled Result Publication & Analytics | `/api/exams/:id/publish-results`, `/api/candidate/results/:id`, `/analytics` | `ExaminerWorkspace.tsx`, `CandidateWorkspace.tsx` | `api.integration.test.ts` + Browser |
| 4.1 | Network-Aware Interface | Heartbeat & idempotent save ACKs | `ActiveExamWorkspace.tsx`, `resilienceEngine.ts` | `resilienceEngine.test.ts` + Browser |
| 4.2 | Downloadable PDF Reports | `server/reports.ts`, `/api/reports/*/pdf` | `ExaminerWorkspace.tsx`, `CandidateWorkspace.tsx` | `api.integration.test.ts` (`%PDF-`) |
| 4.3 | Isolated Examination Sandbox | `sandbox_sessions`, `/api/exams/:id/sandbox`, `/api/sandbox/:id/evaluate` | `SandboxModal.tsx` | `api.integration.test.ts` |
| 4.4 | Bulk CSV/JSON Data Import | `validateBulkImport`, `/api/imports/preview`, `/api/imports/commit` | `ExaminerWorkspace.tsx` (Bulk Import tab) | `engine.test.ts` + Browser |
| 4.5 | Question Analytics | `computeQuestionAnalytics`, `/api/exams/:id/analytics` | `ExaminerWorkspace.tsx` (Analytics tab) | `engine.test.ts` + Browser |
| 4.6 | Verifiable Reports & Privacy-Safe QR | `report_verifications`, `qrcode`, `/api/verify/:code` | `PublicVerifyView.tsx`, `CandidateWorkspace.tsx` | `api.integration.test.ts` + Browser |
| 4.7 | Customizable Examination Workspace | `workspace_preferences`, `/api/candidate/preferences` | `ActiveExamWorkspace.tsx` (Layout drawer) | Browser |
| 4.8 | Isolated Digital Scratchpad | `attempt_scratchpads`, `/api/attempts/:id/scratchpad` | `ActiveExamWorkspace.tsx` (Text + Canvas pad) | Browser |
| 5.3 | Failure-Resilient Examinations | Server-authoritative deadlines, idempotency keys, auto-finalization | `resilienceEngine.ts`, Resilience Controls simulator | Unit + Integration + Browser |
