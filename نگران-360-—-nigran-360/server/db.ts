import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashPassword, generateVerificationCode, computeSubmissionReceiptHash } from './security';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: '001_initial_nigran360_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('administrator', 'examiner', 'candidate')),
        department TEXT,
        roll_number TEXT UNIQUE,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        user_agent TEXT,
        ip_address TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id);

      CREATE TABLE IF NOT EXISTS examinations (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        instructions TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id),
        status TEXT NOT NULL CHECK(status IN ('draft', 'published', 'ongoing', 'completed')) DEFAULT 'draft',
        start_window TEXT NOT NULL,
        end_window TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL CHECK(duration_minutes > 0),
        total_marks REAL NOT NULL CHECK(total_marks >= 0),
        passing_marks REAL NOT NULL CHECK(passing_marks >= 0),
        shuffle_questions INTEGER NOT NULL DEFAULT 1,
        shuffle_options INTEGER NOT NULL DEFAULT 1,
        allow_review INTEGER NOT NULL DEFAULT 1,
        results_published INTEGER NOT NULL DEFAULT 0,
        results_published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_exams_creator ON examinations(created_by);
      CREATE INDEX IF NOT EXISTS idx_exams_status ON examinations(status);

      CREATE TABLE IF NOT EXISTS questions (
        id TEXT PRIMARY KEY,
        created_by TEXT NOT NULL REFERENCES users(id),
        category TEXT NOT NULL,
        topic TEXT NOT NULL,
        difficulty TEXT NOT NULL CHECK(difficulty IN ('easy', 'medium', 'hard')),
        question_type TEXT NOT NULL CHECK(question_type IN ('single_mcq', 'multi_select', 'written')),
        prompt TEXT NOT NULL,
        options_json TEXT NOT NULL DEFAULT '[]',
        correct_options_json TEXT NOT NULL DEFAULT '[]',
        rubric TEXT NOT NULL DEFAULT '',
        marks REAL NOT NULL CHECK(marks > 0),
        negative_marks REAL NOT NULL DEFAULT 0 CHECK(negative_marks >= 0),
        partial_credit INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_questions_category ON questions(category);
      CREATE INDEX IF NOT EXISTS idx_questions_creator ON questions(created_by);

      CREATE TABLE IF NOT EXISTS examination_questions (
        id TEXT PRIMARY KEY,
        examination_id TEXT NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
        question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
        display_order INTEGER NOT NULL,
        marks_override REAL,
        UNIQUE(examination_id, question_id)
      );
      CREATE INDEX IF NOT EXISTS idx_exam_questions_exam ON examination_questions(examination_id);

      CREATE TABLE IF NOT EXISTS enrollments (
        id TEXT PRIMARY KEY,
        examination_id TEXT NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
        candidate_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        eligible INTEGER NOT NULL DEFAULT 1,
        enrolled_by TEXT REFERENCES users(id),
        notes TEXT DEFAULT '',
        enrolled_at TEXT NOT NULL,
        UNIQUE(examination_id, candidate_id)
      );
      CREATE INDEX IF NOT EXISTS idx_enrollments_candidate ON enrollments(candidate_id);
      CREATE INDEX IF NOT EXISTS idx_enrollments_exam ON enrollments(examination_id);

      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY,
        examination_id TEXT NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
        candidate_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('in_progress', 'submitted', 'auto_finalized', 'graded')) DEFAULT 'in_progress',
        started_at TEXT NOT NULL,
        deadline_at TEXT NOT NULL,
        submitted_at TEXT,
        submission_reason TEXT,
        submission_idempotency_key TEXT UNIQUE,
        receipt_hash TEXT,
        objective_score REAL NOT NULL DEFAULT 0,
        written_score REAL NOT NULL DEFAULT 0,
        total_score REAL NOT NULL DEFAULT 0,
        max_possible_score REAL NOT NULL DEFAULT 0,
        grading_status TEXT NOT NULL CHECK(grading_status IN ('not_submitted', 'pending_manual', 'graded', 'published')) DEFAULT 'not_submitted',
        last_heartbeat_at TEXT,
        network_interruptions INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(examination_id, candidate_id)
      );
      CREATE INDEX IF NOT EXISTS idx_attempts_exam ON attempts(examination_id);
      CREATE INDEX IF NOT EXISTS idx_attempts_candidate ON attempts(candidate_id);

      -- Immutable snapshot of assigned questions & marking schemes per active attempt (Req 3.3 & Section 7)
      CREATE TABLE IF NOT EXISTS attempt_question_snapshots (
        id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
        question_id TEXT NOT NULL,
        display_order INTEGER NOT NULL,
        category TEXT NOT NULL,
        topic TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        question_type TEXT NOT NULL CHECK(question_type IN ('single_mcq', 'multi_select', 'written')),
        prompt TEXT NOT NULL,
        options_json TEXT NOT NULL,
        correct_options_json TEXT NOT NULL,
        rubric TEXT NOT NULL DEFAULT '',
        marks REAL NOT NULL,
        negative_marks REAL NOT NULL DEFAULT 0,
        partial_credit INTEGER NOT NULL DEFAULT 0,
        UNIQUE(attempt_id, question_id)
      );
      CREATE INDEX IF NOT EXISTS idx_snapshots_attempt ON attempt_question_snapshots(attempt_id);

      CREATE TABLE IF NOT EXISTS attempt_answers (
        id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
        snapshot_id TEXT NOT NULL REFERENCES attempt_question_snapshots(id) ON DELETE CASCADE,
        selected_options_json TEXT NOT NULL DEFAULT '[]',
        written_text TEXT NOT NULL DEFAULT '',
        marked_for_review INTEGER NOT NULL DEFAULT 0,
        client_seq INTEGER NOT NULL DEFAULT 0,
        server_version INTEGER NOT NULL DEFAULT 1,
        last_idempotency_key TEXT,
        is_auto_graded INTEGER NOT NULL DEFAULT 0,
        is_correct INTEGER,
        awarded_marks REAL,
        grader_feedback TEXT DEFAULT '',
        graded_by TEXT REFERENCES users(id),
        graded_at TEXT,
        saved_at TEXT NOT NULL,
        UNIQUE(attempt_id, snapshot_id)
      );
      CREATE INDEX IF NOT EXISTS idx_answers_attempt ON attempt_answers(attempt_id);

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL,
        operation TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS monitoring_events (
        id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
        examination_id TEXT NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
        candidate_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        severity TEXT NOT NULL CHECK(severity IN ('info', 'notice', 'review')) DEFAULT 'info',
        summary TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        review_status TEXT NOT NULL CHECK(review_status IN ('unreviewed', 'acknowledged', 'noted')) DEFAULT 'unreviewed',
        reviewer_note TEXT DEFAULT '',
        reviewed_by TEXT REFERENCES users(id),
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_monitoring_exam ON monitoring_events(examination_id);
      CREATE INDEX IF NOT EXISTS idx_monitoring_attempt ON monitoring_events(attempt_id);

      CREATE TABLE IF NOT EXISTS announcements (
        id TEXT PRIMARY KEY,
        examination_id TEXT NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
        created_by TEXT NOT NULL REFERENCES users(id),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        priority TEXT NOT NULL CHECK(priority IN ('normal', 'important')) DEFAULT 'normal',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_announcements_exam ON announcements(examination_id);

      CREATE TABLE IF NOT EXISTS grading_history (
        id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
        answer_id TEXT NOT NULL REFERENCES attempt_answers(id) ON DELETE CASCADE,
        graded_by TEXT NOT NULL REFERENCES users(id),
        previous_marks REAL,
        new_marks REAL NOT NULL,
        feedback TEXT DEFAULT '',
        created_at TEXT NOT NULL
      );

      -- Isolated Sandbox previews (Req 4.3): strictly separated from real attempts & analytics
      CREATE TABLE IF NOT EXISTS sandbox_sessions (
        id TEXT PRIMARY KEY,
        examination_id TEXT NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
        examiner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        answers_json TEXT NOT NULL DEFAULT '{}',
        completed INTEGER NOT NULL DEFAULT 0,
        preview_score REAL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Bulk import audit jobs (Req 4.4)
      CREATE TABLE IF NOT EXISTS import_jobs (
        id TEXT PRIMARY KEY,
        created_by TEXT NOT NULL REFERENCES users(id),
        import_type TEXT NOT NULL CHECK(import_type IN ('candidates', 'questions')),
        format TEXT NOT NULL CHECK(format IN ('csv', 'json')),
        total_rows INTEGER NOT NULL,
        imported_count INTEGER NOT NULL,
        duplicate_count INTEGER NOT NULL,
        error_count INTEGER NOT NULL,
        summary_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      -- Candidate workspace preferences (Req 4.7)
      CREATE TABLE IF NOT EXISTS workspace_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        font_scale TEXT NOT NULL CHECK(font_scale IN ('standard', 'large', 'extra_large')) DEFAULT 'standard',
        surface_theme TEXT NOT NULL CHECK(surface_theme IN ('warm_paper', 'crisp_light', 'high_contrast')) DEFAULT 'warm_paper',
        navigator_position TEXT NOT NULL CHECK(navigator_position IN ('right', 'left')) DEFAULT 'right',
        line_spacing TEXT NOT NULL CHECK(line_spacing IN ('comfortable', 'relaxed')) DEFAULT 'comfortable',
        updated_at TEXT NOT NULL
      );

      -- Dedicated isolated scratchpad per attempt (Req 4.8)
      CREATE TABLE IF NOT EXISTS attempt_scratchpads (
        attempt_id TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
        notes_text TEXT NOT NULL DEFAULT '',
        strokes_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );

      -- Verifiable PDF report registry (Req 4.2 & 4.6)
      CREATE TABLE IF NOT EXISTS report_verifications (
        id TEXT PRIMARY KEY,
        verification_code TEXT NOT NULL UNIQUE,
        report_type TEXT NOT NULL CHECK(report_type IN ('candidate_result', 'exam_summary')),
        examination_id TEXT NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
        attempt_id TEXT REFERENCES attempts(id) ON DELETE CASCADE,
        issued_by TEXT NOT NULL REFERENCES users(id),
        masked_subject TEXT NOT NULL,
        exam_title TEXT NOT NULL,
        exam_code TEXT NOT NULL,
        score_summary TEXT NOT NULL,
        outcome_label TEXT NOT NULL,
        issued_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_verifications_code ON report_verifications(verification_code);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        actor_role TEXT,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS platform_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
];

export function initDatabase(dbPath?: string): Database.Database {
  const targetPath = dbPath ?? process.env.DATABASE_PATH ?? path.resolve(process.cwd(), 'data', 'nigran360.db');
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  runMigrations(db);
  seedSyntheticDataIfEmpty(db);
  return db;
}

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set(
    (db.prepare(`SELECT version FROM schema_migrations`).all() as Array<{ version: number }>).map(
      (r) => r.version
    )
  );

  for (const migration of MIGRATIONS) {
    if (!applied.has(migration.version)) {
      const tx = db.transaction(() => {
        db.exec(migration.sql);
        db.prepare(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`).run(
          migration.version,
          migration.name,
          new Date().toISOString()
        );
      });
      tx();
    }
  }
}

export function getSeedPassword(): string {
  // Use configured env var when provided; otherwise deterministic synthetic demo credential for non-prod evaluation
  return process.env.DEMO_SEED_PASSWORD || process.env.ADMIN_INITIAL_PASSWORD || 'Nigran360!Demo';
}

export function getAdminSeedPassword(): string {
  return process.env.ADMIN_INITIAL_PASSWORD || process.env.DEMO_SEED_PASSWORD || 'Nigran360!Demo';
}

export function seedSyntheticDataIfEmpty(db: Database.Database): void {
  const userCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number }).cnt;
  if (userCount > 0) return;

  const now = new Date();
  const isoNow = now.toISOString();
  const adminPassHash = hashPassword(getAdminSeedPassword());
  const demoPassHash = hashPassword(getSeedPassword());

  const adminId = 'usr-admin-01';
  const examinerId = 'usr-examiner-01';
  const examiner2Id = 'usr-examiner-02';
  const cand1Id = 'usr-cand-01';
  const cand2Id = 'usr-cand-02';
  const cand3Id = 'usr-cand-03';

  const tx = db.transaction(() => {
    // 1. Seed synthetic users across all 3 official roles
    const insertUser = db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, role, department, roll_number, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    insertUser.run(adminId, 'admin@nigran360.edu', adminPassHash, 'Dr. Tariq Mahmood', 'administrator', 'Academic Governance', null, isoNow, isoNow);
    insertUser.run(examinerId, 'examiner@nigran360.edu', demoPassHash, 'Prof. Sana Farooq', 'examiner', 'Computer Science', null, isoNow, isoNow);
    insertUser.run(examiner2Id, 'examiner2@nigran360.edu', demoPassHash, 'Dr. Kamran Siddiqui', 'examiner', 'Electrical Engineering', null, isoNow, isoNow);
    insertUser.run(cand1Id, 'candidate@nigran360.edu', demoPassHash, 'Ayesha Khan', 'candidate', 'Computer Science', 'CS-2026-014', isoNow, isoNow);
    insertUser.run(cand2Id, 'bilal.ahmed@nigran360.edu', demoPassHash, 'Bilal Ahmed', 'candidate', 'Computer Science', 'CS-2026-029', isoNow, isoNow);
    insertUser.run(cand3Id, 'zainab.raza@nigran360.edu', demoPassHash, 'Zainab Raza', 'candidate', 'Software Engineering', 'SE-2026-007', isoNow, isoNow);

    // 2. Seed platform settings
    const insertSetting = db.prepare(`INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)`);
    insertSetting.run('institution_name', 'National Institute of Computing & Sciences', isoNow);
    insertSetting.run('autosave_interval_ms', '4000', isoNow);
    insertSetting.run('heartbeat_interval_ms', '15000', isoNow);
    insertSetting.run('monitoring_policy_notice', 'Monitoring indicators are neutral technical telemetry and never constitute standalone proof of misconduct.', isoNow);

    // 3. Seed reusable question bank covering all 3 question types & difficulty levels
    const q1 = 'q-dist-01';
    const q2 = 'q-dist-02';
    const q3 = 'q-dist-03';
    const q4 = 'q-dist-04';
    const q5 = 'q-sec-01';
    const q6 = 'q-sec-02';
    const q7 = 'q-sec-03';

    const insertQuestion = db.prepare(`
      INSERT INTO questions (
        id, created_by, category, topic, difficulty, question_type, prompt,
        options_json, correct_options_json, rubric, marks, negative_marks, partial_credit, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertQuestion.run(
      q1, examinerId, 'Distributed Systems', 'Consensus & Timing', 'easy', 'single_mcq',
      'Why must an online examination platform enforce the submission deadline on the server rather than trusting the candidate browser clock?',
      JSON.stringify([
        { id: 'opt_1', label: 'Client clocks can drift, be manually altered, or pause during tab suspension.' },
        { id: 'opt_2', label: 'Browsers cannot run JavaScript timers without a WebSocket connection.' },
        { id: 'opt_3', label: 'Server clocks automatically extend exam duration during network loss.' },
        { id: 'opt_4', label: 'HTTP headers strip timestamps on mobile devices.' },
      ]),
      JSON.stringify(['opt_1']),
      '', 2, 0.5, 0, isoNow, isoNow
    );

    insertQuestion.run(
      q2, examinerId, 'Distributed Systems', 'Idempotency & Fault Tolerance', 'medium', 'multi_select',
      'Select ALL guarantees provided by an idempotent answer-save API with monotonic client sequence numbers.',
      JSON.stringify([
        { id: 'opt_1', label: 'Retrying a timed-out request with the same key does not create duplicate writes.' },
        { id: 'opt_2', label: 'An older delayed network packet cannot overwrite a newer server-confirmed answer.' },
        { id: 'opt_3', label: 'Pending local drafts are automatically marked as server-confirmed while offline.' },
        { id: 'opt_4', label: 'The server can return a deterministic acknowledgement on duplicate submission.' },
      ]),
      JSON.stringify(['opt_1', 'opt_2', 'opt_4']),
      '', 3, 0, 1, isoNow, isoNow
    );

    insertQuestion.run(
      q3, examinerId, 'Database Architecture', 'Transactions & Integrity', 'medium', 'single_mcq',
      'What prevents an examiner editing a question in the question bank from corrupting an active candidate attempt?',
      JSON.stringify([
        { id: 'opt_1', label: 'Disabling CSS caching on the candidate dashboard.' },
        { id: 'opt_2', label: 'Persisting an immutable attempt question snapshot and marking scheme at attempt start.' },
        { id: 'opt_3', label: 'Storing the answer key inside browser localStorage.' },
        { id: 'opt_4', label: 'Running analytics queries before grading completes.' },
      ]),
      JSON.stringify(['opt_2']),
      '', 2, 0, 0, isoNow, isoNow
    );

    insertQuestion.run(
      q4, examinerId, 'Distributed Systems', 'Failure Recovery Design', 'hard', 'written',
      'Explain how a failure-resilient examination workspace should behave when a candidate loses internet connectivity for 90 seconds mid-exam, and why the official deadline must remain unchanged.',
      JSON.stringify([]),
      JSON.stringify([]),
      'Award 1 mark for local draft preservation & clear offline/pending UI state; 1 mark for queued idempotent reconciliation on reconnect; 1 mark for explaining fairness & server-authoritative deadline integrity.',
      3, 0, 0, isoNow, isoNow
    );

    insertQuestion.run(
      q5, examinerId, 'Information Security', 'Access Control', 'easy', 'single_mcq',
      'Which HTTP status code should the backend return when an authenticated candidate attempts to access an examiner grading route?',
      JSON.stringify([
        { id: 'opt_1', label: '200 OK with an empty JSON object' },
        { id: 'opt_2', label: '403 Forbidden' },
        { id: 'opt_3', label: '302 Found' },
        { id: 'opt_4', label: '500 Internal Server Error' },
      ]),
      JSON.stringify(['opt_2']),
      '', 2, 0, 0, isoNow, isoNow
    );

    insertQuestion.run(
      q6, examinerId, 'Information Security', 'Data Privacy', 'medium', 'multi_select',
      'Which fields are appropriate to expose on a privacy-safe public report verification page?',
      JSON.stringify([
        { id: 'opt_1', label: 'Verification authenticity status and unique verification code' },
        { id: 'opt_2', label: 'Masked candidate identifier and examination title' },
        { id: 'opt_3', label: 'Candidate personal email address and home phone number' },
        { id: 'opt_4', label: 'Issued timestamp and overall outcome summary' },
      ]),
      JSON.stringify(['opt_1', 'opt_2', 'opt_4']),
      '', 3, 0, 1, isoNow, isoNow
    );

    insertQuestion.run(
      q7, examinerId, 'Information Security', 'Monitoring Ethics', 'hard', 'written',
      'Why should examination monitoring telemetry (such as brief tab focus changes or network disconnects) be presented as neutral review indicators rather than automated misconduct verdicts?',
      JSON.stringify([]),
      JSON.stringify([]),
      'Award 2 marks for distinguishing false positives (OS updates, power/network drops, assistive tech); 3 marks for human-in-the-loop review fairness and auditability.',
      5, 0, 0, isoNow, isoNow
    );

    // 4. Seed 3 Examinations spanning lifecycle states:
    // Exam A: Ongoing (Available right now for Candidate 1 & Candidate 3 to take live!)
    const examLiveId = 'exam-cs401-live';
    const liveStart = new Date(now.getTime() - 2 * 3600 * 1000).toISOString();
    const liveEnd = new Date(now.getTime() + 48 * 3600 * 1000).toISOString();

    // Exam B: Completed & Published (Real graded attempts & analytics + verifiable report!)
    const examDoneId = 'exam-sec302-done';
    const doneStart = new Date(now.getTime() - 72 * 3600 * 1000).toISOString();
    const doneEnd = new Date(now.getTime() - 48 * 3600 * 1000).toISOString();

    // Exam C: Upcoming Published (Future window — enforces availability window check!)
    const examUpcomingId = 'exam-db204-upcoming';
    const upStart = new Date(now.getTime() + 72 * 3600 * 1000).toISOString();
    const upEnd = new Date(now.getTime() + 96 * 3600 * 1000).toISOString();

    const insertExam = db.prepare(`
      INSERT INTO examinations (
        id, code, title, description, instructions, created_by, status,
        start_window, end_window, duration_minutes, total_marks, passing_marks,
        shuffle_questions, shuffle_options, allow_review, results_published, results_published_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertExam.run(
      examLiveId, 'CS-401-FALL26',
      'Distributed Systems & Fault-Tolerant Architecture',
      'Mid-term evaluation covering server-authoritative timing, idempotency, transactional snapshots, and failure-resilient engineering.',
      'Read each prompt carefully. Answers autosave to the server continuously. If your connection drops, continue working—local drafts will synchronize automatically when connectivity returns without altering your official deadline.',
      examinerId, 'ongoing', liveStart, liveEnd, 45, 10, 5, 0, 0, 1, 0, null, isoNow, isoNow
    );

    insertExam.run(
      examDoneId, 'SEC-302-FALL26',
      'Information Security & Academic Integrity Systems',
      'Comprehensive assessment on RBAC isolation, privacy-preserving verification, and ethical examination monitoring.',
      'Complete all objective and written responses within the allotted time. Written answers are evaluated manually against the published rubric.',
      examinerId, 'completed', doneStart, doneEnd, 60, 10, 5, 0, 0, 1, 1, new Date(now.getTime() - 24 * 3600 * 1000).toISOString(), isoNow, isoNow
    );

    insertExam.run(
      examUpcomingId, 'DB-204-WINTER26',
      'Relational Database Design & Concurrency Control',
      'Scheduled assessment on normalization, isolation levels, foreign keys, and migration safety.',
      'This examination opens at the scheduled access window. Verify your workspace preferences beforehand.',
      examinerId, 'published', upStart, upEnd, 50, 7, 4, 1, 1, 1, 0, null, isoNow, isoNow
    );

    // Assign questions to exams
    const assignQ = db.prepare(`
      INSERT INTO examination_questions (id, examination_id, question_id, display_order) VALUES (?, ?, ?, ?)
    `);
    assignQ.run(crypto.randomUUID(), examLiveId, q1, 1);
    assignQ.run(crypto.randomUUID(), examLiveId, q2, 2);
    assignQ.run(crypto.randomUUID(), examLiveId, q3, 3);
    assignQ.run(crypto.randomUUID(), examLiveId, q4, 4);

    assignQ.run(crypto.randomUUID(), examDoneId, q5, 1);
    assignQ.run(crypto.randomUUID(), examDoneId, q6, 2);
    assignQ.run(crypto.randomUUID(), examDoneId, q7, 3);

    assignQ.run(crypto.randomUUID(), examUpcomingId, q1, 1);
    assignQ.run(crypto.randomUUID(), examUpcomingId, q2, 2);
    assignQ.run(crypto.randomUUID(), examUpcomingId, q3, 3);

    // 5. Enroll candidates
    const enroll = db.prepare(`
      INSERT INTO enrollments (id, examination_id, candidate_id, eligible, enrolled_by, notes, enrolled_at)
      VALUES (?, ?, ?, 1, ?, ?, ?)
    `);
    for (const cid of [cand1Id, cand2Id, cand3Id]) {
      enroll.run(crypto.randomUUID(), examLiveId, cid, examinerId, 'Regular cohort enrollment', isoNow);
      enroll.run(crypto.randomUUID(), examDoneId, cid, examinerId, 'Regular cohort enrollment', isoNow);
      enroll.run(crypto.randomUUID(), examUpcomingId, cid, examinerId, 'Regular cohort enrollment', isoNow);
    }

    // 6. Seed an active live attempt for Bilal Ahmed on CS-401 so Live Monitoring & Pending Grading immediately show real persisted activity
    const bilalLiveAttemptId = 'att-live-bilal-01';
    const bilalStarted = new Date(now.getTime() - 12 * 60 * 1000).toISOString();
    const bilalDeadline = new Date(now.getTime() + 33 * 60 * 1000).toISOString();
    db.prepare(`
      INSERT INTO attempts (
        id, examination_id, candidate_id, status, started_at, deadline_at,
        max_possible_score, grading_status, last_heartbeat_at, network_interruptions, created_at, updated_at
      ) VALUES (?, ?, ?, 'in_progress', ?, ?, 10, 'not_submitted', ?, 1, ?, ?)
    `).run(bilalLiveAttemptId, examLiveId, cand2Id, bilalStarted, bilalDeadline, isoNow, bilalStarted, isoNow);

    const liveQuestions = db.prepare(`
      SELECT q.*, eq.display_order FROM examination_questions eq
      JOIN questions q ON q.id = eq.question_id
      WHERE eq.examination_id = ? ORDER BY eq.display_order ASC
    `).all(examLiveId) as Array<any>;

    const insertSnap = db.prepare(`
      INSERT INTO attempt_question_snapshots (
        id, attempt_id, question_id, display_order, category, topic, difficulty,
        question_type, prompt, options_json, correct_options_json, rubric, marks, negative_marks, partial_credit
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const bilalSnaps: string[] = [];
    for (const q of liveQuestions) {
      const sid = crypto.randomUUID();
      bilalSnaps.push(sid);
      insertSnap.run(
        sid, bilalLiveAttemptId, q.id, q.display_order, q.category, q.topic, q.difficulty,
        q.question_type, q.prompt, q.options_json, q.correct_options_json, q.rubric, q.marks, q.negative_marks, q.partial_credit
      );
    }

    db.prepare(`
      INSERT INTO attempt_answers (
        id, attempt_id, snapshot_id, selected_options_json, written_text, marked_for_review,
        client_seq, server_version, saved_at
      ) VALUES (?, ?, ?, ?, '', 0, 1, 1, ?)
    `).run(crypto.randomUUID(), bilalLiveAttemptId, bilalSnaps[0], JSON.stringify(['opt_1']), isoNow);

    db.prepare(`
      INSERT INTO attempt_answers (
        id, attempt_id, snapshot_id, selected_options_json, written_text, marked_for_review,
        client_seq, server_version, saved_at
      ) VALUES (?, ?, ?, ?, '', 1, 2, 1, ?)
    `).run(crypto.randomUUID(), bilalLiveAttemptId, bilalSnaps[1], JSON.stringify(['opt_1', 'opt_4']), isoNow);

    // Seed neutral monitoring events for Bilal's active attempt
    const insertEvent = db.prepare(`
      INSERT INTO monitoring_events (
        id, attempt_id, examination_id, candidate_id, event_type, severity, summary, metadata_json, review_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unreviewed', ?)
    `);
    insertEvent.run(
      crypto.randomUUID(), bilalLiveAttemptId, examLiveId, cand2Id,
      'attempt_started', 'info', 'Candidate entered active examination session.', JSON.stringify({ client_offset_ms: 42 }), bilalStarted
    );
    insertEvent.run(
      crypto.randomUUID(), bilalLiveAttemptId, examLiveId, cand2Id,
      'connection_restored', 'notice', 'Brief connectivity interruption (14s); 1 queued answer reconciled cleanly.', JSON.stringify({ duration_seconds: 14, synced_items: 1 }), new Date(now.getTime() - 4 * 60 * 1000).toISOString()
    );

    // Seed an active announcement for CS-401
    db.prepare(`
      INSERT INTO announcements (id, examination_id, created_by, title, message, priority, created_at)
      VALUES (?, ?, ?, ?, ?, 'normal', ?)
    `).run(
      crypto.randomUUID(), examLiveId, examinerId,
      'Clarification on Question 2 (Multiple Select)',
      'Partial credit is enabled for Question 2. Select every statement that holds true under idempotent persistence.',
      new Date(now.getTime() - 6 * 60 * 1000).toISOString()
    );

    // Seed Zainab's submitted attempt on CS-401 awaiting manual grading of Question 4!
    const zainabLiveAttemptId = 'att-live-zainab-01';
    const zStart = new Date(now.getTime() - 40 * 60 * 1000).toISOString();
    const zSub = new Date(now.getTime() - 8 * 60 * 1000).toISOString();
    const zDeadline = new Date(now.getTime() + 5 * 60 * 1000).toISOString();
    const zReceipt = computeSubmissionReceiptHash({
      attemptId: zainabLiveAttemptId,
      candidateId: cand3Id,
      examId: examLiveId,
      submittedAt: zSub,
      confirmedAnswersCount: 4,
    });
    db.prepare(`
      INSERT INTO attempts (
        id, examination_id, candidate_id, status, started_at, deadline_at, submitted_at,
        submission_reason, receipt_hash, objective_score, written_score, total_score, max_possible_score,
        grading_status, last_heartbeat_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'submitted', ?, ?, ?, 'candidate_submit', ?, 6, 0, 6, 10, 'pending_manual', ?, ?, ?)
    `).run(zainabLiveAttemptId, examLiveId, cand3Id, zStart, zDeadline, zSub, zReceipt, zSub, zStart, zSub);

    const zSnaps: string[] = [];
    for (const q of liveQuestions) {
      const sid = crypto.randomUUID();
      zSnaps.push(sid);
      insertSnap.run(
        sid, zainabLiveAttemptId, q.id, q.display_order, q.category, q.topic, q.difficulty,
        q.question_type, q.prompt, q.options_json, q.correct_options_json, q.rubric, q.marks, q.negative_marks, q.partial_credit
      );
    }

    const insertGradedAnswer = db.prepare(`
      INSERT INTO attempt_answers (
        id, attempt_id, snapshot_id, selected_options_json, written_text, marked_for_review,
        client_seq, server_version, is_auto_graded, is_correct, awarded_marks, grader_feedback, graded_by, graded_at, saved_at
      ) VALUES (?, ?, ?, ?, ?, 0, 1, 1, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertGradedAnswer.run(crypto.randomUUID(), zainabLiveAttemptId, zSnaps[0], JSON.stringify(['opt_1']), '', 1, 1, 2, 'Correct selection.', null, zSub, zSub);
    insertGradedAnswer.run(crypto.randomUUID(), zainabLiveAttemptId, zSnaps[1], JSON.stringify(['opt_1', 'opt_2']), '', 1, 0, 2, 'Partial credit: 2/3 correct, 0 incorrect.', null, zSub, zSub);
    insertGradedAnswer.run(crypto.randomUUID(), zainabLiveAttemptId, zSnaps[2], JSON.stringify(['opt_2']), '', 1, 1, 2, 'Correct selection.', null, zSub, zSub);
    insertGradedAnswer.run(
      crypto.randomUUID(), zainabLiveAttemptId, zSnaps[3], '[]',
      'During a 90-second network outage, the interface must clearly display an Offline / Pending Sync status while saving draft responses locally. Once reconnected, queued mutations flush with idempotency keys so duplicate writes cannot happen. The server must keep the original deadline intact so outages cannot be exploited to gain extra examination time.',
      0, null, null, 'Pending manual examiner evaluation.', null, null, zSub
    );

    // 7. Seed completed & published attempts for SEC-302 so Candidate Results, Analytics, PDF Reports, and QR Verification work out-of-the-box!
    const doneQuestions = db.prepare(`
      SELECT q.*, eq.display_order FROM examination_questions eq
      JOIN questions q ON q.id = eq.question_id
      WHERE eq.examination_id = ? ORDER BY eq.display_order ASC
    `).all(examDoneId) as Array<any>;

    const completedFixtures = [
      {
        attemptId: 'att-done-ayesha-01',
        candidateId: cand1Id,
        candidateName: 'Ayesha Khan',
        q5Sel: ['opt_2'], q5Marks: 2, q5Ok: 1,
        q6Sel: ['opt_1', 'opt_2', 'opt_4'], q6Marks: 3, q6Ok: 1,
        q7Text: 'Automated flags frequently arise from legitimate system events such as OS notifications, brief router drops, or accessibility tools. Presenting telemetry neutrally with human examiner review ensures procedural fairness and auditability.',
        q7Marks: 4.5, q7Feedback: 'Thoughtful analysis covering both technical false positives and procedural fairness.',
        objScore: 5, writScore: 4.5, total: 9.5,
      },
      {
        attemptId: 'att-done-bilal-02',
        candidateId: cand2Id,
        candidateName: 'Bilal Ahmed',
        q5Sel: ['opt_2'], q5Marks: 2, q5Ok: 1,
        q6Sel: ['opt_1', 'opt_2'], q6Marks: 2, q6Ok: 0,
        q7Text: 'Network hiccups can disconnect a candidate temporarily without any dishonest intent, so examiners should review context before taking action.',
        q7Marks: 3.5, q7Feedback: 'Good core point; expand on assistive technology and audit logs.',
        objScore: 4, writScore: 3.5, total: 7.5,
      },
      {
        attemptId: 'att-done-zainab-03',
        candidateId: cand3Id,
        candidateName: 'Zainab Raza',
        q5Sel: ['opt_1'], q5Marks: 0, q5Ok: 0,
        q6Sel: [], q6Marks: 0, q6Ok: 0,
        q7Text: 'Neutral indicators reduce false accusations during technical interruptions.',
        q7Marks: 2.5, q7Feedback: 'Concise but needs stronger coverage of verification standards.',
        objScore: 0, writScore: 2.5, total: 2.5,
      },
    ];

    for (const fix of completedFixtures) {
      const subTime = new Date(now.getTime() - 50 * 3600 * 1000).toISOString();
      const recHash = computeSubmissionReceiptHash({
        attemptId: fix.attemptId,
        candidateId: fix.candidateId,
        examId: examDoneId,
        submittedAt: subTime,
        confirmedAnswersCount: 3,
      });

      db.prepare(`
        INSERT INTO attempts (
          id, examination_id, candidate_id, status, started_at, deadline_at, submitted_at,
          submission_reason, receipt_hash, objective_score, written_score, total_score, max_possible_score,
          grading_status, last_heartbeat_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'graded', ?, ?, ?, 'candidate_submit', ?, ?, ?, ?, 10, 'published', ?, ?, ?)
      `).run(
        fix.attemptId, examDoneId, fix.candidateId, doneStart, doneEnd, subTime,
        recHash, fix.objScore, fix.writScore, fix.total, subTime, doneStart, subTime
      );

      const snapIds: string[] = [];
      for (const q of doneQuestions) {
        const sid = crypto.randomUUID();
        snapIds.push(sid);
        insertSnap.run(
          sid, fix.attemptId, q.id, q.display_order, q.category, q.topic, q.difficulty,
          q.question_type, q.prompt, q.options_json, q.correct_options_json, q.rubric, q.marks, q.negative_marks, q.partial_credit
        );
      }

      insertGradedAnswer.run(crypto.randomUUID(), fix.attemptId, snapIds[0], JSON.stringify(fix.q5Sel), '', 1, fix.q5Ok, fix.q5Marks, fix.q5Ok ? 'Correct selection.' : 'Incorrect selection.', null, subTime, subTime);
      insertGradedAnswer.run(crypto.randomUUID(), fix.attemptId, snapIds[1], JSON.stringify(fix.q6Sel), '', 1, fix.q6Ok, fix.q6Marks, fix.q6Ok ? 'All correct options selected.' : 'Incomplete selection.', null, subTime, subTime);
      insertGradedAnswer.run(crypto.randomUUID(), fix.attemptId, snapIds[2], '[]', fix.q7Text, 0, fix.q7Marks >= 3.5 ? 1 : 0, fix.q7Marks, fix.q7Feedback, examinerId, subTime, subTime);
    }

    // Seed an initial verifiable report record for Ayesha's published SEC-302 attempt so public verification works immediately
    db.prepare(`
      INSERT INTO report_verifications (
        id, verification_code, report_type, examination_id, attempt_id, issued_by,
        masked_subject, exam_title, exam_code, score_summary, outcome_label, issued_at
      ) VALUES (?, ?, 'candidate_result', ?, 'att-done-ayesha-01', ?, 'A***** K*** (CS-2026-014)', ?, 'SEC-302-FALL26', '9.5 / 10 (95%)', 'Passed', ?)
    `).run(
      crypto.randomUUID(),
      'NGR-2026-A7F3-9C12',
      examDoneId,
      examinerId,
      'Information Security & Academic Integrity Systems',
      new Date(now.getTime() - 20 * 3600 * 1000).toISOString()
    );

    // Seed initial audit logs
    const insertAudit = db.prepare(`
      INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertAudit.run(crypto.randomUUID(), adminId, 'administrator', 'PLATFORM_INITIALIZED', 'system', 'nigran360', JSON.stringify({ seed: 'synthetic_demo' }), isoNow);
    insertAudit.run(crypto.randomUUID(), examinerId, 'examiner', 'EXAM_PUBLISHED', 'examination', examLiveId, JSON.stringify({ code: 'CS-401-FALL26' }), isoNow);
    insertAudit.run(crypto.randomUUID(), examinerId, 'examiner', 'RESULTS_PUBLISHED', 'examination', examDoneId, JSON.stringify({ code: 'SEC-302-FALL26', graded_attempts: 3 }), isoNow);
  });

  tx();
}

export { generateVerificationCode };
