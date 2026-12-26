export interface ExamTask {
  /** 1-based line of the heading in the paper; how the rendered document finds its task. */
  line: number;
  title: string;
}

// "1. Configure the network", "7) …", "Task 3: …", "Question 4", "Q5 …" (not "2 hours of practice")
const NUMBERED = /^(?:(?:task|question|q)\s*#?\d{1,3}\b|\d{1,3}\s*[.):])/i;

/**
 * The tasks in a Markdown question paper: its numbered headings, or, when it has none, the headings at whichever
 * level below the title is used most. A paper without headings has no tasks, and nothing is tracked.
 */
export function parseTasks(markdown: string): ExamTask[] {
  const heads: (ExamTask & { level: number })[] = [];
  let fence = '';
  markdown.split(/\r?\n/).forEach((raw, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = '';
      return;
    }
    const h = fence ? null : /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (h) heads.push({ line: i + 1, level: h[1].length, title: h[2].replace(/[*_`]/g, '') });
  });

  let tasks = heads.filter((h) => NUMBERED.test(h.title));
  if (tasks.length < 2) {
    const at = (level: number) => heads.filter((h) => h.level === level);
    tasks = [2, 3, 4].map(at).reduce((best, x) => (x.length > best.length ? x : best), []);
  }
  return tasks.length < 2 ? [] : tasks.map(({ line, title }) => ({ line, title }));
}

/**
 * The exam's deadline on this device's clock. The server's deadline is what counts (the grader reboots the machines at
 * it), so shift it by how far this device's clock is from the server's, measured when `serverNow` arrived.
 */
export function localDeadline(serverEndsAt: string, serverNow: string | undefined, receivedAt: number): number {
  const ends = Date.parse(serverEndsAt);
  const now = serverNow ? Date.parse(serverNow) : NaN;
  return Number.isFinite(now) ? ends - (now - receivedAt) : ends;
}

/**
 * Substitute `{{NAME}}` tokens in a question paper's Markdown with the student's assigned attempt parameters.
 * Unknown or lowercase tokens stay untouched so unrelated brace syntax in code blocks is never mangled.
 */
export function applyAttemptParams(
  markdown: string,
  params: Record<string, string> | null | undefined,
): string {
  const text = String(markdown ?? '');
  if (!params) return text;
  return text.replace(/\{\{([A-Z][A-Z0-9_]{0,31})\}\}/g, (full, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key) && params[key] !== undefined && params[key] !== null
      ? String(params[key])
      : full,
  );
}
