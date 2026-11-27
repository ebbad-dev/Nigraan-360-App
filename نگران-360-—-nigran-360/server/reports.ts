import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { generateVerificationCode } from './security';
import { maskCandidateName, roundScore } from './engine';

export interface VerificationRecord {
  id: string;
  verification_code: string;
  report_type: 'candidate_result' | 'exam_summary';
  examination_id: string;
  attempt_id: string | null;
  issued_by: string;
  masked_subject: string;
  exam_title: string;
  exam_code: string;
  score_summary: string;
  outcome_label: string;
  issued_at: string;
}

export function getOrCreateAttemptVerification(
  db: Database.Database,
  attemptId: string,
  issuedBy: string
): VerificationRecord {
  const existing = db
    .prepare(`SELECT * FROM report_verifications WHERE attempt_id = ? AND report_type = 'candidate_result' ORDER BY issued_at DESC LIMIT 1`)
    .get(attemptId) as VerificationRecord | undefined;
  if (existing) return existing;

  const row = db
    .prepare(`
      SELECT a.*, e.title AS exam_title, e.code AS exam_code, e.passing_marks,
             u.full_name, u.roll_number
      FROM attempts a
      JOIN examinations e ON e.id = a.examination_id
      JOIN users u ON u.id = a.candidate_id
      WHERE a.id = ?
    `)
    .get(attemptId) as any;

  if (!row) throw new Error('Attempt not found.');

  const pct = row.max_possible_score > 0 ? Math.round((row.total_score / row.max_possible_score) * 100) : 0;
  const passed = row.total_score >= row.passing_marks;
  const masked = `${maskCandidateName(row.full_name)}${row.roll_number ? ` (${row.roll_number})` : ''}`;
  const rec: VerificationRecord = {
    id: crypto.randomUUID(),
    verification_code: generateVerificationCode(),
    report_type: 'candidate_result',
    examination_id: row.examination_id,
    attempt_id: attemptId,
    issued_by: issuedBy,
    masked_subject: masked,
    exam_title: row.exam_title,
    exam_code: row.exam_code,
    score_summary: `${roundScore(row.total_score)} / ${roundScore(row.max_possible_score)} (${pct}%)`,
    outcome_label: passed ? 'Passed' : 'Did Not Pass',
    issued_at: new Date().toISOString(),
  };

  db.prepare(`
    INSERT INTO report_verifications (
      id, verification_code, report_type, examination_id, attempt_id, issued_by,
      masked_subject, exam_title, exam_code, score_summary, outcome_label, issued_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rec.id, rec.verification_code, rec.report_type, rec.examination_id, rec.attempt_id, rec.issued_by,
    rec.masked_subject, rec.exam_title, rec.exam_code, rec.score_summary, rec.outcome_label, rec.issued_at
  );

  return rec;
}

export function getOrCreateExamSummaryVerification(
  db: Database.Database,
  examId: string,
  issuedBy: string
): VerificationRecord {
  const exam = db.prepare(`SELECT * FROM examinations WHERE id = ?`).get(examId) as any;
  if (!exam) throw new Error('Examination not found.');

  const stats = db
    .prepare(`
      SELECT COUNT(*) AS submitted_count,
             COALESCE(AVG(total_score), 0) AS avg_score,
             SUM(CASE WHEN total_score >= ? THEN 1 ELSE 0 END) AS pass_count
      FROM attempts
      WHERE examination_id = ? AND status IN ('submitted', 'auto_finalized', 'graded')
    `)
    .get(exam.passing_marks, examId) as any;

  const submittedCount = stats.submitted_count ?? 0;
  const passRate = submittedCount > 0 ? Math.round(((stats.pass_count ?? 0) / submittedCount) * 100) : 0;

  const rec: VerificationRecord = {
    id: crypto.randomUUID(),
    verification_code: generateVerificationCode(),
    report_type: 'exam_summary',
    examination_id: examId,
    attempt_id: null,
    issued_by: issuedBy,
    masked_subject: `Cohort Summary (${submittedCount} submissions)`,
    exam_title: exam.title,
    exam_code: exam.code,
    score_summary: `Mean ${roundScore(stats.avg_score ?? 0)} / ${roundScore(exam.total_marks)}`,
    outcome_label: `${passRate}% Pass Rate`,
    issued_at: new Date().toISOString(),
  };

  db.prepare(`
    INSERT INTO report_verifications (
      id, verification_code, report_type, examination_id, attempt_id, issued_by,
      masked_subject, exam_title, exam_code, score_summary, outcome_label, issued_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rec.id, rec.verification_code, rec.report_type, rec.examination_id, rec.attempt_id, rec.issued_by,
    rec.masked_subject, rec.exam_title, rec.exam_code, rec.score_summary, rec.outcome_label, rec.issued_at
  );

  return rec;
}

export async function generateCandidateReportPdf(
  db: Database.Database,
  attemptId: string,
  issuedBy: string,
  publicBaseUrl: string
): Promise<{ buffer: Buffer; verification: VerificationRecord; filename: string }> {
  const attempt = db
    .prepare(`
      SELECT a.*, e.title AS exam_title, e.code AS exam_code, e.passing_marks, e.duration_minutes,
             u.full_name, u.roll_number, u.department
      FROM attempts a
      JOIN examinations e ON e.id = a.examination_id
      JOIN users u ON u.id = a.candidate_id
      WHERE a.id = ?
    `)
    .get(attemptId) as any;

  if (!attempt) throw new Error('Attempt not found.');

  const institution =
    (db.prepare(`SELECT value FROM platform_settings WHERE key = 'institution_name'`).get() as { value: string } | undefined)?.value ??
    'Nigran 360 Examination Authority';

  const verification = getOrCreateAttemptVerification(db, attemptId, issuedBy);
  const verifyUrl = `${publicBaseUrl.replace(/\/$/, '')}/?verify=${encodeURIComponent(verification.verification_code)}`;
  const qrBuffer = await QRCode.toBuffer(verifyUrl, {
    width: 140,
    margin: 1,
    color: { dark: '#161B22', light: '#FFFFFF' },
  });

  const breakdown = db
    .prepare(`
      SELECT s.display_order, s.question_type, s.category, s.prompt, s.marks,
             ans.awarded_marks, ans.is_correct, ans.grader_feedback
      FROM attempt_question_snapshots s
      LEFT JOIN attempt_answers ans ON ans.snapshot_id = s.id AND ans.attempt_id = s.attempt_id
      WHERE s.attempt_id = ?
      ORDER BY s.display_order ASC
    `)
    .all(attemptId) as Array<any>;

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header band
    doc.rect(0, 0, doc.page.width, 96).fill('#161B22');
    doc.fillColor('#FFFFFF').fontSize(22).font('Helvetica-Bold').text('NIGRAN 360', 48, 28);
    doc.fillColor('#66C2C4').fontSize(10).font('Helvetica').text('OFFICIAL VERIFIABLE EXAMINATION RESULT REPORT', 48, 56);
    doc.fillColor('#CBD5E1').fontSize(9).text(institution, 48, 72);

    // QR Code top right
    doc.rect(doc.page.width - 138, 12, 90, 90).fill('#FFFFFF');
    doc.image(qrBuffer, doc.page.width - 134, 16, { width: 82, height: 82 });

    doc.moveDown(4.5);
    doc.fillColor('#161B22').fontSize(16).font('Helvetica-Bold').text(attempt.exam_title, 48, 120);
    doc.fillColor('#525B65').fontSize(10).font('Helvetica').text(`Exam Code: ${attempt.exam_code}   |   Verification ID: ${verification.verification_code}`, 48, 144);

    // Candidate & Score summary box
    doc.roundedRect(48, 170, doc.page.width - 96, 98, 6).strokeColor('#D6D3CD').lineWidth(1).stroke();
    doc.fillColor('#525B65').fontSize(9).font('Helvetica-Bold').text('CANDIDATE INFORMATION', 64, 184);
    doc.fillColor('#161B22').fontSize(11).font('Helvetica').text(attempt.full_name, 64, 200);
    doc.fillColor('#525B65').fontSize(9.5).text(`Roll Number: ${attempt.roll_number ?? 'N/A'}`, 64, 218);
    doc.text(`Department: ${attempt.department ?? 'General'}`, 64, 234);
    doc.text(`Submitted: ${attempt.submitted_at ? new Date(attempt.submitted_at).toUTCString() : 'Auto-finalized'}`, 64, 250);

    const pct = attempt.max_possible_score > 0 ? Math.round((attempt.total_score / attempt.max_possible_score) * 100) : 0;
    const passed = attempt.total_score >= attempt.passing_marks;
    doc.fillColor('#525B65').fontSize(9).font('Helvetica-Bold').text('PERFORMANCE SUMMARY', 340, 184);
    doc.fillColor('#0D7377').fontSize(22).font('Helvetica-Bold').text(`${roundScore(attempt.total_score)} / ${roundScore(attempt.max_possible_score)}`, 340, 200);
    doc.fillColor(passed ? '#15803D' : '#B91C1C').fontSize(11).font('Helvetica-Bold').text(`${pct}%  —  ${passed ? 'PASSED' : 'DID NOT PASS'}`, 340, 228);
    doc.fillColor('#525B65').fontSize(9).font('Helvetica').text(`Objective: ${roundScore(attempt.objective_score)}   |   Written: ${roundScore(attempt.written_score)}`, 340, 248);

    // Question breakdown table
    let y = 294;
    doc.fillColor('#161B22').fontSize(12).font('Helvetica-Bold').text('Question-by-Question Evaluation', 48, y);
    y += 22;

    doc.rect(48, y, doc.page.width - 96, 22).fill('#F0EFEA');
    doc.fillColor('#161B22').fontSize(9).font('Helvetica-Bold');
    doc.text('#', 56, y + 7);
    doc.text('Topic & Type', 80, y + 7);
    doc.text('Feedback', 235, y + 7);
    doc.text('Marks', 480, y + 7);
    y += 28;

    for (const item of breakdown) {
      if (y > doc.page.height - 120) {
        doc.addPage();
        y = 56;
      }
      doc.fillColor('#161B22').fontSize(9).font('Helvetica-Bold').text(`Q${item.display_order}`, 56, y);
      doc.font('Helvetica').text(`${item.category} (${item.question_type.replace('_', ' ')})`, 80, y, { width: 145 });
      doc.fillColor('#525B65').text(item.grader_feedback || 'Evaluated', 235, y, { width: 230 });
      const earned = item.awarded_marks !== null && item.awarded_marks !== undefined ? roundScore(item.awarded_marks) : 'Pending';
      doc.fillColor('#161B22').font('Helvetica-Bold').text(`${earned} / ${item.marks}`, 480, y);
      y += 30;
      doc.moveTo(48, y - 6).lineTo(doc.page.width - 48, y - 6).strokeColor('#E6E4DE').lineWidth(0.5).stroke();
    }

    // Verification footer
    const footerY = Math.max(y + 24, doc.page.height - 108);
    doc.roundedRect(48, footerY, doc.page.width - 96, 62, 5).fill('#F6F5F2');
    doc.fillColor('#161B22').fontSize(9).font('Helvetica-Bold').text('AUTHENTICITY & PRIVACY VERIFICATION', 60, footerY + 12);
    doc.fillColor('#525B65').fontSize(8.5).font('Helvetica').text(
      `Verify this report online using code ${verification.verification_code} or scan the QR code above. Submission Receipt Hash: ${attempt.receipt_hash ?? 'N/A'}. Public verification displays only privacy-masked metadata.`,
      60,
      footerY + 28,
      { width: doc.page.width - 120 }
    );

    doc.end();
  });

  return {
    buffer,
    verification,
    filename: `Nigran360-Result-${attempt.exam_code}-${attempt.roll_number ?? attemptId.slice(0, 6)}.pdf`,
  };
}

export async function generateExamSummaryReportPdf(
  db: Database.Database,
  examId: string,
  issuedBy: string,
  publicBaseUrl: string
): Promise<{ buffer: Buffer; verification: VerificationRecord; filename: string }> {
  const exam = db.prepare(`SELECT * FROM examinations WHERE id = ?`).get(examId) as any;
  if (!exam) throw new Error('Examination not found.');

  const attempts = db
    .prepare(`
      SELECT a.*, u.full_name, u.roll_number, u.department
      FROM attempts a
      JOIN users u ON u.id = a.candidate_id
      WHERE a.examination_id = ? AND a.status IN ('submitted', 'auto_finalized', 'graded')
      ORDER BY a.total_score DESC
    `)
    .all(examId) as Array<any>;

  const verification = getOrCreateExamSummaryVerification(db, examId, issuedBy);
  const verifyUrl = `${publicBaseUrl.replace(/\/$/, '')}/?verify=${encodeURIComponent(verification.verification_code)}`;
  const qrBuffer = await QRCode.toBuffer(verifyUrl, { width: 140, margin: 1 });

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.rect(0, 0, doc.page.width, 96).fill('#161B22');
    doc.fillColor('#FFFFFF').fontSize(22).font('Helvetica-Bold').text('NIGRAN 360', 48, 28);
    doc.fillColor('#66C2C4').fontSize(10).font('Helvetica').text('OFFICIAL EXAMINATION PERFORMANCE SUMMARY', 48, 56);
    doc.fillColor('#CBD5E1').fontSize(9).text(`Verification Code: ${verification.verification_code}`, 48, 72);

    doc.rect(doc.page.width - 138, 12, 90, 90).fill('#FFFFFF');
    doc.image(qrBuffer, doc.page.width - 134, 16, { width: 82, height: 82 });

    doc.fillColor('#161B22').fontSize(16).font('Helvetica-Bold').text(exam.title, 48, 120);
    doc.fillColor('#525B65').fontSize(10).font('Helvetica').text(
      `Code: ${exam.code}   |   Total Marks: ${exam.total_marks}   |   Passing Marks: ${exam.passing_marks}   |   Submissions: ${attempts.length}`,
      48, 144
    );

    const avg = attempts.length > 0 ? roundScore(attempts.reduce((s, a) => s + a.total_score, 0) / attempts.length) : 0;
    const passCount = attempts.filter((a) => a.total_score >= exam.passing_marks).length;
    const passRate = attempts.length > 0 ? Math.round((passCount / attempts.length) * 100) : 0;

    doc.roundedRect(48, 170, doc.page.width - 96, 60, 6).fill('#F6F5F2');
    doc.fillColor('#161B22').fontSize(11).font('Helvetica-Bold').text(`Mean Score: ${avg} / ${exam.total_marks}`, 68, 188);
    doc.text(`Pass Rate: ${passRate}% (${passCount}/${attempts.length})`, 255, 188);
    doc.text(`Status: ${exam.status.toUpperCase()}`, 430, 188);

    let y = 252;
    doc.fillColor('#161B22').fontSize(12).font('Helvetica-Bold').text('Candidate Score Ledger', 48, y);
    y += 22;

    doc.rect(48, y, doc.page.width - 96, 22).fill('#F0EFEA');
    doc.fillColor('#161B22').fontSize(9).font('Helvetica-Bold');
    doc.text('Candidate', 56, y + 7);
    doc.text('Roll No.', 215, y + 7);
    doc.text('Objective', 310, y + 7);
    doc.text('Written', 380, y + 7);
    doc.text('Total', 440, y + 7);
    doc.text('Outcome', 495, y + 7);
    y += 28;

    for (const a of attempts) {
      if (y > doc.page.height - 90) {
        doc.addPage();
        y = 56;
      }
      const passed = a.total_score >= exam.passing_marks;
      doc.fillColor('#161B22').fontSize(9).font('Helvetica').text(a.full_name, 56, y, { width: 150 });
      doc.fillColor('#525B65').text(a.roll_number ?? '—', 215, y);
      doc.text(`${roundScore(a.objective_score)}`, 310, y);
      doc.text(`${roundScore(a.written_score)}`, 380, y);
      doc.fillColor('#161B22').font('Helvetica-Bold').text(`${roundScore(a.total_score)} / ${exam.total_marks}`, 440, y);
      doc.fillColor(passed ? '#15803D' : '#B91C1C').text(passed ? 'Passed' : 'Below Pass', 495, y);
      y += 24;
      doc.moveTo(48, y - 4).lineTo(doc.page.width - 48, y - 4).strokeColor('#E6E4DE').lineWidth(0.5).stroke();
    }

    doc.end();
  });

  return {
    buffer,
    verification,
    filename: `Nigran360-Exam-Summary-${exam.code}.pdf`,
  };
}

export async function generateQrDataUrl(verifyUrl: string): Promise<string> {
  return QRCode.toDataURL(verifyUrl, {
    width: 220,
    margin: 1,
    color: { dark: '#161B22', light: '#FFFFFF' },
  });
}
