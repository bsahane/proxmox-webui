import type { Course, Enrolment, Lab, Student } from '@/types/proxmox';

export type Flag = 'overdue' | 'noLab' | 'notEnrolled' | 'spareLab';

export interface GlanceRow {
  userid: string;
  name: string;
  batch: string;
  /** null while unknown: Proxmox couldn't be asked. */
  account: 'active' | 'off' | 'deleted' | null;
  enrolments: Enrolment[];
  labs: Lab[];
  balance: number;
  overdue: number;
  on: number;
  machines: number;
  flags: Flag[];
}

/**
 * One row per person: everyone with an account, plus anyone with a fee record or a lab whose account is gone.
 * `students` or `labs` undefined means that part couldn't be loaded, and nothing is concluded from its absence.
 */
export function glance(students: Student[] | undefined, labs: Lab[] | undefined, enrolments: Enrolment[], courses: Course[], now = Date.now()): GlanceRow[] {
  const labOf = new Map(courses.map((c) => [c.id, c.blueprint_id]));
  const ids = new Set([...(students ?? []).map((s) => s.userid), ...enrolments.map((e) => e.userid), ...(labs ?? []).map((l) => l.username)]);
  const rows = [...ids].map((userid): GlanceRow => {
    const s = students?.find((x) => x.userid === userid);
    const mine = enrolments.filter((e) => e.userid === userid);
    const theirs = labs?.filter((l) => l.username === userid) ?? [];
    const machines = theirs.flatMap((l) => l.machines);
    const active = mine.filter((e) => e.status === 'active');
    const overdue = mine.reduce((a, e) => a + e.overdue, 0);
    const account = !students ? null : !s ? 'deleted' : s.enabled && (!s.expire || s.expire * 1000 > now) ? 'active' : 'off';
    const labsFor = (es: Enrolment[]) => new Set(es.flatMap((e) => labOf.get(e.course_id) ?? []));
    const due = labsFor(active);
    const past = labsFor(mine.filter((e) => e.status !== 'active'));
    const cantUse = account === 'off' || account === 'deleted';
    const flags: Flag[] = [];
    if (overdue > 0) flags.push('overdue');
    if (labs && !cantUse && [...due].some((b) => !theirs.some((l) => l.blueprint_id === b))) flags.push('noLab');
    if (account === 'active' && !mine.length) flags.push('notEnrolled');
    if (theirs.length && ((mine.length && !active.length) || cantUse || theirs.some((l) => past.has(l.blueprint_id) && !due.has(l.blueprint_id)))) flags.push('spareLab');
    return {
      userid,
      name: (s && `${s.firstname} ${s.lastname}`.trim()) || mine[0]?.student || userid.replace(/@pve$/, ''),
      batch: s?.cohort ?? mine[0]?.batch ?? theirs[0]?.cohort ?? '',
      account,
      enrolments: mine,
      labs: theirs,
      balance: mine.reduce((a, e) => a + e.balance, 0),
      overdue,
      on: machines.filter((m) => m.status === 'running').length,
      machines: machines.length,
      flags,
    };
  });
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
