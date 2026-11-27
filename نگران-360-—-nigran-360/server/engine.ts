export type QuestionType = 'single_mcq' | 'multi_select' | 'written';
export type DifficultyLevel = 'easy' | 'medium' | 'hard';
export type ExamStatus = 'draft' | 'published' | 'ongoing' | 'completed';

export interface QuestionOption {
  id: string;
  label: string;
  is_correct?: boolean;
}

export interface SnapshotQuestion {
  id: string;
  question_id: string;
  question_type: QuestionType;
  prompt: string;
  options: QuestionOption[];
  correct_option_ids: string[];
  marks: number;
  negative_marks: number;
  partial_credit: boolean;
}

export interface SubmittedAnswerInput {
  selected_option_ids?: string[];
  written_text?: string;
}

export interface ObjectiveGradeResult {
  is_auto_graded: boolean;
  is_correct: boolean | null;
  awarded_marks: number | null;
  feedback: string;
}

/**
 * Pure objective grading engine supporting:
 * - single_mcq: full marks if exact option matches; optional negative marks if wrong; 0 if unanswered.
 * - multi_select: exact match gets full marks; if partial_credit enabled, proportional positive minus wrong penalty clamped to [0, marks]; if not partial, all-or-nothing with optional negative marks.
 * - written: returns pending manual review (is_auto_graded: false).
 */
export function gradeObjectiveQuestion(
  snapshot: SnapshotQuestion,
  answer: SubmittedAnswerInput | null | undefined
): ObjectiveGradeResult {
  if (snapshot.question_type === 'written') {
    return {
      is_auto_graded: false,
      is_correct: null,
      awarded_marks: null,
      feedback: 'Pending manual examiner evaluation.',
    };
  }

  const selected = Array.from(new Set(answer?.selected_option_ids ?? [])).sort();
  const correct = Array.from(new Set(snapshot.correct_option_ids ?? [])).sort();

  if (selected.length === 0) {
    return {
      is_auto_graded: true,
      is_correct: false,
      awarded_marks: 0,
      feedback: 'Unanswered.',
    };
  }

  if (snapshot.question_type === 'single_mcq') {
    const exact = selected.length === 1 && correct.length === 1 && selected[0] === correct[0];
    if (exact) {
      return {
        is_auto_graded: true,
        is_correct: true,
        awarded_marks: roundScore(snapshot.marks),
        feedback: 'Correct selection.',
      };
    }
    const penalty = snapshot.negative_marks > 0 ? -Math.abs(snapshot.negative_marks) : 0;
    return {
      is_auto_graded: true,
      is_correct: false,
      awarded_marks: roundScore(penalty),
      feedback: penalty < 0 ? `Incorrect (${penalty} negative marking applied).` : 'Incorrect selection.',
    };
  }

  // multi_select
  const exactMatch =
    selected.length === correct.length && selected.every((id, idx) => id === correct[idx]);
  if (exactMatch) {
    return {
      is_auto_graded: true,
      is_correct: true,
      awarded_marks: roundScore(snapshot.marks),
      feedback: 'All correct options selected.',
    };
  }

  if (snapshot.partial_credit && correct.length > 0) {
    const correctSet = new Set(correct);
    let hits = 0;
    let wrongPicks = 0;
    for (const id of selected) {
      if (correctSet.has(id)) hits += 1;
      else wrongPicks += 1;
    }
    const unitValue = snapshot.marks / correct.length;
    const raw = hits * unitValue - wrongPicks * unitValue;
    const clamped = Math.max(0, Math.min(snapshot.marks, raw));
    return {
      is_auto_graded: true,
      is_correct: false,
      awarded_marks: roundScore(clamped),
      feedback: `Partial credit: ${hits}/${correct.length} correct, ${wrongPicks} incorrect.`,
    };
  }

  const penalty = snapshot.negative_marks > 0 ? -Math.abs(snapshot.negative_marks) : 0;
  return {
    is_auto_graded: true,
    is_correct: false,
    awarded_marks: roundScore(penalty),
    feedback: 'Selection did not match all required options.',
  };
}

export function roundScore(val: number): number {
  return Math.round(val * 100) / 100;
}

export function validateWrittenMark(
  awarded: number,
  maxMarks: number
): { valid: boolean; error?: string } {
  if (!Number.isFinite(awarded)) {
    return { valid: false, error: 'Awarded mark must be a finite number.' };
  }
  if (awarded < 0) {
    return { valid: false, error: 'Awarded mark cannot be negative.' };
  }
  if (awarded > maxMarks) {
    return { valid: false, error: `Awarded mark (${awarded}) exceeds maximum marks (${maxMarks}).` };
  }
  return { valid: true };
}

/**
 * Server-authoritative timer math.
 * Deadlines are never extended by client outages.
 */
export function computeRemainingSeconds(deadlineIso: string, serverNowMs = Date.now()): number {
  const deadlineMs = new Date(deadlineIso).getTime();
  if (!Number.isFinite(deadlineMs)) return 0;
  return Math.max(0, Math.floor((deadlineMs - serverNowMs) / 1000));
}

export function isAttemptExpired(deadlineIso: string, serverNowMs = Date.now()): boolean {
  const deadlineMs = new Date(deadlineIso).getTime();
  return serverNowMs >= deadlineMs;
}

/**
 * Valid examination lifecycle transitions.
 */
const ALLOWED_TRANSITIONS: Record<ExamStatus, ExamStatus[]> = {
  draft: ['published'],
  published: ['ongoing', 'completed', 'draft'],
  ongoing: ['completed'],
  completed: [],
};

export function validateExamTransition(current: ExamStatus, next: ExamStatus): { valid: boolean; reason?: string } {
  if (current === next) return { valid: true };
  if (ALLOWED_TRANSITIONS[current]?.includes(next)) {
    return { valid: true };
  }
  return {
    valid: false,
    reason: `Cannot transition examination from '${current}' to '${next}'.`,
  };
}

export interface PrePubCheckItem {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
  severity: 'blocking' | 'warning';
}

export function evaluatePrePublicationChecklist(params: {
  title: string;
  instructions: string;
  durationMinutes: number;
  startWindow: string;
  endWindow: string;
  totalMarks: number;
  passingMarks: number;
  assignedQuestionMarksSum: number;
  assignedQuestionCount: number;
  enrolledCount: number;
}): { readyToPublish: boolean; checks: PrePubCheckItem[] } {
  const startMs = new Date(params.startWindow).getTime();
  const endMs = new Date(params.endWindow).getTime();
  const windowMinutes = (endMs - startMs) / 60000;

  const checks: PrePubCheckItem[] = [
    {
      key: 'title_instructions',
      label: 'Title and candidate instructions provided',
      passed: params.title.trim().length >= 3 && params.instructions.trim().length >= 10,
      detail: params.instructions.trim().length >= 10
        ? 'Clear examination instructions are configured.'
        : 'Add at least 10 characters of instructions before publishing.',
      severity: 'blocking',
    },
    {
      key: 'questions_assigned',
      label: 'At least one question assigned',
      passed: params.assignedQuestionCount > 0,
      detail: `${params.assignedQuestionCount} question(s) assigned.`,
      severity: 'blocking',
    },
    {
      key: 'marks_alignment',
      label: 'Assigned question marks match total marks',
      passed: Math.abs(params.assignedQuestionMarksSum - params.totalMarks) < 0.01,
      detail: `Assigned sum ${params.assignedQuestionMarksSum} vs configured total ${params.totalMarks}.`,
      severity: 'blocking',
    },
    {
      key: 'schedule_window',
      label: 'Access window accommodates exam duration',
      passed: Number.isFinite(startMs) && Number.isFinite(endMs) && windowMinutes >= params.durationMinutes,
      detail:
        windowMinutes >= params.durationMinutes
          ? `Window spans ${Math.round(windowMinutes)} min for a ${params.durationMinutes}-min exam.`
          : 'End window must be later than start window by at least the exam duration.',
      severity: 'blocking',
    },
    {
      key: 'passing_threshold',
      label: 'Passing marks within valid bounds',
      passed: params.passingMarks >= 0 && params.passingMarks <= params.totalMarks,
      detail: `Passing threshold set to ${params.passingMarks} / ${params.totalMarks}.`,
      severity: 'blocking',
    },
    {
      key: 'candidates_enrolled',
      label: 'Candidates enrolled',
      passed: params.enrolledCount > 0,
      detail:
        params.enrolledCount > 0
          ? `${params.enrolledCount} candidate(s) currently enrolled.`
          : 'No candidates enrolled yet — you may enroll before or after publishing.',
      severity: 'warning',
    },
  ];

  const readyToPublish = checks.filter((c) => c.severity === 'blocking').every((c) => c.passed);
  return { readyToPublish, checks };
}

/**
 * Privacy-safe name masking for public verification endpoint (Req 4.6).
 * E.g. "Ayesha Khan" -> "A***** K***"
 */
export function maskCandidateName(fullName: string): string {
  return fullName
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => {
      if (part.length <= 1) return '*';
      return part[0] + '*'.repeat(Math.min(5, part.length - 1));
    })
    .join(' ');
}

/**
 * Simple RFC-4180 compliant CSV parser supporting quoted fields and commas inside quotes.
 */
export function parseCsvRecords(rawCsv: string): Record<string, string>[] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  const text = rawCsv.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) return [];

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        currentField += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }
  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  return rows.slice(1).map((cols) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? '';
    });
    return obj;
  });
}

export interface ImportRowValidation {
  rowNumber: number;
  status: 'valid' | 'duplicate' | 'error';
  errors: string[];
  data: Record<string, unknown>;
}

export interface ImportPreviewResult {
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  errorCount: number;
  rows: ImportRowValidation[];
}

export function validateBulkImport(
  importType: 'candidates' | 'questions',
  format: 'csv' | 'json',
  rawContent: string,
  existingKeys: Set<string>
): ImportPreviewResult {
  let rawRecords: Record<string, unknown>[] = [];
  if (format === 'json') {
    const parsed = JSON.parse(rawContent);
    if (!Array.isArray(parsed)) {
      throw new Error('JSON import must be an array of records.');
    }
    rawRecords = parsed as Record<string, unknown>[];
  } else {
    rawRecords = parseCsvRecords(rawContent);
  }

  const seenInBatch = new Set<string>();
  const rows: ImportRowValidation[] = [];

  rawRecords.forEach((rec, index) => {
    const rowNumber = index + 1;
    const errors: string[] = [];

    if (importType === 'candidates') {
      const email = String(rec.email ?? '').trim().toLowerCase();
      const fullName = String(rec.full_name ?? rec.name ?? '').trim();
      const rollNumber = String(rec.roll_number ?? rec.roll_no ?? '').trim();
      const department = String(rec.department ?? 'General Studies').trim();

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        errors.push('Invalid or missing email address.');
      }
      if (fullName.length < 2) {
        errors.push('Full name must be at least 2 characters.');
      }
      if (!rollNumber) {
        errors.push('Roll number is required.');
      }

      const dupKey = email || rollNumber;
      const isDuplicate =
        errors.length === 0 && (existingKeys.has(email) || seenInBatch.has(dupKey));
      if (errors.length === 0) seenInBatch.add(dupKey);

      rows.push({
        rowNumber,
        status: errors.length > 0 ? 'error' : isDuplicate ? 'duplicate' : 'valid',
        errors: isDuplicate ? ['Duplicate candidate email already exists in system or file.'] : errors,
        data: { email, full_name: fullName, roll_number: rollNumber, department },
      });
    } else {
      const prompt = String(rec.prompt ?? '').trim();
      const category = String(rec.category ?? 'General').trim();
      const topic = String(rec.topic ?? 'Core').trim();
      const difficulty = String(rec.difficulty ?? 'medium').toLowerCase() as DifficultyLevel;
      const questionType = String(rec.question_type ?? 'single_mcq').toLowerCase() as QuestionType;
      const marks = Number(rec.marks ?? 2);
      const negativeMarks = Number(rec.negative_marks ?? 0);
      const partialCredit = String(rec.partial_credit ?? 'false').toLowerCase() === 'true';

      if (prompt.length < 8) errors.push('Question prompt must be at least 8 characters.');
      if (!['easy', 'medium', 'hard'].includes(difficulty)) {
        errors.push(`Difficulty must be easy, medium, or hard (got '${difficulty}').`);
      }
      if (!['single_mcq', 'multi_select', 'written'].includes(questionType)) {
        errors.push(`Question type must be single_mcq, multi_select, or written.`);
      }
      if (!Number.isFinite(marks) || marks <= 0) {
        errors.push('Marks must be a positive number.');
      }

      let options: QuestionOption[] = [];
      let correctOptionIds: string[] = [];

      if (questionType !== 'written') {
        if (Array.isArray(rec.options)) {
          options = (rec.options as unknown[]).map((o, i) => {
            if (typeof o === 'string') return { id: `opt_${i + 1}`, label: o };
            const obj = o as { id?: string; label?: string };
            return { id: obj.id ?? `opt_${i + 1}`, label: String(obj.label ?? '') };
          });
        } else if (typeof rec.options === 'string' && rec.options.trim()) {
          options = rec.options
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((label, i) => ({ id: `opt_${i + 1}`, label }));
        }

        if (Array.isArray(rec.correct_option_ids)) {
          correctOptionIds = (rec.correct_option_ids as unknown[]).map(String);
        } else if (typeof rec.correct_options === 'string' && rec.correct_options.trim()) {
          correctOptionIds = rec.correct_options
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean);
        } else if (typeof rec.correct_option_ids === 'string' && rec.correct_option_ids.trim()) {
          correctOptionIds = rec.correct_option_ids
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean);
        }

        if (options.length < 2) {
          errors.push('Objective questions require at least 2 options (separate with | in CSV).');
        }
        const validIds = new Set(options.map((o) => o.id));
        if (correctOptionIds.length === 0) {
          errors.push('At least one correct option ID (e.g. opt_1) is required.');
        } else if (!correctOptionIds.every((id) => validIds.has(id))) {
          errors.push('Correct option IDs must match option IDs (opt_1, opt_2, ...).');
        }
        if (questionType === 'single_mcq' && correctOptionIds.length > 1) {
          errors.push('Single-answer MCQ cannot have multiple correct options.');
        }
      }

      const normPrompt = prompt.toLowerCase();
      const isDuplicate =
        errors.length === 0 && (existingKeys.has(normPrompt) || seenInBatch.has(normPrompt));
      if (errors.length === 0) seenInBatch.add(normPrompt);

      rows.push({
        rowNumber,
        status: errors.length > 0 ? 'error' : isDuplicate ? 'duplicate' : 'valid',
        errors: isDuplicate ? ['Duplicate question prompt already exists in bank or file.'] : errors,
        data: {
          prompt,
          category,
          topic,
          difficulty,
          question_type: questionType,
          marks,
          negative_marks: Number.isFinite(negativeMarks) ? negativeMarks : 0,
          partial_credit: partialCredit,
          options,
          correct_option_ids: correctOptionIds,
          rubric: String(rec.rubric ?? '').trim(),
        },
      });
    }
  });

  return {
    totalRows: rows.length,
    validCount: rows.filter((r) => r.status === 'valid').length,
    duplicateCount: rows.filter((r) => r.status === 'duplicate').length,
    errorCount: rows.filter((r) => r.status === 'error').length,
    rows,
  };
}

export interface QuestionAnalyticsRow {
  question_id: string;
  prompt: string;
  category: string;
  question_type: QuestionType;
  intended_difficulty: DifficultyLevel;
  max_marks: number;
  total_attempts: number;
  skipped_count: number;
  skip_rate: number;
  correct_count: number;
  incorrect_count: number;
  incorrect_rate: number;
  average_marks: number;
  observed_difficulty_index: number; // 0.0 (hardest) to 1.0 (easiest)
  observed_difficulty_label: 'Easy' | 'Moderate' | 'Challenging';
}

export function computeQuestionAnalytics(
  records: Array<{
    question_id: string;
    prompt: string;
    category: string;
    question_type: QuestionType;
    intended_difficulty: DifficultyLevel;
    max_marks: number;
    answered: boolean;
    awarded_marks: number | null;
    is_correct: boolean | null;
  }>
): QuestionAnalyticsRow[] {
  const grouped = new Map<string, typeof records>();
  for (const r of records) {
    const list = grouped.get(r.question_id) ?? [];
    list.push(r);
    grouped.set(r.question_id, list);
  }

  const results: QuestionAnalyticsRow[] = [];
  for (const [questionId, items] of grouped.entries()) {
    const sample = items[0];
    const total = items.length;
    const skipped = items.filter((i) => !i.answered).length;
    const graded = items.filter((i) => i.awarded_marks !== null);
    const totalMarksEarned = graded.reduce((sum, i) => sum + Math.max(0, i.awarded_marks ?? 0), 0);
    const avgMarks = graded.length > 0 ? roundScore(totalMarksEarned / graded.length) : 0;

    const correctCount = items.filter(
      (i) => i.is_correct === true || (i.awarded_marks !== null && i.awarded_marks >= sample.max_marks * 0.7)
    ).length;
    const incorrectCount = items.filter(
      (i) => i.answered && i.awarded_marks !== null && i.awarded_marks < sample.max_marks * 0.7
    ).length;

    const pIndex =
      graded.length > 0 && sample.max_marks > 0
        ? roundScore(totalMarksEarned / (graded.length * sample.max_marks))
        : 0;

    const observedLabel: 'Easy' | 'Moderate' | 'Challenging' =
      pIndex >= 0.75 ? 'Easy' : pIndex >= 0.45 ? 'Moderate' : 'Challenging';

    results.push({
      question_id: questionId,
      prompt: sample.prompt,
      category: sample.category,
      question_type: sample.question_type,
      intended_difficulty: sample.intended_difficulty,
      max_marks: sample.max_marks,
      total_attempts: total,
      skipped_count: skipped,
      skip_rate: total > 0 ? roundScore((skipped / total) * 100) : 0,
      correct_count: correctCount,
      incorrect_count: incorrectCount,
      incorrect_rate: total > 0 ? roundScore((incorrectCount / total) * 100) : 0,
      average_marks: avgMarks,
      observed_difficulty_index: pIndex,
      observed_difficulty_label: observedLabel,
    });
  }

  return results.sort((a, b) => b.incorrect_rate - a.incorrect_rate);
}
