import { createContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatClock } from '@/lib/lab';
import { proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { ExamAttempt, ExamProgress } from '@/types/proxmox';

/** The student's own view of a task. Not a grade. */
export type Mark = 'done' | 'review';

export interface ExamSession {
  endsAt: number;
  minutes: number;
  /** The lab (Proxmox pool) this exam uses; '' = machines outside any pool. Missing in sessions saved before labs. */
  pool?: string;
  /** Who started it: lab computers are shared, and the next student must not land in this exam. */
  user?: string;
  paperId?: number;
  /** Its row in the exam history; missing when the server couldn't be reached at the start. */
  attemptId?: number;
  /** Per-attempt randomized template parameters (`{{NAME}}`). */
  params?: Record<string, string> | null;
  /** By task position in the paper. */
  marks?: Record<number, Mark>;
  /** Tasks in the paper, kept for when its text can't be loaded. */
  tasksTotal?: number;
  /** Continued from another computer: what was saved there, which stands until something is marked here. */
  resumed?: ExamProgress;
}

const KEY = 'exam_session';
const listeners = new Set<() => void>();

function subscribe(l: () => void) {
  listeners.add(l);
  window.addEventListener('storage', l); // another tab started or ended it
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', l);
  };
}
const read = () => localStorage.getItem(KEY);

function parse(raw: string | null): ExamSession | null {
  try {
    const s = JSON.parse(raw ?? 'null') as ExamSession | null;
    return s && Number.isFinite(s.endsAt) && Number.isFinite(s.minutes) ? s : null;
  } catch {
    return null;
  }
}

export function saveExam(s: ExamSession | null): void {
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

/** Set or clear one task's mark on the running exam. */
export function markTask(index: number, mark: Mark | null): void {
  const s = parse(read());
  if (!s) return;
  const marks = { ...s.marks };
  if (mark) marks[index] = mark;
  else delete marks[index];
  saveExam({ ...s, marks });
}

/** The exam this account has running, or null. */
export function useExamSession(): ExamSession | null {
  const username = useAuthStore((s) => s.username);
  const raw = useSyncExternalStore(subscribe, read);
  return useMemo(() => {
    const s = parse(raw);
    return s && (s.user === undefined || s.user === username) ? s : null;
  }, [raw, username]);
}

export function countMarks(marks: ExamSession['marks'], total: number) {
  // An instructor may shorten the paper mid-exam: marks past its end no longer count.
  const live = Object.entries(marks ?? {}).filter(([i]) => Number(i) < total);
  return { done: live.filter(([, m]) => m === 'done').length, review: live.filter(([, m]) => m === 'review').length };
}

/** The counts to save. Never fewer than what is known, just because the paper or the other computer's marks aren't here. */
export function examProgress(exam: ExamSession, loadedTasks: number): ExamProgress {
  if (exam.resumed && !exam.marks) return exam.resumed;
  const tasksTotal = loadedTasks || exam.tasksTotal || 0;
  const { done, review } = countMarks(exam.marks, tasksTotal);
  return { tasksTotal, tasksDone: done, tasksReview: review };
}

/** What the reader puts beside the heading on a given line of a question paper. Here, not in the lazy Markdown chunk. */
export const TaskSlot = createContext<((line: number) => ReactNode) | null>(null);

/** "3:00" for 180 minutes. */
export const hm = (minutes: number) => formatClock(minutes * 60).slice(0, -3);

/** This account's saved attempts, newest first. Polls fast while an exam is being auto-graded. */
export function useMyExams() {
  const username = useAuthStore((s) => s.username);
  const canUseLab = useAuthStore((s) => s.isStudent || s.hasPveAdmin);
  return useQuery({
    queryKey: ['exams', username],
    queryFn: () => proxmoxApi.exams(),
    enabled: username !== null && canUseLab,
    refetchInterval: (q) =>
      q.state.data?.some((a) => a.grade_state === 'queued' || a.grade_state === 'running') ? 4000 : false,
  });
}

/** Whether an attempt is still running, and how long it ran. */
export function attemptTime(a: ExamAttempt, now: number) {
  const live = !a.ended_at && Date.parse(a.ends_at) > now;
  const end = live ? now : Date.parse(a.ended_at ?? a.ends_at);
  return { live, usedSeconds: Math.max(0, (end - Date.parse(a.started_at)) / 1000) };
}

export function describeMarks(
  a: Pick<ExamAttempt, 'tasks_total' | 'tasks_done' | 'tasks_review' | 'grade_state' | 'grade'>,
): string {
  if (a.grade_state === 'queued' || a.grade_state === 'running') return 'Checking work…';
  if (a.grade_state === 'done' && a.grade) {
    return `${a.grade.score} / ${a.grade.maxScore} · ${a.grade.passed ? 'Pass' : 'Did not pass'}`;
  }
  if (a.grade_state === 'error') return 'Not graded';
  return a.tasks_total
    ? `${a.tasks_done} of ${a.tasks_total} tasks done${a.tasks_review ? `, ${a.tasks_review} to review` : ''}`
    : 'Tasks not tracked';
}
