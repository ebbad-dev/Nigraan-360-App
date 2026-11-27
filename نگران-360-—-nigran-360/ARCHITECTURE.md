# نگران 360 — Architecture & Failure-Resilience Design

## 1. System Architecture

Nigran 360 runs as a unified, modular TypeScript full-stack service (`server.ts`) mounting authenticated Express REST routes (`/api/*`) alongside the Vite React SPA on port 3000.

### Key Modules

- `server/db.ts`: SQLite relational storage with `PRAGMA foreign_keys = ON`, WAL journaling, `schema_migrations` version tracking, and deterministic synthetic seed data.
- `server/security.ts`: `scrypt` salted password hashing, opaque SHA-256-hashed session tokens, HttpOnly cookie + Bearer token support, CSRF header/origin verification, RBAC middleware, and immutable `audit_logs`.
- `server/engine.ts`: Pure domain rules for single/multi-select objective grading, written mark bounds validation, server-authoritative deadline calculations, lifecycle state transitions, pre-publication review checks, RFC-4180 CSV/JSON bulk import validation, and submission-grounded question analytics.
- `server/reports.ts`: Real `pdfkit` PDF generation with embedded `qrcode` verification codes persisted in `report_verifications`.
- `src/utils/resilienceEngine.ts`: Pure client synchronization state machine separating server-confirmed values from pending local drafts.

## 2. Critical Data Integrity Guarantees

1. **Immutable Attempt Snapshots**: Starting an attempt copies exact question prompts, shuffled option ordering, correct option keys, rubrics, and marking schemes into `attempt_question_snapshots`. Later edits to `questions` never mutate active or historical attempts.
2. **Isolated Sandbox**: Examiner previews store records exclusively in `sandbox_sessions`, never writing to `attempts`, `attempt_answers`, `monitoring_events`, or analytics queries.
3. **Server-Authoritative Deadlines**: `attempts.deadline_at` is computed strictly on the server at entry (`min(started_at + duration, exam.end_window)`). Heartbeats return `server_time` and `remaining_seconds`. Network outages never extend the deadline; writes after expiry return `409 ATTEMPT_EXPIRED` and trigger atomic server-side auto-finalization.
4. **Idempotent Answer Saves & Submissions**: Every answer mutation carries a client-generated `idempotency_key` and monotonic `client_seq`. Duplicate retries return cached acknowledgements without duplicate writes; older out-of-order packets (`client_seq < stored_seq`) are ignored; duplicate submissions return the identical cryptographic `receipt_hash`.
5. **Privacy-Safe Public Verification**: `GET /api/verify/:code` reveals only authenticity status, verification code, masked subject name (`A***** K***`), exam code/title, score summary, and issue timestamp—never candidate emails or answer sheets.
