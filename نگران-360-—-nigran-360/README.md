# نگران 360 (Nigran 360)

Full-stack, failure-resilient examination management, live monitoring, evaluation, and verifiable reporting platform built for institutional use.

## Architecture Overview

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Motion for React, Recharts, Lucide icons, custom pointer/touch-responsive fluid wave canvas (`FluidWaveCanvas`).
- **Backend**: Node.js + Express (`server.ts`, `server/app.ts`) with Zod runtime validation, strict server-side RBAC, idempotency keys, and `pdfkit` + `qrcode` report generation.
- **Database**: Persistent SQLite (`better-sqlite3`, WAL mode, foreign keys enforced) with versioned migrations (`server/db.ts`) and immutable attempt question snapshots (`attempt_question_snapshots`).
- **Selected Open Innovation (5.3)**: Failure-Resilient Examinations with server-authoritative deadlines, explicit separation between server-confirmed answers and pending local drafts, idempotent reconciliation, and browser refresh recovery.

## Quick Start

```bash
npm install
npm run dev      # Starts full-stack Express + Vite server on http://localhost:3000
npm test         # Runs unit tests & full backend integration test suite
npm run build    # Builds production frontend bundle
npm start        # Serves production Express + built frontend on port 3000
```

## Environment Setup & Development Seeding

1. Copy `.env.example` to `.env` and configure your SQLite `DATABASE_PATH`, public URL, and seed passwords:

```env
DATABASE_PATH=./data/nigran360.db
APP_PUBLIC_URL=http://localhost:3000
ADMIN_INITIAL_PASSWORD=YourStrongAdminPassword
DEMO_SEED_PASSWORD=YourStrongDemoPassword
```

2. Run the development seed script to initialize the SQLite schema at `DATABASE_PATH` and populate the default development accounts (`admin@nigran360.test` and `examiner@nigran360.test`):

```bash
npm run seed:dev
# or directly:
npx tsx scripts/seed-dev.ts
```

The script is idempotent and hashes `ADMIN_INITIAL_PASSWORD` for `admin@nigran360.test` (Administrator) and `DEMO_SEED_PASSWORD` for `examiner@nigran360.test` (Examiner) using salted `scrypt`.

## Synthetic Demonstration Accounts

All synthetic demo accounts use `DEMO_SEED_PASSWORD` (default `Nigran360!Demo` in non-production environments), while seeded administrator accounts use `ADMIN_INITIAL_PASSWORD`:

| Role | Name | Email |
|---|---|---|
| Administrator (`seed-dev`) | Dev Administrator | `admin@nigran360.test` |
| Examiner (`seed-dev`) | Dev Examiner | `examiner@nigran360.test` |
| Administrator | Dr. Tariq Mahmood | `admin@nigran360.edu` |
| Examiner | Prof. Sana Farooq | `examiner@nigran360.edu` |
| Candidate | Ayesha Khan | `candidate@nigran360.edu` |
| Candidate | Bilal Ahmed | `bilal.ahmed@nigran360.edu` |
| Candidate | Zainab Raza | `zainab.raza@nigran360.edu` |

Sample public verification code: `NGR-2026-A7F3-9C12`

## Documentation Index

- `ARCHITECTURE.md` — System architecture, data model, and API surface
- `FAILURE_RESILIENCE_DESIGN.md` — Innovation 5.3 timing, idempotency, and offline recovery specification
- `SECURITY.md` — Authentication, RBAC boundaries, and privacy controls
- `REQUIREMENT_TRACEABILITY.md` — Full traceability across Core 3.1–3.8, Secondary 4.1–4.8, and Innovation 5.3
