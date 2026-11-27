import express from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import type Database from 'better-sqlite3';
import {
  type AuthedRequest,
  createAuthMiddleware,
  requireRole,
  hashPassword,
  verifyPassword,
  createSession,
  revokeSession,
  setSessionCookie,
  clearSessionCookie,
  logAudit,
  computeSubmissionReceiptHash,
} from './security';
import {
  gradeObjectiveQuestion,
  validateWrittenMark,
  computeRemainingSeconds,
  isAttemptExpired,
  validateExamTransition,
  evaluatePrePublicationChecklist,
  validateBulkImport,
  computeQuestionAnalytics,
  roundScore,
  type SnapshotQuestion,
  type ExamStatus,
} from './engine';
import {
  generateCandidateReportPdf,
  generateExamSummaryReportPdf,
  generateQrDataUrl,
  getOrCreateAttemptVerification,
} from './reports';
import { getSeedPassword } from './db';

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getPublicBaseUrl(req: express.Request): string {
  const configured = process.env.APP_PUBLIC_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

/**
 * Authoritatively finalizes an attempt (candidate submit OR server deadline expiry).
 * Idempotent: returns existing receipt if already finalized.
 */
function finalizeAttemptInternal(
  db: Database.Database,
  attemptId: string,
  reason: 'candidate_submit' | 'deadline_expired',
  idempotencyKey?: string
): any {
  const tx = db.transaction(() => {
    const attempt = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(attemptId) as any;
    if (!attempt) throw new Error('ATTEMPT_NOT_FOUND');

    // Already finalized -> idempotent return
    if (attempt.status !== 'in_progress') {
      return {
        alreadyFinalized: true,
        attempt,
        receipt: {
          attempt_id: attempt.id,
          receipt_hash: attempt.receipt_hash,
          submitted_at: attempt.submitted_at,
          status: attempt.status,
          submission_reason: attempt.submission_reason,
          objective_score: attempt.objective_score,
          grading_status: attempt.grading_status,
        },
      };
    }

    const snapshots = db
      .prepare(`SELECT * FROM attempt_question_snapshots WHERE attempt_id = ? ORDER BY display_order ASC`)
      .all(attemptId) as Array<any>;
    const answers = db
      .prepare(`SELECT * FROM attempt_answers WHERE attempt_id = ?`)
      .all(attemptId) as Array<any>;
    const answerBySnap = new Map<string, any>();
    for (const a of answers) answerBySnap.set(a.snapshot_id, a);

    let objectiveScore = 0;
    let hasWrittenQuestions = false;
    const nowIso = new Date().toISOString();

    const updateAnswerGrade = db.prepare(`
      UPDATE attempt_answers
      SET is_auto_graded = ?, is_correct = ?, awarded_marks = ?, grader_feedback = ?, graded_at = ?
      WHERE id = ?
    `);
    const insertUnanswered = db.prepare(`
      INSERT INTO attempt_answers (
        id, attempt_id, snapshot_id, selected_options_json, written_text, marked_for_review,
        client_seq, server_version, is_auto_graded, is_correct, awarded_marks, grader_feedback, graded_at, saved_at
      ) VALUES (?, ?, ?, '[]', '', 0, 0, 1, ?, ?, ?, ?, ?, ?)
    `);

    for (const snap of snapshots) {
      const snapModel: SnapshotQuestion = {
        id: snap.id,
        question_id: snap.question_id,
        question_type: snap.question_type,
        prompt: snap.prompt,
        options: JSON.parse(snap.options_json || '[]'),
        correct_option_ids: JSON.parse(snap.correct_options_json || '[]'),
        marks: snap.marks,
        negative_marks: snap.negative_marks,
        partial_credit: Boolean(snap.partial_credit),
      };

      const existingAns = answerBySnap.get(snap.id);
      if (snap.question_type === 'written') {
        hasWrittenQuestions = true;
        if (!existingAns) {
          insertUnanswered.run(
            crypto.randomUUID(), attemptId, snap.id, 0, null, null, 'No written response submitted.', null, nowIso
          );
        }
        continue;
      }

      const selectedIds: string[] = existingAns ? JSON.parse(existingAns.selected_options_json || '[]') : [];
      const grade = gradeObjectiveQuestion(snapModel, { selected_option_ids: selectedIds });
      objectiveScore += grade.awarded_marks ?? 0;

      if (existingAns) {
        updateAnswerGrade.run(
          1,
          grade.is_correct ? 1 : 0,
          grade.awarded_marks,
          grade.feedback,
          nowIso,
          existingAns.id
        );
      } else {
        insertUnanswered.run(
          crypto.randomUUID(),
          attemptId,
          snap.id,
          1,
          0,
          0,
          grade.feedback,
          nowIso,
          nowIso
        );
      }
    }

    objectiveScore = roundScore(Math.max(0, objectiveScore));
    const finalStatus = reason === 'deadline_expired' ? 'auto_finalized' : hasWrittenQuestions ? 'submitted' : 'graded';
    const gradingStatus = hasWrittenQuestions ? 'pending_manual' : 'graded';
    const receiptHash = computeSubmissionReceiptHash({
      attemptId,
      candidateId: attempt.candidate_id,
      examId: attempt.examination_id,
      submittedAt: nowIso,
      confirmedAnswersCount: answers.length,
    });

    db.prepare(`
      UPDATE attempts
      SET status = ?, submitted_at = ?, submission_reason = ?, submission_idempotency_key = COALESCE(?, submission_idempotency_key),
          receipt_hash = ?, objective_score = ?, written_score = 0, total_score = ?, grading_status = ?, updated_at = ?
      WHERE id = ?
    `).run(
      finalStatus, nowIso, reason, idempotencyKey ?? null, receiptHash, objectiveScore, objectiveScore, gradingStatus, nowIso, attemptId
    );

    db.prepare(`
      INSERT INTO monitoring_events (
        id, attempt_id, examination_id, candidate_id, event_type, severity, summary, metadata_json, review_status, created_at
      ) VALUES (?, ?, ?, ?, ?, 'info', ?, ?, 'acknowledged', ?)
    `).run(
      crypto.randomUUID(),
      attemptId,
      attempt.examination_id,
      attempt.candidate_id,
      reason === 'deadline_expired' ? 'attempt_auto_finalized' : 'attempt_submitted',
      reason === 'deadline_expired'
        ? 'Examination deadline reached; attempt finalized automatically on server.'
        : 'Candidate submitted examination cleanly.',
      JSON.stringify({ receipt_hash: receiptHash, confirmed_answers: answers.length }),
      nowIso
    );

    const updated = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(attemptId) as any;
    return {
      alreadyFinalized: false,
      attempt: updated,
      receipt: {
        attempt_id: updated.id,
        receipt_hash: updated.receipt_hash,
        submitted_at: updated.submitted_at,
        status: updated.status,
        submission_reason: updated.submission_reason,
        objective_score: updated.objective_score,
        grading_status: updated.grading_status,
      },
    };
  });

  return tx();
}

function assertExaminerOwnsExamOrAdmin(
  db: Database.Database,
  user: { id: string; role: string },
  examId: string
): any | null {
  const exam = db.prepare(`SELECT * FROM examinations WHERE id = ?`).get(examId) as any;
  if (!exam) return null;
  if (user.role === 'administrator') return exam;
  if (user.role === 'examiner' && exam.created_by === user.id) return exam;
  return 'FORBIDDEN';
}

export function createApp(db: Database.Database): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  const requireAuth = createAuthMiddleware(db);

  // Health Check
  app.get('/api/health', (_req, res) => {
    const dbCheck = db.prepare(`SELECT 1 AS ok`).get() as { ok: number };
    res.json({
      status: 'healthy',
      service: 'nigran-360',
      database: dbCheck.ok === 1 ? 'connected' : 'error',
      server_time: new Date().toISOString(),
    });
  });

  // ---------------------------------------------------------------------------
  // AUTHENTICATION (Req 3.1)
  // ---------------------------------------------------------------------------
  app.post('/api/auth/login', (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid email and password are required.' });
      return;
    }

    const user = db
      .prepare(`SELECT * FROM users WHERE email = ?`)
      .get(parsed.data.email.trim().toLowerCase()) as any;

    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
      return;
    }
    if (!user.is_active) {
      res.status(403).json({ error: 'ACCOUNT_DISABLED', message: 'Account is deactivated. Contact an administrator.' });
      return;
    }

    const session = createSession(db, user.id, req.headers['user-agent'], req.ip);
    setSessionCookie(req, res, session.rawToken);
    logAudit(db, {
      actorId: user.id,
      actorRole: user.role,
      action: 'USER_LOGIN',
      entityType: 'user',
      entityId: user.id,
    });

    res.json({
      token: session.rawToken,
      expires_at: session.expiresAt,
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        department: user.department,
        roll_number: user.roll_number,
      },
    });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    if (req.sessionTokenHash) {
      revokeSession(db, req.sessionTokenHash);
    }
    clearSessionCookie(req, res);
    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'USER_LOGOUT',
      entityType: 'user',
      entityId: req.user!.id,
    });
    res.json({ success: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const prefs = db
      .prepare(`SELECT font_scale, surface_theme, navigator_position, line_spacing FROM workspace_preferences WHERE user_id = ?`)
      .get(req.user!.id);
    res.json({
      user: req.user,
      preferences: prefs ?? {
        font_scale: 'standard',
        surface_theme: 'warm_paper',
        navigator_position: 'right',
        line_spacing: 'comfortable',
      },
      server_time: new Date().toISOString(),
    });
  });

  // Clean session probe for initial SPA boot (avoids noisy 401 console error on public landing page)
  app.get('/api/auth/session', (req, res) => {
    const authHeader = req.headers.authorization;
    let rawToken: string | null = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      rawToken = authHeader.slice(7).trim();
    } else if (req.headers.cookie) {
      for (const part of req.headers.cookie.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        if (part.slice(0, idx).trim() === 'nigran360_session') {
          rawToken = decodeURIComponent(part.slice(idx + 1).trim());
        }
      }
    }
    if (!rawToken) {
      res.json({ authenticated: false, user: null, server_time: new Date().toISOString() });
      return;
    }
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const row = db
      .prepare(`
        SELECT u.id, u.email, u.full_name, u.role, u.department, u.roll_number, u.is_active,
               s.expires_at, s.revoked_at
        FROM user_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?
      `)
      .get(tokenHash) as any;

    if (!row || row.revoked_at || !row.is_active || new Date(row.expires_at).getTime() <= Date.now()) {
      res.json({ authenticated: false, user: null, server_time: new Date().toISOString() });
      return;
    }

    const prefs = db
      .prepare(`SELECT font_scale, surface_theme, navigator_position, line_spacing FROM workspace_preferences WHERE user_id = ?`)
      .get(row.id);

    res.json({
      authenticated: true,
      user: {
        id: row.id,
        email: row.email,
        full_name: row.full_name,
        role: row.role,
        department: row.department,
        roll_number: row.roll_number,
        is_active: row.is_active,
      },
      preferences: prefs ?? {
        font_scale: 'standard',
        surface_theme: 'warm_paper',
        navigator_position: 'right',
        line_spacing: 'comfortable',
      },
      server_time: new Date().toISOString(),
    });
  });

  // Public privacy-safe report verification (Req 4.6)
  app.get('/api/verify/:code', async (req, res) => {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!code || code.length < 6) {
      res.status(400).json({ error: 'INVALID_CODE', message: 'Provide a valid verification identifier.' });
      return;
    }

    const record = db
      .prepare(`SELECT * FROM report_verifications WHERE verification_code = ?`)
      .get(code) as any;

    if (!record) {
      res.status(404).json({
        verified: false,
        error: 'REPORT_NOT_FOUND',
        message: 'No official Nigran 360 report matches this verification code.',
      });
      return;
    }

    const verifyUrl = `${getPublicBaseUrl(req)}/?verify=${encodeURIComponent(record.verification_code)}`;
    const qrDataUrl = await generateQrDataUrl(verifyUrl);

    // Privacy-safe response: NEVER exposes email, phone, full PII, or answer sheets
    res.json({
      verified: true,
      verification_code: record.verification_code,
      report_type: record.report_type,
      masked_subject: record.masked_subject,
      exam_title: record.exam_title,
      exam_code: record.exam_code,
      score_summary: record.score_summary,
      outcome_label: record.outcome_label,
      issued_at: record.issued_at,
      qr_data_url: qrDataUrl,
    });
  });

  // ---------------------------------------------------------------------------
  // ADMINISTRATOR ROUTES (Req 3.1 & Section 12)
  // ---------------------------------------------------------------------------
  app.get('/api/admin/overview', requireAuth, requireRole('administrator'), (_req, res) => {
    const counts = {
      total_users: (db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as any).c,
      administrators: (db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'administrator'`).get() as any).c,
      examiners: (db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'examiner'`).get() as any).c,
      candidates: (db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'candidate'`).get() as any).c,
      total_exams: (db.prepare(`SELECT COUNT(*) AS c FROM examinations`).get() as any).c,
      ongoing_exams: (db.prepare(`SELECT COUNT(*) AS c FROM examinations WHERE status = 'ongoing'`).get() as any).c,
      total_questions: (db.prepare(`SELECT COUNT(*) AS c FROM questions`).get() as any).c,
      active_attempts: (db.prepare(`SELECT COUNT(*) AS c FROM attempts WHERE status = 'in_progress'`).get() as any).c,
      submitted_attempts: (db.prepare(`SELECT COUNT(*) AS c FROM attempts WHERE status != 'in_progress'`).get() as any).c,
      verified_reports: (db.prepare(`SELECT COUNT(*) AS c FROM report_verifications`).get() as any).c,
    };

    const recentAudit = db
      .prepare(`
        SELECT a.*, u.full_name AS actor_name, u.email AS actor_email
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.actor_id
        ORDER BY a.created_at DESC
        LIMIT 30
      `)
      .all();

    const settings = db.prepare(`SELECT key, value, updated_at FROM platform_settings ORDER BY key ASC`).all();

    const exams = db
      .prepare(`
        SELECT e.*, u.full_name AS examiner_name,
               (SELECT COUNT(*) FROM enrollments en WHERE en.examination_id = e.id) AS enrolled_count,
               (SELECT COUNT(*) FROM attempts at WHERE at.examination_id = e.id) AS attempt_count
        FROM examinations e
        JOIN users u ON u.id = e.created_by
        ORDER BY e.created_at DESC
      `)
      .all();

    res.json({ counts, recent_audit: recentAudit, settings, examinations: exams });
  });

  app.get('/api/admin/users', requireAuth, requireRole('administrator', 'examiner'), (req: AuthedRequest, res) => {
    // Examiners may list candidates for enrollment; Administrators see all roles
    const roleFilter = req.query.role ? String(req.query.role) : null;
    if (req.user!.role === 'examiner') {
      const candidates = db
        .prepare(`
          SELECT id, email, full_name, role, department, roll_number, is_active, created_at
          FROM users WHERE role = 'candidate' ORDER BY full_name ASC
        `)
        .all();
      res.json({ users: candidates });
      return;
    }

    const users = roleFilter
      ? db
          .prepare(`SELECT id, email, full_name, role, department, roll_number, is_active, created_at FROM users WHERE role = ? ORDER BY created_at DESC`)
          .all(roleFilter)
      : db
          .prepare(`SELECT id, email, full_name, role, department, roll_number, is_active, created_at FROM users ORDER BY created_at DESC`)
          .all();
    res.json({ users });
  });

  app.post('/api/admin/users', requireAuth, requireRole('administrator'), (req: AuthedRequest, res) => {
    const schema = z.object({
      email: z.string().email(),
      full_name: z.string().min(2).max(120),
      role: z.enum(['administrator', 'examiner', 'candidate']),
      password: z.string().min(8).max(100),
      department: z.string().max(100).optional(),
      roll_number: z.string().max(40).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Invalid user payload.' });
      return;
    }

    const email = parsed.data.email.trim().toLowerCase();
    const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email);
    if (existing) {
      res.status(409).json({ error: 'DUPLICATE_EMAIL', message: 'A user with this email already exists.' });
      return;
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const rollNum = parsed.data.roll_number?.trim() || null;

    try {
      db.prepare(`
        INSERT INTO users (id, email, password_hash, full_name, role, department, roll_number, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        id,
        email,
        hashPassword(parsed.data.password),
        parsed.data.full_name.trim(),
        parsed.data.role,
        parsed.data.department?.trim() || null,
        rollNum,
        nowIso,
        nowIso
      );
    } catch (err: any) {
      res.status(409).json({ error: 'CONSTRAINT_ERROR', message: 'Email or roll number already in use.' });
      return;
    }

    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'USER_CREATED',
      entityType: 'user',
      entityId: id,
      metadata: { email, role: parsed.data.role },
    });

    const created = db
      .prepare(`SELECT id, email, full_name, role, department, roll_number, is_active, created_at FROM users WHERE id = ?`)
      .get(id);
    res.status(201).json({ user: created });
  });

  app.patch('/api/admin/users/:id', requireAuth, requireRole('administrator'), (req: AuthedRequest, res) => {
    const schema = z.object({
      role: z.enum(['administrator', 'examiner', 'candidate']).optional(),
      is_active: z.boolean().optional(),
      department: z.string().max(100).optional(),
      full_name: z.string().min(2).max(120).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid update data.' });
      return;
    }

    const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.params.id) as any;
    if (!target) {
      res.status(404).json({ error: 'USER_NOT_FOUND', message: 'User not found.' });
      return;
    }
    if (target.id === req.user!.id && parsed.data.is_active === false) {
      res.status(400).json({ error: 'SELF_DEACTIVATE_BLOCKED', message: 'Administrators cannot deactivate their own active account.' });
      return;
    }

    const nextRole = parsed.data.role ?? target.role;
    const nextActive = parsed.data.is_active !== undefined ? (parsed.data.is_active ? 1 : 0) : target.is_active;
    const nextDept = parsed.data.department !== undefined ? parsed.data.department : target.department;
    const nextName = parsed.data.full_name ?? target.full_name;

    db.prepare(`
      UPDATE users SET role = ?, is_active = ?, department = ?, full_name = ?, updated_at = ?
      WHERE id = ?
    `).run(nextRole, nextActive, nextDept, nextName, new Date().toISOString(), target.id);

    if (nextActive === 0) {
      db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`).run(new Date().toISOString(), target.id);
    }

    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'USER_UPDATED',
      entityType: 'user',
      entityId: target.id,
      metadata: { role: nextRole, is_active: Boolean(nextActive) },
    });

    const updated = db
      .prepare(`SELECT id, email, full_name, role, department, roll_number, is_active, created_at FROM users WHERE id = ?`)
      .get(target.id);
    res.json({ user: updated });
  });

  app.put('/api/admin/settings', requireAuth, requireRole('administrator'), (req: AuthedRequest, res) => {
    const schema = z.record(z.string(), z.string().max(500));
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid settings map.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    const tx = db.transaction(() => {
      for (const [k, v] of Object.entries(parsed.data)) {
        upsert.run(k, v, nowIso);
      }
    });
    tx();
    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'SETTINGS_UPDATED',
      entityType: 'platform_settings',
      metadata: { keys: Object.keys(parsed.data) },
    });
    res.json({ settings: db.prepare(`SELECT key, value, updated_at FROM platform_settings ORDER BY key ASC`).all() });
  });

  // ---------------------------------------------------------------------------
  // QUESTION BANK (Req 3.3)
  // ---------------------------------------------------------------------------
  app.get('/api/questions', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const category = req.query.category ? String(req.query.category) : null;
    const difficulty = req.query.difficulty ? String(req.query.difficulty) : null;
    const type = req.query.type ? String(req.query.type) : null;

    let sql = `SELECT * FROM questions WHERE 1=1`;
    const params: unknown[] = [];

    if (req.user!.role === 'examiner') {
      sql += ` AND created_by = ?`;
      params.push(req.user!.id);
    }
    if (category) {
      sql += ` AND category = ?`;
      params.push(category);
    }
    if (difficulty) {
      sql += ` AND difficulty = ?`;
      params.push(difficulty);
    }
    if (type) {
      sql += ` AND question_type = ?`;
      params.push(type);
    }
    sql += ` ORDER BY created_at DESC`;

    const rows = db.prepare(sql).all(...params) as Array<any>;
    res.json({
      questions: rows.map((q) => ({
        ...q,
        options: JSON.parse(q.options_json || '[]'),
        correct_option_ids: JSON.parse(q.correct_options_json || '[]'),
        partial_credit: Boolean(q.partial_credit),
      })),
    });
  });

  app.post('/api/questions', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const schema = z.object({
      category: z.string().min(2).max(80),
      topic: z.string().min(2).max(80),
      difficulty: z.enum(['easy', 'medium', 'hard']),
      question_type: z.enum(['single_mcq', 'multi_select', 'written']),
      prompt: z.string().min(8).max(2000),
      options: z.array(z.object({ id: z.string().min(1), label: z.string().min(1) })).default([]),
      correct_option_ids: z.array(z.string()).default([]),
      rubric: z.string().max(1500).default(''),
      marks: z.number().positive().max(100),
      negative_marks: z.number().min(0).max(50).default(0),
      partial_credit: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Invalid question.' });
      return;
    }

    const d = parsed.data;
    if (d.question_type !== 'written') {
      if (d.options.length < 2) {
        res.status(400).json({ error: 'OPTIONS_REQUIRED', message: 'Objective questions require at least 2 options.' });
        return;
      }
      const validIds = new Set(d.options.map((o) => o.id));
      if (d.correct_option_ids.length === 0 || !d.correct_option_ids.every((id) => validIds.has(id))) {
        res.status(400).json({ error: 'CORRECT_OPTION_REQUIRED', message: 'Select at least one valid correct option.' });
        return;
      }
      if (d.question_type === 'single_mcq' && d.correct_option_ids.length > 1) {
        res.status(400).json({ error: 'SINGLE_MCQ_LIMIT', message: 'Single-answer MCQ allows only one correct option.' });
        return;
      }
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO questions (
        id, created_by, category, topic, difficulty, question_type, prompt,
        options_json, correct_options_json, rubric, marks, negative_marks, partial_credit, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, req.user!.id, d.category.trim(), d.topic.trim(), d.difficulty, d.question_type, d.prompt.trim(),
      JSON.stringify(d.options), JSON.stringify(d.correct_option_ids), d.rubric.trim(),
      d.marks, d.negative_marks, d.partial_credit ? 1 : 0, nowIso, nowIso
    );

    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'QUESTION_CREATED',
      entityType: 'question',
      entityId: id,
      metadata: { category: d.category, type: d.question_type },
    });

    const created = db.prepare(`SELECT * FROM questions WHERE id = ?`).get(id) as any;
    res.status(201).json({
      question: {
        ...created,
        options: JSON.parse(created.options_json),
        correct_option_ids: JSON.parse(created.correct_options_json),
        partial_credit: Boolean(created.partial_credit),
      },
    });
  });

  app.put('/api/questions/:id', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const existing = db.prepare(`SELECT * FROM questions WHERE id = ?`).get(req.params.id) as any;
    if (!existing) {
      res.status(404).json({ error: 'QUESTION_NOT_FOUND', message: 'Question not found.' });
      return;
    }
    if (req.user!.role === 'examiner' && existing.created_by !== req.user!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only edit questions you authored.' });
      return;
    }

    const schema = z.object({
      category: z.string().min(2).max(80),
      topic: z.string().min(2).max(80),
      difficulty: z.enum(['easy', 'medium', 'hard']),
      prompt: z.string().min(8).max(2000),
      options: z.array(z.object({ id: z.string().min(1), label: z.string().min(1) })).default([]),
      correct_option_ids: z.array(z.string()).default([]),
      rubric: z.string().max(1500).default(''),
      marks: z.number().positive().max(100),
      negative_marks: z.number().min(0).max(50).default(0),
      partial_credit: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Invalid update.' });
      return;
    }
    const d = parsed.data;
    // Note: updating question bank NEVER mutates attempt_question_snapshots of active/past attempts!
    db.prepare(`
      UPDATE questions
      SET category = ?, topic = ?, difficulty = ?, prompt = ?, options_json = ?,
          correct_options_json = ?, rubric = ?, marks = ?, negative_marks = ?, partial_credit = ?, updated_at = ?
      WHERE id = ?
    `).run(
      d.category.trim(), d.topic.trim(), d.difficulty, d.prompt.trim(),
      JSON.stringify(d.options), JSON.stringify(d.correct_option_ids), d.rubric.trim(),
      d.marks, d.negative_marks, d.partial_credit ? 1 : 0, new Date().toISOString(), existing.id
    );

    const updated = db.prepare(`SELECT * FROM questions WHERE id = ?`).get(existing.id) as any;
    res.json({
      question: {
        ...updated,
        options: JSON.parse(updated.options_json),
        correct_option_ids: JSON.parse(updated.correct_options_json),
        partial_credit: Boolean(updated.partial_credit),
      },
    });
  });

  // ---------------------------------------------------------------------------
  // EXAMINATIONS & LIFECYCLE (Req 3.2 & 3.4)
  // ---------------------------------------------------------------------------
  app.get('/api/exams', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const sql =
      req.user!.role === 'administrator'
        ? `
          SELECT e.*, u.full_name AS examiner_name,
                 (SELECT COUNT(*) FROM examination_questions eq WHERE eq.examination_id = e.id) AS question_count,
                 (SELECT COALESCE(SUM(q.marks), 0) FROM examination_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.examination_id = e.id) AS assigned_marks,
                 (SELECT COUNT(*) FROM enrollments en WHERE en.examination_id = e.id) AS enrolled_count,
                 (SELECT COUNT(*) FROM attempts at WHERE at.examination_id = e.id AND at.status = 'in_progress') AS active_attempt_count,
                 (SELECT COUNT(*) FROM attempts at WHERE at.examination_id = e.id AND at.status != 'in_progress') AS submitted_count,
                 (SELECT COUNT(*) FROM attempts at WHERE at.examination_id = e.id AND at.grading_status = 'pending_manual') AS pending_grading_count
          FROM examinations e
          JOIN users u ON u.id = e.created_by
          ORDER BY e.created_at DESC
        `
        : `
          SELECT e.*, u.full_name AS examiner_name,
                 (SELECT COUNT(*) FROM examination_questions eq WHERE eq.examination_id = e.id) AS question_count,
                 (SELECT COALESCE(SUM(q.marks), 0) FROM examination_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.examination_id = e.id) AS assigned_marks,
                 (SELECT COUNT(*) FROM enrollments en WHERE en.examination_id = e.id) AS enrolled_count,
                 (SELECT COUNT(*) FROM attempts at WHERE at.examination_id = e.id AND at.status = 'in_progress') AS active_attempt_count,
                 (SELECT COUNT(*) FROM attempts at WHERE at.examination_id = e.id AND at.status != 'in_progress') AS submitted_count,
                 (SELECT COUNT(*) FROM attempts at WHERE at.examination_id = e.id AND at.grading_status = 'pending_manual') AS pending_grading_count
          FROM examinations e
          JOIN users u ON u.id = e.created_by
          WHERE e.created_by = ?
          ORDER BY e.created_at DESC
        `;

    const exams =
      req.user!.role === 'administrator' ? db.prepare(sql).all() : db.prepare(sql).all(req.user!.id);
    res.json({ examinations: exams });
  });

  app.post('/api/exams', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const schema = z.object({
      code: z.string().min(3).max(40),
      title: z.string().min(3).max(160),
      description: z.string().max(1000).default(''),
      instructions: z.string().min(10).max(3000),
      start_window: z.string(),
      end_window: z.string(),
      duration_minutes: z.number().int().min(5).max(360),
      total_marks: z.number().positive().max(1000),
      passing_marks: z.number().min(0).max(1000),
      shuffle_questions: z.boolean().default(true),
      shuffle_options: z.boolean().default(true),
      allow_review: z.boolean().default(true),
      question_ids: z.array(z.string()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Invalid exam configuration.' });
      return;
    }

    const d = parsed.data;
    if (d.passing_marks > d.total_marks) {
      res.status(400).json({ error: 'INVALID_MARKS', message: 'Passing marks cannot exceed total marks.' });
      return;
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    try {
      const tx = db.transaction(() => {
        db.prepare(`
          INSERT INTO examinations (
            id, code, title, description, instructions, created_by, status,
            start_window, end_window, duration_minutes, total_marks, passing_marks,
            shuffle_questions, shuffle_options, allow_review, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id, d.code.trim().toUpperCase(), d.title.trim(), d.description.trim(), d.instructions.trim(),
          req.user!.id, d.start_window, d.end_window, d.duration_minutes, d.total_marks, d.passing_marks,
          d.shuffle_questions ? 1 : 0, d.shuffle_options ? 1 : 0, d.allow_review ? 1 : 0, nowIso, nowIso
        );

        const assign = db.prepare(`
          INSERT INTO examination_questions (id, examination_id, question_id, display_order) VALUES (?, ?, ?, ?)
        `);
        d.question_ids.forEach((qid, idx) => {
          assign.run(crypto.randomUUID(), id, qid, idx + 1);
        });
      });
      tx();
    } catch (err: any) {
      res.status(409).json({ error: 'DUPLICATE_CODE', message: 'An examination with this code already exists.' });
      return;
    }

    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'EXAM_CREATED',
      entityType: 'examination',
      entityId: id,
      metadata: { code: d.code, title: d.title },
    });

    const exam = db.prepare(`SELECT * FROM examinations WHERE id = ?`).get(id);
    res.status(201).json({ examination: exam });
  });

  app.get('/api/exams/:id', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You do not have access to this examination.' });
      return;
    }

    const questions = db
      .prepare(`
        SELECT q.*, eq.display_order, eq.marks_override
        FROM examination_questions eq
        JOIN questions q ON q.id = eq.question_id
        WHERE eq.examination_id = ?
        ORDER BY eq.display_order ASC
      `)
      .all(exam.id) as Array<any>;

    const enrollments = db
      .prepare(`
        SELECT en.*, u.full_name, u.email, u.roll_number, u.department,
               (SELECT a.status FROM attempts a WHERE a.examination_id = en.examination_id AND a.candidate_id = en.candidate_id LIMIT 1) AS attempt_status
        FROM enrollments en
        JOIN users u ON u.id = en.candidate_id
        WHERE en.examination_id = ?
        ORDER BY u.full_name ASC
      `)
      .all(exam.id);

    const assignedMarksSum = questions.reduce((sum, q) => sum + Number(q.marks_override ?? q.marks), 0);
    const checklist = evaluatePrePublicationChecklist({
      title: exam.title,
      instructions: exam.instructions,
      durationMinutes: exam.duration_minutes,
      startWindow: exam.start_window,
      endWindow: exam.end_window,
      totalMarks: exam.total_marks,
      passingMarks: exam.passing_marks,
      assignedQuestionMarksSum: assignedMarksSum,
      assignedQuestionCount: questions.length,
      enrolledCount: enrollments.length,
    });

    res.json({
      examination: exam,
      questions: questions.map((q) => ({
        ...q,
        options: JSON.parse(q.options_json || '[]'),
        correct_option_ids: JSON.parse(q.correct_options_json || '[]'),
        partial_credit: Boolean(q.partial_credit),
      })),
      enrollments,
      pre_publication_review: checklist,
    });
  });

  app.put('/api/exams/:id/questions', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }
    if (exam.status === 'ongoing' || exam.status === 'completed') {
      res.status(409).json({
        error: 'EXAM_LOCKED',
        message: 'Cannot modify assigned questions after an examination is ongoing or completed.',
      });
      return;
    }

    const schema = z.object({ question_ids: z.array(z.string()) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide question_ids array.' });
      return;
    }

    const tx = db.transaction(() => {
      db.prepare(`DELETE FROM examination_questions WHERE examination_id = ?`).run(exam.id);
      const insert = db.prepare(`
        INSERT INTO examination_questions (id, examination_id, question_id, display_order) VALUES (?, ?, ?, ?)
      `);
      let sum = 0;
      parsed.data.question_ids.forEach((qid, idx) => {
        const q = db.prepare(`SELECT marks FROM questions WHERE id = ?`).get(qid) as { marks: number } | undefined;
        if (q) {
          sum += q.marks;
          insert.run(crypto.randomUUID(), exam.id, qid, idx + 1);
        }
      });
      if (sum > 0) {
        db.prepare(`UPDATE examinations SET total_marks = ?, updated_at = ? WHERE id = ?`).run(sum, new Date().toISOString(), exam.id);
      }
    });
    tx();
    res.json({ success: true });
  });

  app.post('/api/exams/:id/transition', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const schema = z.object({ status: z.enum(['draft', 'published', 'ongoing', 'completed']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid status.' });
      return;
    }

    const check = validateExamTransition(exam.status as ExamStatus, parsed.data.status);
    if (!check.valid) {
      res.status(409).json({ error: 'INVALID_TRANSITION', message: check.reason });
      return;
    }

    if (parsed.data.status === 'published' || parsed.data.status === 'ongoing') {
      const qs = db
        .prepare(`SELECT q.marks, eq.marks_override FROM examination_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.examination_id = ?`)
        .all(exam.id) as Array<any>;
      const enrolled = (db.prepare(`SELECT COUNT(*) AS c FROM enrollments WHERE examination_id = ?`).get(exam.id) as any).c;
      const review = evaluatePrePublicationChecklist({
        title: exam.title,
        instructions: exam.instructions,
        durationMinutes: exam.duration_minutes,
        startWindow: exam.start_window,
        endWindow: exam.end_window,
        totalMarks: exam.total_marks,
        passingMarks: exam.passing_marks,
        assignedQuestionMarksSum: qs.reduce((s, q) => s + Number(q.marks_override ?? q.marks), 0),
        assignedQuestionCount: qs.length,
        enrolledCount: enrolled,
      });
      if (!review.readyToPublish) {
        res.status(400).json({
          error: 'PRE_PUBLICATION_FAILED',
          message: 'Complete all blocking pre-publication checks before publishing.',
          checks: review.checks,
        });
        return;
      }
    }

    db.prepare(`UPDATE examinations SET status = ?, updated_at = ? WHERE id = ?`).run(
      parsed.data.status, new Date().toISOString(), exam.id
    );
    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'EXAM_STATUS_CHANGED',
      entityType: 'examination',
      entityId: exam.id,
      metadata: { from: exam.status, to: parsed.data.status },
    });

    res.json({ examination: db.prepare(`SELECT * FROM examinations WHERE id = ?`).get(exam.id) });
  });

  app.post('/api/exams/:id/enroll', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const schema = z.object({
      candidate_ids: z.array(z.string().min(1)).min(1),
      eligible: z.boolean().default(true),
      notes: z.string().max(300).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide at least one candidate ID.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO enrollments (id, examination_id, candidate_id, eligible, enrolled_by, notes, enrolled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(examination_id, candidate_id) DO UPDATE SET eligible = excluded.eligible, notes = excluded.notes
    `);

    let enrolledCount = 0;
    const tx = db.transaction(() => {
      for (const cid of parsed.data.candidate_ids) {
        const cand = db.prepare(`SELECT id FROM users WHERE id = ? AND role = 'candidate'`).get(cid);
        if (cand) {
          upsert.run(crypto.randomUUID(), exam.id, cid, parsed.data.eligible ? 1 : 0, req.user!.id, parsed.data.notes, nowIso);
          enrolledCount += 1;
        }
      }
    });
    tx();

    res.json({ enrolled_count: enrolledCount });
  });

  // ---------------------------------------------------------------------------
  // CANDIDATE DASHBOARD & FAILURE-RESILIENT EXAMINATION ENGINE (Req 3.4, 3.5, 4.1, 4.7, 4.8, 5.3)
  // ---------------------------------------------------------------------------
  app.get('/api/candidate/dashboard', requireAuth, requireRole('candidate'), (req: AuthedRequest, res) => {
    const candidateId = req.user!.id;
    const nowMs = Date.now();

    const rows = db
      .prepare(`
        SELECT e.id, e.code, e.title, e.description, e.instructions, e.status,
               e.start_window, e.end_window, e.duration_minutes, e.total_marks, e.passing_marks,
               e.allow_review, e.results_published, e.results_published_at,
               en.eligible, en.notes AS enrollment_notes,
               (SELECT COUNT(*) FROM examination_questions eq WHERE eq.examination_id = e.id) AS question_count,
               a.id AS attempt_id, a.status AS attempt_status, a.started_at, a.deadline_at,
               a.submitted_at, a.receipt_hash, a.grading_status,
               CASE WHEN e.results_published = 1 THEN a.total_score ELSE NULL END AS published_score,
               CASE WHEN e.results_published = 1 THEN a.objective_score ELSE NULL END AS published_objective_score,
               CASE WHEN e.results_published = 1 THEN a.written_score ELSE NULL END AS published_written_score,
               a.max_possible_score
        FROM enrollments en
        JOIN examinations e ON e.id = en.examination_id
        LEFT JOIN attempts a ON a.examination_id = e.id AND a.candidate_id = en.candidate_id
        WHERE en.candidate_id = ? AND e.status != 'draft'
        ORDER BY e.start_window DESC
      `)
      .all(candidateId) as Array<any>;

    const available: any[] = [];
    const upcoming: any[] = [];
    const completed: any[] = [];

    for (const r of rows) {
      // Auto-finalize any expired in_progress attempt on dashboard check
      if (r.attempt_id && r.attempt_status === 'in_progress' && isAttemptExpired(r.deadline_at, nowMs)) {
        finalizeAttemptInternal(db, r.attempt_id, 'deadline_expired');
        r.attempt_status = 'auto_finalized';
      }

      const startMs = new Date(r.start_window).getTime();
      const endMs = new Date(r.end_window).getTime();

      if (r.attempt_status && r.attempt_status !== 'in_progress') {
        completed.push(r);
      } else if (r.status === 'completed' || nowMs > endMs) {
        completed.push(r);
      } else if (nowMs < startMs) {
        upcoming.push(r);
      } else {
        available.push({
          ...r,
          remaining_seconds: r.attempt_id && r.deadline_at ? computeRemainingSeconds(r.deadline_at, nowMs) : r.duration_minutes * 60,
        });
      }
    }

    res.json({
      available,
      upcoming,
      completed,
      server_time: new Date().toISOString(),
    });
  });

  // Start or Resume an Examination Attempt (Immutable Question Snapshot + Server-Authoritative Deadline)
  app.post('/api/exams/:id/start', requireAuth, requireRole('candidate'), (req: AuthedRequest, res) => {
    const examId = req.params.id;
    const candidateId = req.user!.id;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const exam = db.prepare(`SELECT * FROM examinations WHERE id = ?`).get(examId) as any;
    if (!exam || exam.status === 'draft') {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination is not available.' });
      return;
    }

    const enrollment = db
      .prepare(`SELECT * FROM enrollments WHERE examination_id = ? AND candidate_id = ?`)
      .get(examId, candidateId) as any;
    if (!enrollment || !enrollment.eligible) {
      res.status(403).json({ error: 'NOT_ELIGIBLE', message: 'You are not enrolled or eligible for this examination.' });
      return;
    }

    // Check existing attempt first (supports seamless refresh / resume recovery!)
    const existingAttempt = db
      .prepare(`SELECT * FROM attempts WHERE examination_id = ? AND candidate_id = ?`)
      .get(examId, candidateId) as any;

    if (existingAttempt) {
      if (existingAttempt.status === 'in_progress' && isAttemptExpired(existingAttempt.deadline_at, nowMs)) {
        const finalized = finalizeAttemptInternal(db, existingAttempt.id, 'deadline_expired');
        res.status(409).json({
          error: 'ATTEMPT_EXPIRED',
          message: 'Your examination deadline has elapsed. Confirmed answers have been finalized.',
          receipt: finalized.receipt,
        });
        return;
      }
      if (existingAttempt.status !== 'in_progress') {
        res.status(409).json({
          error: 'ALREADY_SUBMITTED',
          message: 'You have already submitted this examination.',
          attempt_id: existingAttempt.id,
        });
        return;
      }

      res.json({ attempt_id: existingAttempt.id, resumed: true, server_time: nowIso });
      return;
    }

    // Enforce availability window strictly on backend
    const startMs = new Date(exam.start_window).getTime();
    const endMs = new Date(exam.end_window).getTime();
    if (nowMs < startMs) {
      res.status(403).json({ error: 'WINDOW_NOT_OPEN', message: 'This examination window has not opened yet.' });
      return;
    }
    if (nowMs > endMs || exam.status === 'completed') {
      res.status(403).json({ error: 'WINDOW_CLOSED', message: 'The access window for this examination has closed.' });
      return;
    }

    // Create immutable attempt snapshot inside a transaction
    const attemptId = crypto.randomUUID();
    const computedDeadlineMs = Math.min(nowMs + exam.duration_minutes * 60 * 1000, endMs);
    const deadlineIso = new Date(computedDeadlineMs).toISOString();

    const examQuestions = db
      .prepare(`
        SELECT q.*, eq.display_order, eq.marks_override
        FROM examination_questions eq
        JOIN questions q ON q.id = eq.question_id
        WHERE eq.examination_id = ?
        ORDER BY eq.display_order ASC
      `)
      .all(examId) as Array<any>;

    if (examQuestions.length === 0) {
      res.status(400).json({ error: 'NO_QUESTIONS', message: 'Examination has no assigned questions.' });
      return;
    }

    const orderedQuestions = exam.shuffle_questions ? shuffleArray(examQuestions) : examQuestions;
    const maxScore = orderedQuestions.reduce((sum, q) => sum + Number(q.marks_override ?? q.marks), 0);

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO attempts (
          id, examination_id, candidate_id, status, started_at, deadline_at,
          max_possible_score, grading_status, last_heartbeat_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'in_progress', ?, ?, ?, 'not_submitted', ?, ?, ?)
      `).run(attemptId, examId, candidateId, nowIso, deadlineIso, maxScore, nowIso, nowIso, nowIso);

      const insertSnap = db.prepare(`
        INSERT INTO attempt_question_snapshots (
          id, attempt_id, question_id, display_order, category, topic, difficulty,
          question_type, prompt, options_json, correct_options_json, rubric, marks, negative_marks, partial_credit
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      orderedQuestions.forEach((q, idx) => {
        const rawOpts = JSON.parse(q.options_json || '[]');
        const finalOpts = exam.shuffle_options && rawOpts.length > 1 ? shuffleArray(rawOpts) : rawOpts;
        insertSnap.run(
          crypto.randomUUID(),
          attemptId,
          q.id,
          idx + 1,
          q.category,
          q.topic,
          q.difficulty,
          q.question_type,
          q.prompt,
          JSON.stringify(finalOpts),
          q.correct_options_json,
          q.rubric,
          Number(q.marks_override ?? q.marks),
          q.negative_marks,
          q.partial_credit
        );
      });

      db.prepare(`
        INSERT INTO monitoring_events (
          id, attempt_id, examination_id, candidate_id, event_type, severity, summary, metadata_json, review_status, created_at
        ) VALUES (?, ?, ?, ?, 'attempt_started', 'info', 'Candidate started examination attempt.', '{}', 'acknowledged', ?)
      `).run(crypto.randomUUID(), attemptId, examId, candidateId, nowIso);
    });
    tx();

    res.status(201).json({ attempt_id: attemptId, resumed: false, server_time: nowIso });
  });

  // Fetch Active Attempt State (STRICTLY STRIPS ANSWER KEYS!)
  app.get('/api/attempts/:id', requireAuth, requireRole('candidate'), (req: AuthedRequest, res) => {
    const attempt = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(req.params.id) as any;
    if (!attempt) {
      res.status(404).json({ error: 'ATTEMPT_NOT_FOUND', message: 'Attempt not found.' });
      return;
    }
    if (attempt.candidate_id !== req.user!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Candidates may only access their own attempts.' });
      return;
    }

    const nowMs = Date.now();
    if (attempt.status === 'in_progress' && isAttemptExpired(attempt.deadline_at, nowMs)) {
      finalizeAttemptInternal(db, attempt.id, 'deadline_expired');
    }

    const freshAttempt = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(attempt.id) as any;
    const exam = db
      .prepare(`SELECT id, code, title, instructions, duration_minutes, total_marks, allow_review FROM examinations WHERE id = ?`)
      .get(freshAttempt.examination_id) as any;

    // NEVER select correct_options_json or rubric for candidate workspace!
    const snapshots = db
      .prepare(`
        SELECT id, question_id, display_order, category, topic, difficulty, question_type, prompt, options_json, marks, negative_marks, partial_credit
        FROM attempt_question_snapshots
        WHERE attempt_id = ?
        ORDER BY display_order ASC
      `)
      .all(freshAttempt.id) as Array<any>;

    const answers = db
      .prepare(`
        SELECT id, snapshot_id, selected_options_json, written_text, marked_for_review, client_seq, server_version, saved_at
        FROM attempt_answers
        WHERE attempt_id = ?
      `)
      .all(freshAttempt.id) as Array<any>;

    const announcements = db
      .prepare(`SELECT id, title, message, priority, created_at FROM announcements WHERE examination_id = ? ORDER BY created_at DESC`)
      .all(freshAttempt.examination_id);

    const scratchpad = db
      .prepare(`SELECT notes_text, strokes_json, updated_at FROM attempt_scratchpads WHERE attempt_id = ?`)
      .get(freshAttempt.id) as any;

    res.json({
      attempt: {
        id: freshAttempt.id,
        examination_id: freshAttempt.examination_id,
        status: freshAttempt.status,
        started_at: freshAttempt.started_at,
        deadline_at: freshAttempt.deadline_at,
        submitted_at: freshAttempt.submitted_at,
        receipt_hash: freshAttempt.receipt_hash,
        remaining_seconds: computeRemainingSeconds(freshAttempt.deadline_at, nowMs),
      },
      examination: exam,
      questions: snapshots.map((s) => ({
        id: s.id,
        question_id: s.question_id,
        display_order: s.display_order,
        category: s.category,
        topic: s.topic,
        difficulty: s.difficulty,
        question_type: s.question_type,
        prompt: s.prompt,
        options: JSON.parse(s.options_json || '[]').map((o: any) => ({ id: o.id, label: o.label })),
        marks: s.marks,
        negative_marks: s.negative_marks,
        partial_credit: Boolean(s.partial_credit),
      })),
      answers: answers.map((a) => ({
        snapshot_id: a.snapshot_id,
        selected_option_ids: JSON.parse(a.selected_options_json || '[]'),
        written_text: a.written_text,
        marked_for_review: Boolean(a.marked_for_review),
        client_seq: a.client_seq,
        server_version: a.server_version,
        saved_at: a.saved_at,
      })),
      announcements,
      scratchpad: scratchpad
        ? { notes_text: scratchpad.notes_text, strokes: JSON.parse(scratchpad.strokes_json || '[]'), updated_at: scratchpad.updated_at }
        : { notes_text: '', strokes: [], updated_at: null },
      server_time: new Date(nowMs).toISOString(),
    });
  });

  // Idempotent Failure-Resilient Answer Save (Req 3.5, 4.1, 5.3)
  app.put('/api/attempts/:id/answers/:snapshotId', requireAuth, requireRole('candidate'), (req: AuthedRequest, res) => {
    const attempt = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(req.params.id) as any;
    if (!attempt) {
      res.status(404).json({ error: 'ATTEMPT_NOT_FOUND', message: 'Attempt not found.' });
      return;
    }
    if (attempt.candidate_id !== req.user!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const schema = z.object({
      selected_option_ids: z.array(z.string()).default([]),
      written_text: z.string().max(15000).default(''),
      marked_for_review: z.boolean().default(false),
      client_seq: z.number().int().min(0).default(1),
      idempotency_key: z.string().min(4).max(120),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid answer payload.' });
      return;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // Check idempotency key first -> exact replay return without duplicate writes
    const priorKey = db
      .prepare(`SELECT response_json FROM idempotency_keys WHERE key = ? AND attempt_id = ?`)
      .get(parsed.data.idempotency_key, attempt.id) as { response_json: string } | undefined;
    if (priorKey) {
      res.json({ ...JSON.parse(priorKey.response_json), idempotent_replay: true, server_time: nowIso });
      return;
    }

    // Authoritative server deadline check (never extends deadline after outage!)
    if (attempt.status !== 'in_progress') {
      res.status(409).json({
        error: 'ATTEMPT_FINALIZED',
        message: 'This attempt has already been finalized and no longer accepts answer edits.',
        server_time: nowIso,
      });
      return;
    }
    if (isAttemptExpired(attempt.deadline_at, nowMs)) {
      const finalized = finalizeAttemptInternal(db, attempt.id, 'deadline_expired');
      res.status(409).json({
        error: 'ATTEMPT_EXPIRED',
        message: 'Server deadline reached. Your prior server-confirmed answers have been finalized.',
        receipt: finalized.receipt,
        server_time: nowIso,
      });
      return;
    }

    const snapshot = db
      .prepare(`SELECT id FROM attempt_question_snapshots WHERE id = ? AND attempt_id = ?`)
      .get(req.params.snapshotId, attempt.id);
    if (!snapshot) {
      res.status(404).json({ error: 'QUESTION_NOT_IN_ATTEMPT', message: 'Question does not belong to this attempt.' });
      return;
    }

    const tx = db.transaction(() => {
      const existing = db
        .prepare(`SELECT * FROM attempt_answers WHERE attempt_id = ? AND snapshot_id = ?`)
        .get(attempt.id, req.params.snapshotId) as any;

      let serverVersion = 1;
      let staleRejected = false;

      if (existing) {
        if (parsed.data.client_seq < existing.client_seq) {
          // Out-of-order older packet cannot overwrite newer confirmed answer
          staleRejected = true;
          serverVersion = existing.server_version;
        } else {
          serverVersion = existing.server_version + 1;
          db.prepare(`
            UPDATE attempt_answers
            SET selected_options_json = ?, written_text = ?, marked_for_review = ?,
                client_seq = ?, server_version = ?, last_idempotency_key = ?, saved_at = ?
            WHERE id = ?
          `).run(
            JSON.stringify(parsed.data.selected_option_ids),
            parsed.data.written_text,
            parsed.data.marked_for_review ? 1 : 0,
            parsed.data.client_seq,
            serverVersion,
            parsed.data.idempotency_key,
            nowIso,
            existing.id
          );
        }
      } else {
        db.prepare(`
          INSERT INTO attempt_answers (
            id, attempt_id, snapshot_id, selected_options_json, written_text, marked_for_review,
            client_seq, server_version, last_idempotency_key, saved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        `).run(
          crypto.randomUUID(),
          attempt.id,
          req.params.snapshotId,
          JSON.stringify(parsed.data.selected_option_ids),
          parsed.data.written_text,
          parsed.data.marked_for_review ? 1 : 0,
          parsed.data.client_seq,
          parsed.data.idempotency_key,
          nowIso
        );
      }

      db.prepare(`UPDATE attempts SET last_heartbeat_at = ?, updated_at = ? WHERE id = ?`).run(nowIso, nowIso, attempt.id);

      const ack = {
        confirmed: true,
        stale_ignored: staleRejected,
        snapshot_id: req.params.snapshotId,
        server_version: serverVersion,
        saved_at: nowIso,
        remaining_seconds: computeRemainingSeconds(attempt.deadline_at, nowMs),
        server_time: nowIso,
      };

      db.prepare(`
        INSERT OR IGNORE INTO idempotency_keys (key, attempt_id, operation, response_json, created_at)
        VALUES (?, ?, 'save_answer', ?, ?)
      `).run(parsed.data.idempotency_key, attempt.id, JSON.stringify(ack), nowIso);

      return ack;
    });

    const result = tx();
    res.json(result);
  });

  // Heartbeat + Server-Authoritative Clock Sync + Live Announcements Poll
  app.post('/api/attempts/:id/heartbeat', requireAuth, requireRole('candidate'), (req: AuthedRequest, res) => {
    const attempt = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(req.params.id) as any;
    if (!attempt || attempt.candidate_id !== req.user!.id) {
      res.status(404).json({ error: 'ATTEMPT_NOT_FOUND', message: 'Attempt not found.' });
      return;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (attempt.status === 'in_progress' && isAttemptExpired(attempt.deadline_at, nowMs)) {
      const finalized = finalizeAttemptInternal(db, attempt.id, 'deadline_expired');
      res.json({
        expired: true,
        remaining_seconds: 0,
        server_time: nowIso,
        receipt: finalized.receipt,
      });
      return;
    }

    db.prepare(`UPDATE attempts SET last_heartbeat_at = ? WHERE id = ?`).run(nowIso, attempt.id);
    const announcements = db
      .prepare(`SELECT id, title, message, priority, created_at FROM announcements WHERE examination_id = ? ORDER BY created_at DESC`)
      .all(attempt.examination_id);

    res.json({
      expired: attempt.status !== 'in_progress',
      status: attempt.status,
      remaining_seconds: computeRemainingSeconds(attempt.deadline_at, nowMs),
      server_time: nowIso,
      announcements,
    });
  });

  // Candidate Neutral Telemetry Event Reporting (Req 3.6 & 5.3)
  app.post('/api/attempts/:id/events', requireAuth, requireRole('candidate'), (req: AuthedRequest, res) => {
    const attempt = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(req.params.id) as any;
    if (!attempt || attempt.candidate_id !== req.user!.id) {
      res.status(404).json({ error: 'ATTEMPT_NOT_FOUND', message: 'Attempt not found.' });
      return;
    }

    const schema = z.object({
      event_type: z.enum([
        'tab_visibility_change',
        'connection_lost',
        'connection_restored',
        'refresh_recovered',
        'window_blur',
      ]),
      summary: z.string().min(3).max(300),
      metadata: z.record(z.string(), z.unknown()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid event.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const severity = parsed.data.event_type === 'tab_visibility_change' ? 'review' : 'notice';

    db.prepare(`
      INSERT INTO monitoring_events (
        id, attempt_id, examination_id, candidate_id, event_type, severity, summary, metadata_json, review_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unreviewed', ?)
    `).run(
      crypto.randomUUID(),
      attempt.id,
      attempt.examination_id,
      req.user!.id,
      parsed.data.event_type,
      severity,
      parsed.data.summary,
      JSON.stringify(parsed.data.metadata ?? {}),
      nowIso
    );

    if (parsed.data.event_type === 'connection_lost') {
      db.prepare(`UPDATE attempts SET network_interruptions = network_interruptions + 1 WHERE id = ?`).run(attempt.id);
    }

    res.status(201).json({ recorded: true });
  });

  // Idempotent Attempt Submission (Req 3.5 & 5.3)
  app.post('/api/attempts/:id/submit', requireAuth, requireRole('candidate'), (req: AuthedRequest, res) => {
    const attempt = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(req.params.id) as any;
    if (!attempt) {
      res.status(404).json({ error: 'ATTEMPT_NOT_FOUND', message: 'Attempt not found.' });
      return;
    }
    if (attempt.candidate_id !== req.user!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const idempotencyKey = typeof req.body?.idempotency_key === 'string' ? req.body.idempotency_key : crypto.randomUUID();
    const expired = isAttemptExpired(attempt.deadline_at, Date.now());
    const result = finalizeAttemptInternal(
      db,
      attempt.id,
      expired ? 'deadline_expired' : 'candidate_submit',
      idempotencyKey
    );

    res.json({
      idempotent_replay: result.alreadyFinalized,
      receipt: result.receipt,
      server_time: new Date().toISOString(),
    });
  });

  // Isolated Candidate Scratchpad (Req 4.8)
  app.put('/api/attempts/:id/scratchpad', requireAuth, requireRole('candidate'), (req: AuthedRequest, res) => {
    const attempt = db.prepare(`SELECT id, candidate_id FROM attempts WHERE id = ?`).get(req.params.id) as any;
    if (!attempt || attempt.candidate_id !== req.user!.id) {
      res.status(404).json({ error: 'ATTEMPT_NOT_FOUND', message: 'Attempt not found.' });
      return;
    }
    const schema = z.object({
      notes_text: z.string().max(15000).default(''),
      strokes: z.array(z.unknown()).max(500).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid scratchpad payload.' });
      return;
    }
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO attempt_scratchpads (attempt_id, notes_text, strokes_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(attempt_id) DO UPDATE SET notes_text = excluded.notes_text, strokes_json = excluded.strokes_json, updated_at = excluded.updated_at
    `).run(attempt.id, parsed.data.notes_text, JSON.stringify(parsed.data.strokes), nowIso);

    res.json({ saved: true, updated_at: nowIso });
  });

  // Persistent Candidate Workspace Preferences (Req 4.7)
  app.put('/api/candidate/preferences', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      font_scale: z.enum(['standard', 'large', 'extra_large']),
      surface_theme: z.enum(['warm_paper', 'crisp_light', 'high_contrast']),
      navigator_position: z.enum(['right', 'left']),
      line_spacing: z.enum(['comfortable', 'relaxed']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid workspace preferences.' });
      return;
    }
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO workspace_preferences (user_id, font_scale, surface_theme, navigator_position, line_spacing, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        font_scale = excluded.font_scale,
        surface_theme = excluded.surface_theme,
        navigator_position = excluded.navigator_position,
        line_spacing = excluded.line_spacing,
        updated_at = excluded.updated_at
    `).run(
      req.user!.id,
      parsed.data.font_scale,
      parsed.data.surface_theme,
      parsed.data.navigator_position,
      parsed.data.line_spacing,
      nowIso
    );
    res.json({ preferences: parsed.data, updated_at: nowIso });
  });

  // Candidate's Own Published Results (Req 3.8)
  app.get('/api/candidate/results/:attemptId', requireAuth, requireRole('candidate'), async (req: AuthedRequest, res) => {
    const attempt = db
      .prepare(`
        SELECT a.*, e.title AS exam_title, e.code AS exam_code, e.passing_marks, e.results_published, e.results_published_at
        FROM attempts a
        JOIN examinations e ON e.id = a.examination_id
        WHERE a.id = ?
      `)
      .get(req.params.attemptId) as any;

    if (!attempt) {
      res.status(404).json({ error: 'ATTEMPT_NOT_FOUND', message: 'Result not found.' });
      return;
    }
    if (attempt.candidate_id !== req.user!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You may only view your own published results.' });
      return;
    }
    if (!attempt.results_published) {
      res.status(403).json({ error: 'RESULTS_NOT_PUBLISHED', message: 'Results for this examination have not been published yet.' });
      return;
    }

    const breakdown = db
      .prepare(`
        SELECT s.id AS snapshot_id, s.display_order, s.category, s.topic, s.question_type, s.prompt,
               s.options_json, s.correct_options_json, s.marks,
               ans.selected_options_json, ans.written_text, ans.awarded_marks, ans.is_correct, ans.grader_feedback
        FROM attempt_question_snapshots s
        LEFT JOIN attempt_answers ans ON ans.snapshot_id = s.id AND ans.attempt_id = s.attempt_id
        WHERE s.attempt_id = ?
        ORDER BY s.display_order ASC
      `)
      .all(attempt.id) as Array<any>;

    const verification = getOrCreateAttemptVerification(db, attempt.id, req.user!.id);
    const verifyUrl = `${getPublicBaseUrl(req)}/?verify=${encodeURIComponent(verification.verification_code)}`;
    const qrDataUrl = await generateQrDataUrl(verifyUrl);

    res.json({
      result: {
        attempt_id: attempt.id,
        exam_id: attempt.examination_id,
        exam_code: attempt.exam_code,
        exam_title: attempt.exam_title,
        submitted_at: attempt.submitted_at,
        receipt_hash: attempt.receipt_hash,
        objective_score: attempt.objective_score,
        written_score: attempt.written_score,
        total_score: attempt.total_score,
        max_possible_score: attempt.max_possible_score,
        passing_marks: attempt.passing_marks,
        passed: attempt.total_score >= attempt.passing_marks,
        results_published_at: attempt.results_published_at,
      },
      verification: {
        ...verification,
        qr_data_url: qrDataUrl,
      },
      breakdown: breakdown.map((b) => ({
        snapshot_id: b.snapshot_id,
        display_order: b.display_order,
        category: b.category,
        topic: b.topic,
        question_type: b.question_type,
        prompt: b.prompt,
        options: JSON.parse(b.options_json || '[]'),
        correct_option_ids: JSON.parse(b.correct_options_json || '[]'),
        selected_option_ids: JSON.parse(b.selected_options_json || '[]'),
        written_text: b.written_text ?? '',
        marks: b.marks,
        awarded_marks: b.awarded_marks,
        is_correct: b.is_correct === null ? null : Boolean(b.is_correct),
        grader_feedback: b.grader_feedback ?? '',
      })),
    });
  });

  // ---------------------------------------------------------------------------
  // MONITORING & ANNOUNCEMENTS (Req 3.6)
  // ---------------------------------------------------------------------------
  app.get('/api/exams/:id/monitoring', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const nowMs = Date.now();
    const attempts = db
      .prepare(`
        SELECT a.*, u.full_name, u.roll_number, u.email,
               (SELECT COUNT(*) FROM attempt_question_snapshots s WHERE s.attempt_id = a.id) AS total_questions,
               (SELECT COUNT(*) FROM attempt_answers ans WHERE ans.attempt_id = a.id AND (ans.selected_options_json != '[]' OR LENGTH(TRIM(ans.written_text)) > 0)) AS answered_count,
               (SELECT COUNT(*) FROM monitoring_events me WHERE me.attempt_id = a.id AND me.review_status = 'unreviewed') AS unreviewed_events
        FROM attempts a
        JOIN users u ON u.id = a.candidate_id
        WHERE a.examination_id = ?
        ORDER BY a.status ASC, a.updated_at DESC
      `)
      .all(exam.id) as Array<any>;

    const events = db
      .prepare(`
        SELECT me.*, u.full_name AS candidate_name, u.roll_number,
               rev.full_name AS reviewer_name
        FROM monitoring_events me
        JOIN users u ON u.id = me.candidate_id
        LEFT JOIN users rev ON rev.id = me.reviewed_by
        WHERE me.examination_id = ?
        ORDER BY me.created_at DESC
        LIMIT 80
      `)
      .all(exam.id);

    const announcements = db
      .prepare(`
        SELECT an.*, u.full_name AS author_name
        FROM announcements an
        JOIN users u ON u.id = an.created_by
        WHERE an.examination_id = ?
        ORDER BY an.created_at DESC
      `)
      .all(exam.id);

    res.json({
      examination: { id: exam.id, code: exam.code, title: exam.title, status: exam.status },
      neutral_policy_notice:
        'Monitoring telemetry signals are neutral technical indicators (such as connectivity drops or focus changes) and must never be treated as conclusive proof of misconduct without human context review.',
      attempts: attempts.map((a) => ({
        ...a,
        remaining_seconds: a.status === 'in_progress' ? computeRemainingSeconds(a.deadline_at, nowMs) : 0,
        connection_health:
          a.status !== 'in_progress'
            ? 'completed'
            : a.last_heartbeat_at && nowMs - new Date(a.last_heartbeat_at).getTime() < 45000
              ? 'connected'
              : 'delayed',
      })),
      events,
      announcements,
      server_time: new Date(nowMs).toISOString(),
    });
  });

  app.post('/api/exams/:id/announcements', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const schema = z.object({
      title: z.string().min(3).max(120),
      message: z.string().min(5).max(1000),
      priority: z.enum(['normal', 'important']).default('normal'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Title and message are required.' });
      return;
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO announcements (id, examination_id, created_by, title, message, priority, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, exam.id, req.user!.id, parsed.data.title.trim(), parsed.data.message.trim(), parsed.data.priority, nowIso);

    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'ANNOUNCEMENT_POSTED',
      entityType: 'announcement',
      entityId: id,
      metadata: { exam_id: exam.id },
    });

    res.status(201).json({
      announcement: db.prepare(`SELECT * FROM announcements WHERE id = ?`).get(id),
    });
  });

  app.patch('/api/monitoring/events/:eventId/review', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const event = db.prepare(`SELECT * FROM monitoring_events WHERE id = ?`).get(req.params.eventId) as any;
    if (!event) {
      res.status(404).json({ error: 'EVENT_NOT_FOUND', message: 'Monitoring event not found.' });
      return;
    }
    const examCheck = assertExaminerOwnsExamOrAdmin(db, req.user!, event.examination_id);
    if (examCheck === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const schema = z.object({
      review_status: z.enum(['acknowledged', 'noted']),
      reviewer_note: z.string().max(600).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid review payload.' });
      return;
    }

    db.prepare(`
      UPDATE monitoring_events
      SET review_status = ?, reviewer_note = ?, reviewed_by = ?, reviewed_at = ?
      WHERE id = ?
    `).run(parsed.data.review_status, parsed.data.reviewer_note.trim(), req.user!.id, new Date().toISOString(), event.id);

    res.json({ event: db.prepare(`SELECT * FROM monitoring_events WHERE id = ?`).get(event.id) });
  });

  // ---------------------------------------------------------------------------
  // EVALUATION, MANUAL WRITTEN GRADING & RESULT PUBLICATION (Req 3.7 & 3.8)
  // ---------------------------------------------------------------------------
  app.get('/api/exams/:id/grading', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const attempts = db
      .prepare(`
        SELECT a.*, u.full_name, u.roll_number, u.email
        FROM attempts a
        JOIN users u ON u.id = a.candidate_id
        WHERE a.examination_id = ? AND a.status != 'in_progress'
        ORDER BY a.submitted_at DESC
      `)
      .all(exam.id) as Array<any>;

    const detailed = attempts.map((a) => {
      const answers = db
        .prepare(`
          SELECT ans.id AS answer_id, ans.snapshot_id, ans.selected_options_json, ans.written_text,
                 ans.is_auto_graded, ans.is_correct, ans.awarded_marks, ans.grader_feedback, ans.graded_at,
                 s.display_order, s.question_type, s.prompt, s.options_json, s.correct_options_json, s.rubric, s.marks
          FROM attempt_question_snapshots s
          LEFT JOIN attempt_answers ans ON ans.snapshot_id = s.id AND ans.attempt_id = s.attempt_id
          WHERE s.attempt_id = ?
          ORDER BY s.display_order ASC
        `)
        .all(a.id) as Array<any>;

      return {
        ...a,
        answers: answers.map((ans) => ({
          ...ans,
          options: JSON.parse(ans.options_json || '[]'),
          correct_option_ids: JSON.parse(ans.correct_options_json || '[]'),
          selected_option_ids: JSON.parse(ans.selected_options_json || '[]'),
        })),
      };
    });

    res.json({ examination: exam, attempts: detailed });
  });

  app.post('/api/grading/answers/:answerId', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const ans = db
      .prepare(`
        SELECT ans.*, s.marks AS max_marks, s.question_type, a.examination_id, a.id AS attempt_id
        FROM attempt_answers ans
        JOIN attempt_question_snapshots s ON s.id = ans.snapshot_id
        JOIN attempts a ON a.id = ans.attempt_id
        WHERE ans.id = ?
      `)
      .get(req.params.answerId) as any;

    if (!ans) {
      res.status(404).json({ error: 'ANSWER_NOT_FOUND', message: 'Answer record not found.' });
      return;
    }
    const examCheck = assertExaminerOwnsExamOrAdmin(db, req.user!, ans.examination_id);
    if (examCheck === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You cannot grade attempts for another examiner.' });
      return;
    }

    const schema = z.object({
      awarded_marks: z.number(),
      grader_feedback: z.string().max(1500).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid awarded_marks number is required.' });
      return;
    }

    const markCheck = validateWrittenMark(parsed.data.awarded_marks, ans.max_marks);
    if (!markCheck.valid) {
      res.status(400).json({ error: 'INVALID_MARK', message: markCheck.error });
      return;
    }

    const nowIso = new Date().toISOString();
    const rounded = roundScore(parsed.data.awarded_marks);

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO grading_history (id, attempt_id, answer_id, graded_by, previous_marks, new_marks, feedback, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(), ans.attempt_id, ans.id, req.user!.id,
        ans.awarded_marks, rounded, parsed.data.grader_feedback.trim(), nowIso
      );

      db.prepare(`
        UPDATE attempt_answers
        SET awarded_marks = ?, is_correct = ?, grader_feedback = ?, graded_by = ?, graded_at = ?
        WHERE id = ?
      `).run(
        rounded,
        rounded >= ans.max_marks * 0.7 ? 1 : 0,
        parsed.data.grader_feedback.trim(),
        req.user!.id,
        nowIso,
        ans.id
      );

      // Atomically recalculate attempt totals & grading_status
      const allAns = db
        .prepare(`
          SELECT ans.awarded_marks, s.question_type
          FROM attempt_question_snapshots s
          LEFT JOIN attempt_answers ans ON ans.snapshot_id = s.id AND ans.attempt_id = s.attempt_id
          WHERE s.attempt_id = ?
        `)
        .all(ans.attempt_id) as Array<{ awarded_marks: number | null; question_type: string }>;

      let objSum = 0;
      let writSum = 0;
      let anyPendingWritten = false;

      for (const row of allAns) {
        if (row.question_type === 'written') {
          if (row.awarded_marks === null || row.awarded_marks === undefined) {
            anyPendingWritten = true;
          } else {
            writSum += row.awarded_marks;
          }
        } else {
          objSum += row.awarded_marks ?? 0;
        }
      }

      objSum = roundScore(Math.max(0, objSum));
      writSum = roundScore(Math.max(0, writSum));
      const total = roundScore(objSum + writSum);
      const nextGradingStatus = anyPendingWritten ? 'pending_manual' : examCheck.results_published ? 'published' : 'graded';
      const nextAttemptStatus = anyPendingWritten ? 'submitted' : 'graded';

      db.prepare(`
        UPDATE attempts
        SET objective_score = ?, written_score = ?, total_score = ?,
            grading_status = ?, status = ?, updated_at = ?
        WHERE id = ?
      `).run(objSum, writSum, total, nextGradingStatus, nextAttemptStatus, nowIso, ans.attempt_id);
    });
    tx();

    const updatedAttempt = db.prepare(`SELECT * FROM attempts WHERE id = ?`).get(ans.attempt_id);
    res.json({ attempt: updatedAttempt });
  });

  app.post('/api/exams/:id/publish-results', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const pendingManual = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM attempts WHERE examination_id = ? AND grading_status = 'pending_manual'`)
        .get(exam.id) as any
    ).c;

    if (pendingManual > 0) {
      res.status(409).json({
        error: 'PENDING_MANUAL_GRADING',
        message: `${pendingManual} submitted attempt(s) still require written-response grading before publication.`,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE examinations
        SET results_published = 1, results_published_at = ?, updated_at = ?
        WHERE id = ?
      `).run(nowIso, nowIso, exam.id);

      db.prepare(`
        UPDATE attempts
        SET grading_status = 'published', updated_at = ?
        WHERE examination_id = ? AND status != 'in_progress'
      `).run(nowIso, exam.id);
    });
    tx();

    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'RESULTS_PUBLISHED',
      entityType: 'examination',
      entityId: exam.id,
    });

    res.json({ examination: db.prepare(`SELECT * FROM examinations WHERE id = ?`).get(exam.id) });
  });

  // ---------------------------------------------------------------------------
  // RESULTS & QUESTION ANALYTICS (Req 3.8 & 4.5)
  // ---------------------------------------------------------------------------
  app.get('/api/exams/:id/analytics', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    // Strictly query ONLY real attempts (never sandbox_sessions!)
    const attempts = db
      .prepare(`
        SELECT a.*, u.full_name, u.roll_number, u.department
        FROM attempts a
        JOIN users u ON u.id = a.candidate_id
        WHERE a.examination_id = ? AND a.status != 'in_progress'
        ORDER BY a.total_score DESC
      `)
      .all(exam.id) as Array<any>;

    const scores = attempts.map((a) => Number(a.total_score)).sort((a, b) => a - b);
    const mean = scores.length > 0 ? roundScore(scores.reduce((s, v) => s + v, 0) / scores.length) : 0;
    const median =
      scores.length === 0
        ? 0
        : scores.length % 2 === 1
          ? scores[Math.floor(scores.length / 2)]
          : roundScore((scores[scores.length / 2 - 1] + scores[scores.length / 2]) / 2);
    const passCount = attempts.filter((a) => a.total_score >= exam.passing_marks).length;
    const passRate = attempts.length > 0 ? roundScore((passCount / attempts.length) * 100) : 0;

    // Score distribution histogram (5 buckets)
    const buckets = [
      { range: '0–20%', min: 0, max: 20, count: 0 },
      { range: '21–40%', min: 21, max: 40, count: 0 },
      { range: '41–60%', min: 41, max: 60, count: 0 },
      { range: '61–80%', min: 61, max: 80, count: 0 },
      { range: '81–100%', min: 81, max: 100, count: 0 },
    ];
    for (const a of attempts) {
      const pct = a.max_possible_score > 0 ? Math.round((a.total_score / a.max_possible_score) * 100) : 0;
      const bucket = buckets.find((b) => pct >= b.min && pct <= b.max) ?? buckets[buckets.length - 1];
      bucket.count += 1;
    }

    const rawQRecords = db
      .prepare(`
        SELECT s.question_id, s.prompt, s.category, s.question_type, s.difficulty AS intended_difficulty, s.marks AS max_marks,
               ans.selected_options_json, ans.written_text, ans.awarded_marks, ans.is_correct
        FROM attempt_question_snapshots s
        JOIN attempts a ON a.id = s.attempt_id
        LEFT JOIN attempt_answers ans ON ans.snapshot_id = s.id AND ans.attempt_id = s.attempt_id
        WHERE a.examination_id = ? AND a.status != 'in_progress'
      `)
      .all(exam.id) as Array<any>;

    const questionAnalytics = computeQuestionAnalytics(
      rawQRecords.map((r) => {
        const sel = JSON.parse(r.selected_options_json || '[]');
        const answered = sel.length > 0 || (r.written_text && r.written_text.trim().length > 0);
        return {
          question_id: r.question_id,
          prompt: r.prompt,
          category: r.category,
          question_type: r.question_type,
          intended_difficulty: r.intended_difficulty,
          max_marks: r.max_marks,
          answered,
          awarded_marks: r.awarded_marks,
          is_correct: r.is_correct === null ? null : Boolean(r.is_correct),
        };
      })
    );

    res.json({
      examination: exam,
      summary: {
        submitted_count: attempts.length,
        mean_score: mean,
        median_score: median,
        highest_score: scores.length > 0 ? scores[scores.length - 1] : 0,
        lowest_score: scores.length > 0 ? scores[0] : 0,
        pass_count: passCount,
        pass_rate: passRate,
      },
      distribution: buckets.map((b) => ({ range: b.range, candidates: b.count })),
      candidate_scores: attempts.map((a) => ({
        attempt_id: a.id,
        full_name: a.full_name,
        roll_number: a.roll_number,
        department: a.department,
        objective_score: a.objective_score,
        written_score: a.written_score,
        total_score: a.total_score,
        max_possible_score: a.max_possible_score,
        passed: a.total_score >= exam.passing_marks,
        grading_status: a.grading_status,
        submitted_at: a.submitted_at,
      })),
      question_analytics: questionAnalytics,
    });
  });

  // ---------------------------------------------------------------------------
  // ISOLATED EXAMINATION SANDBOX (Req 4.3)
  // ---------------------------------------------------------------------------
  app.post('/api/exams/:id/sandbox', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.id);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    const questions = db
      .prepare(`
        SELECT q.*, eq.display_order, eq.marks_override
        FROM examination_questions eq
        JOIN questions q ON q.id = eq.question_id
        WHERE eq.examination_id = ?
        ORDER BY eq.display_order ASC
      `)
      .all(exam.id) as Array<any>;

    const sessionId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO sandbox_sessions (id, examination_id, examiner_id, answers_json, completed, created_at, updated_at)
      VALUES (?, ?, ?, '{}', 0, ?, ?)
    `).run(sessionId, exam.id, req.user!.id, nowIso, nowIso);

    res.status(201).json({
      sandbox_session_id: sessionId,
      isolated: true,
      examination: {
        id: exam.id,
        code: exam.code,
        title: exam.title,
        instructions: exam.instructions,
        duration_minutes: exam.duration_minutes,
        total_marks: exam.total_marks,
      },
      questions: questions.map((q) => ({
        id: q.id,
        display_order: q.display_order,
        category: q.category,
        topic: q.topic,
        difficulty: q.difficulty,
        question_type: q.question_type,
        prompt: q.prompt,
        options: JSON.parse(q.options_json || '[]').map((o: any) => ({ id: o.id, label: o.label })),
        marks: Number(q.marks_override ?? q.marks),
        negative_marks: q.negative_marks,
        partial_credit: Boolean(q.partial_credit),
      })),
    });
  });

  app.post('/api/sandbox/:sessionId/evaluate', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const session = db.prepare(`SELECT * FROM sandbox_sessions WHERE id = ?`).get(req.params.sessionId) as any;
    if (!session || (req.user!.role === 'examiner' && session.examiner_id !== req.user!.id)) {
      res.status(404).json({ error: 'SANDBOX_NOT_FOUND', message: 'Sandbox session not found.' });
      return;
    }

    const answersMap = (req.body?.answers ?? {}) as Record<string, { selected_option_ids?: string[]; written_text?: string }>;
    const questions = db
      .prepare(`
        SELECT q.*, eq.display_order, eq.marks_override
        FROM examination_questions eq
        JOIN questions q ON q.id = eq.question_id
        WHERE eq.examination_id = ?
        ORDER BY eq.display_order ASC
      `)
      .all(session.examination_id) as Array<any>;

    let objectiveEarned = 0;
    let maxObjective = 0;
    const details = questions.map((q) => {
      const marks = Number(q.marks_override ?? q.marks);
      const ans = answersMap[q.id];
      const snap: SnapshotQuestion = {
        id: q.id,
        question_id: q.id,
        question_type: q.question_type,
        prompt: q.prompt,
        options: JSON.parse(q.options_json || '[]'),
        correct_option_ids: JSON.parse(q.correct_options_json || '[]'),
        marks,
        negative_marks: q.negative_marks,
        partial_credit: Boolean(q.partial_credit),
      };
      const grade = gradeObjectiveQuestion(snap, ans);
      if (q.question_type !== 'written') {
        maxObjective += marks;
        objectiveEarned += grade.awarded_marks ?? 0;
      }
      return {
        question_id: q.id,
        display_order: q.display_order,
        question_type: q.question_type,
        marks,
        awarded_marks: grade.awarded_marks,
        is_correct: grade.is_correct,
        feedback: grade.feedback,
      };
    });

    const totalEarned = roundScore(Math.max(0, objectiveEarned));
    db.prepare(`
      UPDATE sandbox_sessions SET answers_json = ?, completed = 1, preview_score = ?, updated_at = ?
      WHERE id = ?
    `).run(JSON.stringify(answersMap), totalEarned, new Date().toISOString(), session.id);

    res.json({
      isolated: true,
      note: 'Sandbox evaluation completed in isolation. Zero production attempts, results, or analytics were modified.',
      objective_earned: totalEarned,
      max_objective_marks: maxObjective,
      details,
    });
  });

  // ---------------------------------------------------------------------------
  // BULK CSV/JSON DATA IMPORT (Req 4.4)
  // ---------------------------------------------------------------------------
  app.post('/api/imports/preview', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const schema = z.object({
      import_type: z.enum(['candidates', 'questions']),
      format: z.enum(['csv', 'json']),
      content: z.string().min(2).max(1_000_000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide import_type, format, and content.' });
      return;
    }

    const existingKeys = new Set<string>();
    if (parsed.data.import_type === 'candidates') {
      const rows = db.prepare(`SELECT email FROM users`).all() as Array<{ email: string }>;
      rows.forEach((r) => existingKeys.add(r.email.toLowerCase()));
    } else {
      const rows = db.prepare(`SELECT prompt FROM questions`).all() as Array<{ prompt: string }>;
      rows.forEach((r) => existingKeys.add(r.prompt.trim().toLowerCase()));
    }

    try {
      const preview = validateBulkImport(
        parsed.data.import_type,
        parsed.data.format,
        parsed.data.content,
        existingKeys
      );
      res.json({ preview });
    } catch (err: any) {
      res.status(400).json({ error: 'PARSE_ERROR', message: err.message ?? 'Could not parse input content.' });
    }
  });

  app.post('/api/imports/commit', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const schema = z.object({
      import_type: z.enum(['candidates', 'questions']),
      format: z.enum(['csv', 'json']),
      content: z.string().min(2).max(1_000_000),
      enroll_exam_id: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid import commit request.' });
      return;
    }

    const existingKeys = new Set<string>();
    if (parsed.data.import_type === 'candidates') {
      (db.prepare(`SELECT email FROM users`).all() as Array<{ email: string }>).forEach((r) =>
        existingKeys.add(r.email.toLowerCase())
      );
    } else {
      (db.prepare(`SELECT prompt FROM questions`).all() as Array<{ prompt: string }>).forEach((r) =>
        existingKeys.add(r.prompt.trim().toLowerCase())
      );
    }

    let preview;
    try {
      preview = validateBulkImport(parsed.data.import_type, parsed.data.format, parsed.data.content, existingKeys);
    } catch (err: any) {
      res.status(400).json({ error: 'PARSE_ERROR', message: err.message });
      return;
    }

    const validRows = preview.rows.filter((r) => r.status === 'valid');
    const nowIso = new Date().toISOString();
    let importedCount = 0;

    const tx = db.transaction(() => {
      if (parsed.data.import_type === 'candidates') {
        const defaultHash = hashPassword(getSeedPassword());
        const insertCand = db.prepare(`
          INSERT INTO users (id, email, password_hash, full_name, role, department, roll_number, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'candidate', ?, ?, 1, ?, ?)
        `);
        const enrollCand = db.prepare(`
          INSERT OR IGNORE INTO enrollments (id, examination_id, candidate_id, eligible, enrolled_by, notes, enrolled_at)
          VALUES (?, ?, ?, 1, ?, 'Imported via bulk upload', ?)
        `);

        for (const row of validRows) {
          const d = row.data as any;
          const uid = crypto.randomUUID();
          insertCand.run(uid, d.email, defaultHash, d.full_name, d.department, d.roll_number, nowIso, nowIso);
          if (parsed.data.enroll_exam_id) {
            enrollCand.run(crypto.randomUUID(), parsed.data.enroll_exam_id, uid, req.user!.id, nowIso);
          }
          importedCount += 1;
        }
      } else {
        const insertQ = db.prepare(`
          INSERT INTO questions (
            id, created_by, category, topic, difficulty, question_type, prompt,
            options_json, correct_options_json, rubric, marks, negative_marks, partial_credit, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const row of validRows) {
          const d = row.data as any;
          insertQ.run(
            crypto.randomUUID(), req.user!.id, d.category, d.topic, d.difficulty, d.question_type, d.prompt,
            JSON.stringify(d.options), JSON.stringify(d.correct_option_ids), d.rubric ?? '',
            d.marks, d.negative_marks ?? 0, d.partial_credit ? 1 : 0, nowIso, nowIso
          );
          importedCount += 1;
        }
      }

      db.prepare(`
        INSERT INTO import_jobs (
          id, created_by, import_type, format, total_rows, imported_count, duplicate_count, error_count, summary_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(), req.user!.id, parsed.data.import_type, parsed.data.format,
        preview.totalRows, importedCount, preview.duplicateCount, preview.errorCount,
        JSON.stringify({ enroll_exam_id: parsed.data.enroll_exam_id ?? null }), nowIso
      );
    });
    tx();

    logAudit(db, {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'BULK_IMPORT_COMMITTED',
      entityType: parsed.data.import_type,
      metadata: { importedCount, duplicates: preview.duplicateCount, errors: preview.errorCount },
    });

    res.status(201).json({
      imported_count: importedCount,
      duplicate_count: preview.duplicateCount,
      error_count: preview.errorCount,
      total_rows: preview.totalRows,
    });
  });

  app.get('/api/imports/history', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const jobs =
      req.user!.role === 'administrator'
        ? db.prepare(`SELECT ij.*, u.full_name AS author_name FROM import_jobs ij JOIN users u ON u.id = ij.created_by ORDER BY ij.created_at DESC LIMIT 25`).all()
        : db.prepare(`SELECT ij.*, u.full_name AS author_name FROM import_jobs ij JOIN users u ON u.id = ij.created_by WHERE ij.created_by = ? ORDER BY ij.created_at DESC LIMIT 25`).all(req.user!.id);
    res.json({ jobs });
  });

  // ---------------------------------------------------------------------------
  // DOWNLOADABLE PDF REPORTS WITH QR VERIFICATION (Req 4.2 & 4.6)
  // ---------------------------------------------------------------------------
  app.get('/api/reports/attempt/:attemptId/pdf', requireAuth, async (req: AuthedRequest, res) => {
    const attempt = db
      .prepare(`
        SELECT a.*, e.created_by AS exam_owner, e.results_published
        FROM attempts a
        JOIN examinations e ON e.id = a.examination_id
        WHERE a.id = ?
      `)
      .get(req.params.attemptId) as any;

    if (!attempt) {
      res.status(404).json({ error: 'ATTEMPT_NOT_FOUND', message: 'Attempt not found.' });
      return;
    }

    // Strict RBAC enforcement on PDF download
    if (req.user!.role === 'candidate') {
      if (attempt.candidate_id !== req.user!.id) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'You may only download your own report.' });
        return;
      }
      if (!attempt.results_published) {
        res.status(403).json({ error: 'RESULTS_NOT_PUBLISHED', message: 'Results must be published before downloading the report.' });
        return;
      }
    } else if (req.user!.role === 'examiner' && attempt.exam_owner !== req.user!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You cannot download reports for another examiner.' });
      return;
    }

    try {
      const { buffer, filename, verification } = await generateCandidateReportPdf(
        db,
        attempt.id,
        req.user!.id,
        getPublicBaseUrl(req)
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Verification-Code', verification.verification_code);
      res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: 'REPORT_GENERATION_FAILED', message: err.message ?? 'Could not generate PDF.' });
    }
  });

  app.get('/api/reports/exam/:examId/pdf', requireAuth, requireRole('examiner', 'administrator'), async (req: AuthedRequest, res) => {
    const exam = assertExaminerOwnsExamOrAdmin(db, req.user!, req.params.examId);
    if (!exam) {
      res.status(404).json({ error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      return;
    }
    if (exam === 'FORBIDDEN') {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' });
      return;
    }

    try {
      const { buffer, filename, verification } = await generateExamSummaryReportPdf(
        db,
        exam.id,
        req.user!.id,
        getPublicBaseUrl(req)
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Verification-Code', verification.verification_code);
      res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: 'REPORT_GENERATION_FAILED', message: err.message ?? 'Could not generate PDF.' });
    }
  });

  app.get('/api/reports/verifications', requireAuth, requireRole('examiner', 'administrator'), (req: AuthedRequest, res) => {
    const rows =
      req.user!.role === 'administrator'
        ? db.prepare(`SELECT * FROM report_verifications ORDER BY issued_at DESC LIMIT 40`).all()
        : db
            .prepare(`
              SELECT rv.* FROM report_verifications rv
              JOIN examinations e ON e.id = rv.examination_id
              WHERE e.created_by = ?
              ORDER BY rv.issued_at DESC LIMIT 40
            `)
            .all(req.user!.id);
    res.json({ verifications: rows });
  });

  return app;
}
