export type UserRole = 'administrator' | 'examiner' | 'candidate';
export type QuestionType = 'single_mcq' | 'multi_select' | 'written';
export type DifficultyLevel = 'easy' | 'medium' | 'hard';
export type ExamStatus = 'draft' | 'published' | 'ongoing' | 'completed';

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  department: string | null;
  roll_number: string | null;
  is_active?: number;
  created_at?: string;
}

export interface WorkspacePreferences {
  font_scale: 'standard' | 'large' | 'extra_large';
  surface_theme: 'warm_paper' | 'crisp_light' | 'high_contrast';
  navigator_position: 'right' | 'left';
  line_spacing: 'comfortable' | 'relaxed';
}

export interface QuestionOption {
  id: string;
  label: string;
}

export interface BankQuestion {
  id: string;
  category: string;
  topic: string;
  difficulty: DifficultyLevel;
  question_type: QuestionType;
  prompt: string;
  options: QuestionOption[];
  correct_option_ids: string[];
  rubric: string;
  marks: number;
  negative_marks: number;
  partial_credit: boolean;
  created_at?: string;
}

export interface ExaminationSummary {
  id: string;
  code: string;
  title: string;
  description: string;
  instructions: string;
  created_by: string;
  examiner_name?: string;
  status: ExamStatus;
  start_window: string;
  end_window: string;
  duration_minutes: number;
  total_marks: number;
  passing_marks: number;
  shuffle_questions: number;
  shuffle_options: number;
  allow_review: number;
  results_published: number;
  results_published_at: string | null;
  question_count?: number;
  assigned_marks?: number;
  enrolled_count?: number;
  active_attempt_count?: number;
  submitted_count?: number;
  pending_grading_count?: number;
}

export interface CandidateExamCard {
  id: string;
  code: string;
  title: string;
  description: string;
  instructions: string;
  status: ExamStatus;
  start_window: string;
  end_window: string;
  duration_minutes: number;
  total_marks: number;
  passing_marks: number;
  eligible: number;
  enrollment_notes: string;
  question_count: number;
  attempt_id: string | null;
  attempt_status: string | null;
  started_at: string | null;
  deadline_at: string | null;
  submitted_at: string | null;
  receipt_hash: string | null;
  grading_status: string | null;
  results_published: number;
  published_score: number | null;
  published_objective_score: number | null;
  published_written_score: number | null;
  max_possible_score: number | null;
  remaining_seconds?: number;
}

export interface AttemptQuestion {
  id: string;
  question_id: string;
  display_order: number;
  category: string;
  topic: string;
  difficulty: DifficultyLevel;
  question_type: QuestionType;
  prompt: string;
  options: QuestionOption[];
  marks: number;
  negative_marks: number;
  partial_credit: boolean;
}

export interface AnnouncementItem {
  id: string;
  title: string;
  message: string;
  priority: 'normal' | 'important';
  created_at: string;
  author_name?: string;
}

export interface VerificationInfo {
  verified: boolean;
  verification_code: string;
  report_type: 'candidate_result' | 'exam_summary';
  masked_subject: string;
  exam_title: string;
  exam_code: string;
  score_summary: string;
  outcome_label: string;
  issued_at: string;
  qr_data_url?: string;
}
