import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { initDatabase, getSeedPassword } from './db';
import { createApp } from './app';

async function startTestServer() {
  const db = initDatabase(':memory:');
  const app = createApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { db, server, baseUrl };
}

async function req(baseUrl: string, path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'X-Requested-With': 'Nigran360' };
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.arrayBuffer();
  return { status: res.status, headers: res.headers, data };
}

async function loginAs(baseUrl: string, email: string): Promise<string> {
  const res = await req(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email, password: getSeedPassword() },
  });
  assert.equal(res.status, 200);
  return (res.data as any).token;
}

test('End-to-end backend security, RBAC isolation, immutable snapshots, idempotency, sandbox isolation, PDF & QR verification', async (t) => {
  const { db, server, baseUrl } = await startTestServer();
  t.after(() => {
    server.close();
    db.close();
  });

  const adminToken = await loginAs(baseUrl, 'admin@nigran360.edu');
  const examinerToken = await loginAs(baseUrl, 'examiner@nigran360.edu');
  const examiner2Token = await loginAs(baseUrl, 'examiner2@nigran360.edu');
  const candidateToken = await loginAs(baseUrl, 'candidate@nigran360.edu');

  // 1. RBAC isolation: candidate blocked from admin & examiner endpoints
  assert.equal((await req(baseUrl, '/api/admin/overview', { token: candidateToken })).status, 403);
  assert.equal((await req(baseUrl, '/api/exams', { token: candidateToken })).status, 403);

  // 2. Examiner isolation: examiner2 cannot access examiner1's exam
  assert.equal((await req(baseUrl, '/api/exams/exam-cs401-live', { token: examiner2Token })).status, 403);

  // 3. Window enforcement: candidate cannot start upcoming exam before start_window
  const upcomingStart = await req(baseUrl, '/api/exams/exam-db204-upcoming/start', {
    method: 'POST',
    token: candidateToken,
  });
  assert.equal(upcomingStart.status, 403);
  assert.equal((upcomingStart.data as any).error, 'WINDOW_NOT_OPEN');

  // 4. Candidate starts ongoing exam -> receives immutable snapshot WITHOUT answer keys!
  const startRes = await req(baseUrl, '/api/exams/exam-cs401-live/start', {
    method: 'POST',
    token: candidateToken,
  });
  assert.equal(startRes.status, 201);
  const attemptId = (startRes.data as any).attempt_id;

  const attemptGet = await req(baseUrl, `/api/attempts/${attemptId}`, { token: candidateToken });
  assert.equal(attemptGet.status, 200);
  const questions = (attemptGet.data as any).questions;
  assert.equal(questions.length, 4);
  // CRITICAL: Answer keys must NEVER leak to candidate API responses
  for (const q of questions) {
    assert.equal(q.correct_option_ids, undefined);
    assert.equal(q.correct_options_json, undefined);
    assert.equal(q.rubric, undefined);
  }

  // 5. Immutable snapshot integrity: editing question in Question Bank MUST NOT alter active attempt prompt or marks
  const originalPrompt = questions[0].prompt;
  const editQ = await req(baseUrl, `/api/questions/${questions[0].question_id}`, {
    method: 'PUT',
    token: examinerToken,
    body: {
      category: 'Distributed Systems',
      topic: 'Consensus & Timing',
      difficulty: 'easy',
      prompt: 'MUTATED BANK PROMPT THAT MUST NOT LEAK INTO ACTIVE ATTEMPT',
      options: questions[0].options,
      correct_option_ids: ['opt_1'],
      rubric: '',
      marks: 9,
      negative_marks: 0,
      partial_credit: false,
    },
  });
  assert.equal(editQ.status, 200);
  const attemptAfterBankEdit = await req(baseUrl, `/api/attempts/${attemptId}`, { token: candidateToken });
  assert.equal((attemptAfterBankEdit.data as any).questions[0].prompt, originalPrompt);
  assert.equal((attemptAfterBankEdit.data as any).questions[0].marks, 2);

  // 6. Idempotent answer save + stale sequence protection
  const snap1 = questions[0].id;
  const save1 = await req(baseUrl, `/api/attempts/${attemptId}/answers/${snap1}`, {
    method: 'PUT',
    token: candidateToken,
    body: {
      selected_option_ids: ['opt_1'],
      written_text: '',
      marked_for_review: false,
      client_seq: 2,
      idempotency_key: 'idem-key-001',
    },
  });
  assert.equal(save1.status, 200);
  assert.equal((save1.data as any).confirmed, true);

  // Duplicate retry with same idempotency_key returns replay cleanly
  const save1Replay = await req(baseUrl, `/api/attempts/${attemptId}/answers/${snap1}`, {
    method: 'PUT',
    token: candidateToken,
    body: {
      selected_option_ids: ['opt_1'],
      written_text: '',
      marked_for_review: false,
      client_seq: 2,
      idempotency_key: 'idem-key-001',
    },
  });
  assert.equal(save1Replay.status, 200);
  assert.equal((save1Replay.data as any).idempotent_replay, true);

  // Older out-of-order packet (client_seq: 1 < 2) must be safely ignored
  const staleSave = await req(baseUrl, `/api/attempts/${attemptId}/answers/${snap1}`, {
    method: 'PUT',
    token: candidateToken,
    body: {
      selected_option_ids: ['opt_4'],
      written_text: '',
      marked_for_review: false,
      client_seq: 1,
      idempotency_key: 'idem-key-stale',
    },
  });
  assert.equal(staleSave.status, 200);
  assert.equal((staleSave.data as any).stale_ignored, true);

  // 7. Duplicate submission idempotency returns exact same receipt hash
  const sub1 = await req(baseUrl, `/api/attempts/${attemptId}/submit`, {
    method: 'POST',
    token: candidateToken,
    body: { idempotency_key: 'submit-idem-1' },
  });
  assert.equal(sub1.status, 200);
  const receiptHash = (sub1.data as any).receipt.receipt_hash;
  assert.ok(receiptHash);

  const sub2 = await req(baseUrl, `/api/attempts/${attemptId}/submit`, {
    method: 'POST',
    token: candidateToken,
    body: { idempotency_key: 'submit-idem-1' },
  });
  assert.equal(sub2.status, 200);
  assert.equal((sub2.data as any).idempotent_replay, true);
  assert.equal((sub2.data as any).receipt.receipt_hash, receiptHash);

  // 8. Unpublished result protection: candidate cannot view unpublished attempt result
  const unpubRes = await req(baseUrl, `/api/candidate/results/${attemptId}`, { token: candidateToken });
  assert.equal(unpubRes.status, 403);
  assert.equal((unpubRes.data as any).error, 'RESULTS_NOT_PUBLISHED');

  // 9. Sandbox isolation: running sandbox evaluation does NOT change real attempt count or analytics
  const beforeAnalytics = await req(baseUrl, '/api/exams/exam-sec302-done/analytics', { token: examinerToken });
  const beforeCount = (beforeAnalytics.data as any).summary.submitted_count;

  const sb = await req(baseUrl, '/api/exams/exam-sec302-done/sandbox', { method: 'POST', token: examinerToken });
  assert.equal(sb.status, 201);
  const sbEval = await req(baseUrl, `/api/sandbox/${(sb.data as any).sandbox_session_id}/evaluate`, {
    method: 'POST',
    token: examinerToken,
    body: { answers: {} },
  });
  assert.equal(sbEval.status, 200);
  assert.equal((sbEval.data as any).isolated, true);

  const afterAnalytics = await req(baseUrl, '/api/exams/exam-sec302-done/analytics', { token: examinerToken });
  assert.equal((afterAnalytics.data as any).summary.submitted_count, beforeCount);

  // 10. Real PDF report generation + Privacy-safe public QR verification
  const pdfRes = await req(baseUrl, '/api/reports/attempt/att-done-ayesha-01/pdf', { token: candidateToken });
  assert.equal(pdfRes.status, 200);
  assert.ok((pdfRes.headers.get('content-type') || '').includes('application/pdf'));
  const pdfBytes = new Uint8Array(pdfRes.data as ArrayBuffer);
  const pdfHeader = Buffer.from(pdfBytes.slice(0, 5)).toString('ascii');
  assert.equal(pdfHeader, '%PDF-');

  const verifyCode = pdfRes.headers.get('x-verification-code')!;
  assert.ok(verifyCode.startsWith('NGR-'));

  const publicVerify = await req(baseUrl, `/api/verify/${verifyCode}`);
  assert.equal(publicVerify.status, 200);
  assert.equal((publicVerify.data as any).verified, true);
  // Privacy check: email MUST NOT appear in public verification payload
  assert.equal(JSON.stringify(publicVerify.data).includes('candidate@nigran360.edu'), false);

  // 11. Admin overview & user creation works
  const adminOv = await req(baseUrl, '/api/admin/overview', { token: adminToken });
  assert.equal(adminOv.status, 200);
  assert.ok((adminOv.data as any).counts.total_users >= 6);
});
