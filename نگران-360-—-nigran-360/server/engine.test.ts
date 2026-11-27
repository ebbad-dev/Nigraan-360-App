import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gradeObjectiveQuestion,
  validateWrittenMark,
  computeRemainingSeconds,
  isAttemptExpired,
  validateExamTransition,
  evaluatePrePublicationChecklist,
  validateBulkImport,
  computeQuestionAnalytics,
  maskCandidateName,
  type SnapshotQuestion,
} from './engine';

test('single_mcq grading handles correct, wrong with negative penalty, and unanswered', () => {
  const q: SnapshotQuestion = {
    id: 's1',
    question_id: 'q1',
    question_type: 'single_mcq',
    prompt: 'Test MCQ',
    options: [
      { id: 'opt_1', label: 'A' },
      { id: 'opt_2', label: 'B' },
    ],
    correct_option_ids: ['opt_1'],
    marks: 2,
    negative_marks: 0.5,
    partial_credit: false,
  };

  assert.equal(gradeObjectiveQuestion(q, { selected_option_ids: ['opt_1'] }).awarded_marks, 2);
  assert.equal(gradeObjectiveQuestion(q, { selected_option_ids: ['opt_2'] }).awarded_marks, -0.5);
  assert.equal(gradeObjectiveQuestion(q, { selected_option_ids: [] }).awarded_marks, 0);
});

test('multi_select grading accurately computes exact match and partial credit', () => {
  const q: SnapshotQuestion = {
    id: 's2',
    question_id: 'q2',
    question_type: 'multi_select',
    prompt: 'Test Multi',
    options: [
      { id: 'opt_1', label: 'A' },
      { id: 'opt_2', label: 'B' },
      { id: 'opt_3', label: 'C' },
      { id: 'opt_4', label: 'D' },
    ],
    correct_option_ids: ['opt_1', 'opt_2', 'opt_4'],
    marks: 3,
    negative_marks: 0,
    partial_credit: true,
  };

  assert.equal(gradeObjectiveQuestion(q, { selected_option_ids: ['opt_4', 'opt_1', 'opt_2'] }).awarded_marks, 3);
  assert.equal(gradeObjectiveQuestion(q, { selected_option_ids: ['opt_1', 'opt_2'] }).awarded_marks, 2);
  // 2 correct - 1 wrong = 1 mark
  assert.equal(gradeObjectiveQuestion(q, { selected_option_ids: ['opt_1', 'opt_2', 'opt_3'] }).awarded_marks, 1);
  // Clamped at 0 minimum
  assert.equal(gradeObjectiveQuestion(q, { selected_option_ids: ['opt_3'] }).awarded_marks, 0);
});

test('written mark validation enforces bounds [0, maxMarks]', () => {
  assert.equal(validateWrittenMark(3.5, 5).valid, true);
  assert.equal(validateWrittenMark(-1, 5).valid, false);
  assert.equal(validateWrittenMark(5.5, 5).valid, false);
  assert.equal(validateWrittenMark(Number.NaN, 5).valid, false);
});

test('server-authoritative deadline calculations never return negative seconds', () => {
  const now = 1_700_000_000_000;
  const futureDeadline = new Date(now + 125_000).toISOString();
  const pastDeadline = new Date(now - 10_000).toISOString();

  assert.equal(computeRemainingSeconds(futureDeadline, now), 125);
  assert.equal(isAttemptExpired(futureDeadline, now), false);
  assert.equal(computeRemainingSeconds(pastDeadline, now), 0);
  assert.equal(isAttemptExpired(pastDeadline, now), true);
});

test('examination lifecycle transition state machine enforces valid states', () => {
  assert.equal(validateExamTransition('draft', 'published').valid, true);
  assert.equal(validateExamTransition('draft', 'completed').valid, false);
  assert.equal(validateExamTransition('published', 'ongoing').valid, true);
  assert.equal(validateExamTransition('completed', 'draft').valid, false);
});

test('pre-publication review catches marks mismatch and missing questions', () => {
  const now = Date.now();
  const blocked = evaluatePrePublicationChecklist({
    title: 'Test Exam',
    instructions: 'Follow all examination rules carefully.',
    durationMinutes: 45,
    startWindow: new Date(now).toISOString(),
    endWindow: new Date(now + 120 * 60000).toISOString(),
    totalMarks: 10,
    passingMarks: 5,
    assignedQuestionMarksSum: 6,
    assignedQuestionCount: 2,
    enrolledCount: 5,
  });
  assert.equal(blocked.readyToPublish, false);

  const ready = evaluatePrePublicationChecklist({
    title: 'Test Exam',
    instructions: 'Follow all examination rules carefully.',
    durationMinutes: 45,
    startWindow: new Date(now).toISOString(),
    endWindow: new Date(now + 120 * 60000).toISOString(),
    totalMarks: 10,
    passingMarks: 5,
    assignedQuestionMarksSum: 10,
    assignedQuestionCount: 4,
    enrolledCount: 5,
  });
  assert.equal(ready.readyToPublish, true);
});

test('bulk CSV import detects duplicates, validates schema, and produces row-level errors', () => {
  const csv = `full_name,email,roll_number,department
Sara Ali,sara@edu.org,CS-101,CS
Existing User,existing@edu.org,CS-102,CS
Bad Row,invalid-email,,CS`;

  const preview = validateBulkImport('candidates', 'csv', csv, new Set(['existing@edu.org']));
  assert.equal(preview.totalRows, 3);
  assert.equal(preview.validCount, 1);
  assert.equal(preview.duplicateCount, 1);
  assert.equal(preview.errorCount, 1);
  assert.equal(preview.rows[0].status, 'valid');
  assert.equal(preview.rows[1].status, 'duplicate');
  assert.equal(preview.rows[2].status, 'error');
});

test('question analytics computes skip rate, incorrect rate, and observed difficulty index', () => {
  const rows = computeQuestionAnalytics([
    {
      question_id: 'q1',
      prompt: 'Sample Q',
      category: 'CS',
      question_type: 'single_mcq',
      intended_difficulty: 'easy',
      max_marks: 2,
      answered: true,
      awarded_marks: 2,
      is_correct: true,
    },
    {
      question_id: 'q1',
      prompt: 'Sample Q',
      category: 'CS',
      question_type: 'single_mcq',
      intended_difficulty: 'easy',
      max_marks: 2,
      answered: true,
      awarded_marks: 0,
      is_correct: false,
    },
    {
      question_id: 'q1',
      prompt: 'Sample Q',
      category: 'CS',
      question_type: 'single_mcq',
      intended_difficulty: 'easy',
      max_marks: 2,
      answered: false,
      awarded_marks: 0,
      is_correct: false,
    },
  ]);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].skip_rate, 33.33);
  assert.equal(rows[0].incorrect_rate, 33.33);
  assert.equal(rows[0].observed_difficulty_index, 0.33);
  assert.equal(rows[0].observed_difficulty_label, 'Challenging');
});

test('privacy-safe candidate name masking hides personal name characters', () => {
  assert.equal(maskCandidateName('Ayesha Khan'), 'A***** K***');
});
