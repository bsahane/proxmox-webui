import { Router, type Response } from 'express';
import { hasRole, requirePveAdmin, requireRole, requireStaff, wrap, type Caller } from '../middleware/admin.js';
import { asAdmin, pveError } from '../services/proxmox.js';
import { cancel, enqueue, getJob, listJobs, resume } from '../services/jobs.js';
import {
  busyLabs,
  claimLabs,
  guestsByPool,
  insertLabs,
  labCount,
  lastStarted,
  listLabs,
  plannedMemory,
  selectNodesForLabs,
  setEndDate,
  setLabsPinned,
} from '../services/labs.js';
import { audit, listAudit } from '../services/audit.js';
import { deleteExams, listExams } from '../services/exams.js';
import { forgetInPosts } from '../services/posts.js';
import { closeAccount } from '../services/fees.js';
import { anonymizeStudentData, exportStudentData } from '../services/growth.js';
import { forgetStudentInstituteData } from '../services/institute.js';
import { deleteContact, normalizePhone, saveContacts } from '../services/whatsapp.js';
import { deleteNote, listNotes, noteDetail, readNote, saveNote } from '../services/notes.js';
import { regradeAttempt } from '../services/grading.js';
import { autoscaleErrors, normalizeAutoscale, saveSettings, settings } from '../services/settings.js';
import {
  createWalkInStudent,
  listRosterCohorts,
  listRosterStudents,
  markStudentsProvisioned,
  removeCohortFromDb,
  removePersonFromDb,
  rosterPve,
  syncCohortsToDb,
  updatePersonInDb,
} from '../services/people.js';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { fixRole, fixZone, fleetInventory, readiness } from '../services/readiness.js';
import {
  CONTROLLER_SHELL,
  asNodeClient,
  createNode,
  deleteNode,
  ensureNodeSdnZone,
  getNode,
  listNodes,
  nodeDecryptedToken,
  refreshNodeStatus,
  toPublicNode,
  updateNode,
} from '../services/nodes.js';
import { safeShutdownProxmoxNode, wakeProxmoxNode } from '../services/powerDrivers.js';
import { PLACEHOLDER_PASSWORD, planPlaceholders } from '../services/placeholders.js';
import { TEMPLATE_NAME_RE, fleetGuests, type CapturePayload, type FleetGuest } from '../services/templates.js';
import {
  SLUG_RE, capacity, deleteBlueprint, getBlueprint, insertBlueprint, labMemoryMiB, listBlueprints, normalizeSpec, resolveLabNetwork, specErrors,
  templateWarnings, updateBlueprint,
} from '../services/blueprints.js';
import {
  COHORT_RE, USERID_RE, createCohort, createStudents, deleteCohort, deleteStudent, listCohorts, listStudents,
  resetPassword, studentProblems, updateStudent, type NewStudent,
} from '../services/students.js';
import {
  POINTS_PER_HOUR,
  adjustStudentPoints,
  courseBudgetSeconds,
  deleteStudentPoints,
  ensureStudentPoints,
  getStudentPoints,
  listDailyPointUsage,
  listPointLedger,
  pointsToSeconds,
  renewStudentPoints,
  secondsToHours,
  secondsToPoints,
  setLabsQuota,
  triggerPointsMeterNow,
  type PointsAdjustMode,
} from '../services/points.js';

export const adminRouter = Router();

// All admin routes require a staff role; Proxmox cluster mutations additionally require requirePveAdmin.
adminRouter.use(requireStaff);

const canTeachingOrLab = requireRole('owner', 'trainer', 'lab_admin');
const canOwnerOrLab = requireRole('owner', 'lab_admin');

const pve = (res: Response) => asAdmin(res.locals as { ticket: string; csrf: string });
/** The caller's ticket, handed to a job (memory only). */
const session = (res: Response) => ({ username: res.locals.admin as string, ticket: res.locals.ticket as string, csrf: res.locals.csrf as string });

adminRouter.get('/readiness', requirePveAdmin, wrap(async (_req, res) => {
  res.json(await readiness(pve(res), session(res)));
}));

const fixes = { role: fixRole, 'sdn-zone': fixZone } as const;

adminRouter.post('/readiness/:check/fix', requirePveAdmin, wrap(async (req, res) => {
  const check = req.params.check as keyof typeof fixes;
  if (!Object.hasOwn(fixes, check)) {
    res.status(404).json({ message: 'Nothing to fix automatically for that check.' });
    return;
  }
  await fixes[check](pve(res));
  await audit(res.locals.admin, 'readiness.fix', check);
  res.status(204).end();
}));

/* ── Proxmox Nodes & Autoscaling Policy ───────────────────────────────── */

const nodeIdParam = (raw: string) => (/^\d{1,9}$/.test(raw) ? Number(raw) : null);

adminRouter.get('/nodes', requirePveAdmin, wrap(async (_req, res) => {
  const [nodes, labs, blueprints, inv] = await Promise.all([
    listNodes(),
    listLabs(),
    listBlueprints(),
    fleetInventory(session(res)),
  ]);
  const labsByNode = new Map<number, { total: number; ready: number; provisioning: number }>();
  for (const l of labs) {
    if (!l.node_id) continue;
    const cur = labsByNode.get(l.node_id) ?? { total: 0, ready: 0, provisioning: 0 };
    cur.total++;
    if (l.status === 'ready') cur.ready++;
    if (l.status === 'provisioning') cur.provisioning++;
    labsByNode.set(l.node_id, cur);
  }
  res.json({
    nodes: nodes.map((n) => {
      const live = inv.nodes.find((x) => x.nodeId === n.id);
      const nodeTemplates = inv.templates.filter((t) => t.nodeId === n.id);
      const readyBlueprints = blueprints
        .filter((bp) => bp.spec.machines.length > 0 && bp.spec.machines.every((m) => nodeTemplates.some((t) => t.vmid === m.template || ((m as any).template_name && t.name === (m as any).template_name))))
        .map((bp) => bp.slug);
      return {
        ...toPublicNode(n),
        ...(live && {
          cached_mem: live.mem,
          cached_maxmem: live.maxmem || n.cached_maxmem,
          cached_cpu: live.cpu,
          cached_maxcpu: live.maxcpu || n.cached_maxcpu,
        }),
        labs: labsByNode.get(n.id) ?? { total: 0, ready: 0, provisioning: 0 },
        templates_count: nodeTemplates.length,
        ready_blueprints: readyBlueprints,
      };
    }),
    waiting_labs: labs.filter((l) => l.status === 'waiting_for_node').length,
    assigned_labs: labs.filter((l) => l.status === 'assigned').length,
    autoscale: settings().autoscale,
    controllerSetup: CONTROLLER_SHELL,
  });
}));

adminRouter.post('/nodes', requirePveAdmin, wrap(async (req, res) => {
  try {
    const created = await createNode(req.body ?? {});
    await audit(res.locals.admin, 'node.create', created.slug, { host: created.host, port: created.port, priority: created.priority, isPrimary: created.is_primary });
    res.status(201).json(toPublicNode(created));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
}));

adminRouter.patch('/nodes/:id', requirePveAdmin, wrap(async (req, res) => {
  const id = nodeIdParam(req.params.id);
  if (id === null) {
    res.status(404).json({ message: 'No such Proxmox node.' });
    return;
  }
  try {
    const updated = await updateNode(id, req.body ?? {});
    await audit(res.locals.admin, 'node.update', updated.slug, {
      host: updated.host,
      port: updated.port,
      priority: updated.priority,
      schedState: updated.sched_state,
      powerDriver: updated.power_driver,
      isPrimary: updated.is_primary,
      monthlyCostInr: updated.monthly_cost_inr,
      watts: updated.watts,
      kwhRateInr: updated.kwh_rate_inr,
    });
    res.json(toPublicNode(updated));
  } catch (e) {
    const msg = (e as Error).message;
    res.status(msg === 'No such Proxmox node.' ? 404 : 400).json({ message: msg });
  }
}));

adminRouter.post('/nodes/:id/probe', requirePveAdmin, wrap(async (req, res) => {
  const id = nodeIdParam(req.params.id);
  const node = id !== null ? await getNode(id) : null;
  if (!node) {
    res.status(404).json({ message: 'No such Proxmox node.' });
    return;
  }
  const refreshed = await refreshNodeStatus(node, session(res));
  if (refreshed.power_state === 'online' && req.body?.ensureSdn) {
    try {
      await ensureNodeSdnZone(asNodeClient(refreshed, session(res)));
    } catch (e) {
      res.status(400).json({ message: pveError(e) });
      return;
    }
  }
  await audit(res.locals.admin, 'node.probe', refreshed.slug, { powerState: refreshed.power_state });
  res.json(toPublicNode(refreshed));
}));

adminRouter.post('/nodes/:id/wake', requirePveAdmin, wrap(async (req, res) => {
  const id = nodeIdParam(req.params.id);
  const node = id !== null ? await getNode(id) : null;
  if (!node) {
    res.status(404).json({ message: 'No such Proxmox node.' });
    return;
  }
  try {
    const woken = await wakeProxmoxNode(node);
    await audit(res.locals.admin, 'node.wake', woken.slug, { driver: woken.power_driver });
    res.json(toPublicNode(woken));
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
  }
}));

adminRouter.post('/nodes/:id/shutdown', requirePveAdmin, wrap(async (req, res) => {
  const id = nodeIdParam(req.params.id);
  const node = id !== null ? await getNode(id) : null;
  if (!node) {
    res.status(404).json({ message: 'No such Proxmox node.' });
    return;
  }
  if (req.body?.drainFirst) {
    try {
      const drained = await updateNode(node.id, { schedState: 'draining' });
      await audit(res.locals.admin, 'node.drain', drained.slug);
      res.json({ message: `${drained.name} is now draining (no new labs will be placed here).`, node: toPublicNode(drained) });
    } catch (e) {
      res.status(400).json({ message: (e as Error).message });
    }
    return;
  }
  try {
    const result = await safeShutdownProxmoxNode(node, { allowPinned: true });
    await audit(res.locals.admin, 'node.shutdown', node.slug);
    res.json({ message: result.message, node: toPublicNode(result.node) });
  } catch (e) {
    const msg = (e as Error).message;
    res.status(/blocked|Primary/i.test(msg) ? 409 : 400).json({ message: msg });
  }
}));

adminRouter.delete('/nodes/:id', requirePveAdmin, wrap(async (req, res) => {
  const id = nodeIdParam(req.params.id);
  if (id === null) {
    res.status(404).json({ message: 'No such Proxmox node.' });
    return;
  }
  try {
    const removed = await deleteNode(id);
    await audit(res.locals.admin, 'node.delete', removed.slug, { host: removed.host });
    res.status(204).end();
  } catch (e) {
    const msg = (e as Error).message;
    const status = msg === 'No such Proxmox node.' ? 404 : /still hosts|Promote another/i.test(msg) ? 409 : 400;
    res.status(status).json({ message: msg });
  }
}));

adminRouter.put('/autoscale', requirePveAdmin, wrap(async (req, res) => {
  const autoscale = normalizeAutoscale(req.body);
  const errors = autoscaleErrors(autoscale);
  if (errors.length) {
    res.status(400).json({ message: errors[0], errors });
    return;
  }
  const saved = await saveSettings({ autoscale });
  await audit(res.locals.admin, 'autoscale.update', null, { ...saved.autoscale });
  res.json(saved.autoscale);
}));

/* ── Cohorts (Proxmox groups named cohort-<id>, mirrored in batches) ──── */

adminRouter.get('/cohorts', wrap(async (_req, res) => {
  res.json(await listRosterCohorts(rosterPve(res.locals)));
}));

adminRouter.post('/cohorts', requirePveAdmin, wrap(async (req, res) => {
  const id = String(req.body?.id ?? '').trim();
  const comment = String(req.body?.comment ?? '').trim().slice(0, 200);
  if (!COHORT_RE.test(id)) {
    res.status(400).json({ message: 'Cohort names use lowercase letters, digits, - and _ (up to 40), for example rhcsa-2027-jan.' });
    return;
  }
  await createCohort(pve(res), id, comment);
  await syncCohortsToDb([{ id, comment }]);
  await audit(res.locals.admin, 'cohort.create', id);
  res.status(201).json({ id, comment });
}));

adminRouter.delete('/cohorts/:id', requirePveAdmin, wrap(async (req, res) => {
  const id = req.params.id;
  if (!COHORT_RE.test(id)) {
    res.status(400).json({ message: 'Invalid cohort.' });
    return;
  }
  const members = (await listRosterStudents(pve(res))).filter((s) => s.cohort === id).length;
  if (members) {
    res.status(409).json({ message: `Move or delete its ${members} student${members === 1 ? '' : 's'} first.` });
    return;
  }
  await deleteCohort(pve(res), id);
  await removeCohortFromDb(id);
  await forgetInPosts({ cohort: id });
  await audit(res.locals.admin, 'cohort.delete', id);
  res.status(204).end();
}));

/* ── Students (@pve users in a cohort, plus walk-in people rows) ──────── */

const MAX_IMPORT = 200;
const validExpire = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;

/** Look up a Proxmox student by userid; answers 404 itself when it isn't one. */
async function findStudent(res: Response, userid: string) {
  const s = USERID_RE.test(userid) ? (await listStudents(pve(res))).find((x) => x.userid === userid) : undefined;
  if (!s) res.status(404).json({ message: `${userid} isn’t a student here (an @pve user in a cohort).` });
  return s;
}

/** Look up any student (including walk-ins) in the merged roster; answers 404 itself when missing. */
async function findRosterStudent(res: Response, userid: string) {
  const s = USERID_RE.test(userid) ? (await listRosterStudents(rosterPve(res.locals))).find((x) => x.userid === userid) : undefined;
  if (!s) res.status(404).json({ message: `${userid} isn’t a student here.` });
  return s;
}

adminRouter.get('/students', wrap(async (_req, res) => {
  const students = await listRosterStudents(rosterPve(res.locals));
  const pointsByUser = await ensureStudentPoints(students.map((s) => s.userid));
  res.json(students.map((s) => ({ ...s, points: pointsByUser.get(s.userid)! })));
}));

/** Register a walk-in student into `people` (+ optional `student_contacts`) before a Proxmox account or lab exists. */
adminRouter.post('/students/walk-in', requireRole('owner', 'counsellor', 'accountant'), wrap(async (req, res) => {
  const out = await createWalkInStudent(req.body ?? {}, res.locals.admin);
  if ('error' in out) {
    res.status(out.status ?? 400).json({ message: out.error });
    return;
  }
  const pointsByUser = await ensureStudentPoints([out.student.userid]);
  await audit(res.locals.admin, 'student.walk_in', out.student.userid, {
    cohort: out.student.cohort,
    phone: out.student.phone ? 'set' : 'none',
  });
  res.status(201).json({ ...out.student, points: pointsByUser.get(out.student.userid)! });
}));

adminRouter.post('/students', requirePveAdmin, wrap(async (req, res) => {
  const { cohort, expire = 0, users, initialPoints } = req.body ?? {};
  if (!Array.isArray(users) || !users.length || users.length > MAX_IMPORT) {
    res.status(400).json({ message: `Send between 1 and ${MAX_IMPORT} students at a time.` });
    return;
  }
  if (!validExpire(expire)) {
    res.status(400).json({ message: 'Expiry must be a date or empty.' });
    return;
  }
  const defaultPts = settings().defaultHoursPerVm * POINTS_PER_HOUR;
  const startPts = initialPoints === undefined || initialPoints === null || initialPoints === '' ? defaultPts : Number(initialPoints);
  if (!Number.isFinite(startPts) || startPts < 0 || startPts > 1_000_000) {
    res.status(400).json({ message: 'Starting points must be between 0 and 1,000,000.' });
    return;
  }
  if (!(await listCohorts(pve(res))).some((c) => c.id === cohort)) {
    res.status(400).json({ message: 'Pick an existing cohort.' });
    return;
  }
  const rows: NewStudent[] = users.map((u: Record<string, unknown>) => ({
    username: String(u?.username ?? '').trim().toLowerCase(),
    firstname: String(u?.firstname ?? '').trim(),
    lastname: String(u?.lastname ?? '').trim(),
    email: String(u?.email ?? '').trim(),
    phone: String(u?.phone ?? '').trim(),
  }));
  const seen = new Set<string>();
  const problems = rows
    .map((r, i) => {
      const p = studentProblems(r);
      if (seen.has(r.username)) p.push('listed twice');
      seen.add(r.username);
      return { row: i + 1, username: r.username, problems: p };
    })
    .filter((x) => x.problems.length);
  if (problems.length) {
    res.status(400).json({ message: `${problems.length} row${problems.length === 1 ? ' has' : 's have'} problems.`, problems });
    return;
  }

  const result = await createStudents(pve(res), cohort, expire, rows);
  if (result.created.length) {
    await markStudentsProvisioned(cohort, expire, rows, result.created.map((c) => c.userid));
    const startSec = pointsToSeconds(startPts);
    await ensureStudentPoints(
      result.created.map((c) => c.userid),
      {
        initialSecondsOverride: startSec,
        actor: res.locals.admin,
        reason: `Initial student allocation (${secondsToHours(startSec)}h · ${secondsToPoints(startSec)} pts)`,
      },
    );
    const phones = new Map(rows.map((r) => [`${r.username}@pve`, normalizePhone(r.phone)]));
    await saveContacts(
      result.created.flatMap((c) => (phones.get(c.userid) ? [{ userid: c.userid, phone: phones.get(c.userid)! }] : [])),
      res.locals.admin,
    );
  }
  await audit(res.locals.admin, 'student.create', cohort, {
    created: result.created.map((c) => c.userid),
    initialPoints: startPts,
    failed: result.failed,
  });
  res.status(201).json(result);
}));

adminRouter.get('/students/:userid/points', canOwnerOrLab, wrap(async (req, res) => {
  const s = await findRosterStudent(res, req.params.userid);
  if (!s) return;
  const [points, ledger, dailyUsage] = await Promise.all([
    getStudentPoints(s.userid),
    listPointLedger(s.userid, 50),
    listDailyPointUsage(s.userid, 30),
  ]);
  res.json({ points, ledger, dailyUsage });
}));

adminRouter.post('/students/points', requirePveAdmin, wrap(async (req, res) => {
  const { userids, mode, points: rawPoints, reason } = req.body ?? {};
  if (!Array.isArray(userids) || !userids.length || userids.length > MAX_IMPORT) {
    res.status(400).json({ message: `Pick between 1 and ${MAX_IMPORT} students.` });
    return;
  }
  if (mode !== 'add' && mode !== 'deduct' && mode !== 'set') {
    res.status(400).json({ message: 'Point adjustment mode must be add, deduct, or set.' });
    return;
  }
  const pts = Number(rawPoints);
  if (!Number.isFinite(pts) || pts < 0 || pts > 1_000_000 || ((mode === 'add' || mode === 'deduct') && pts <= 0)) {
    res.status(400).json({ message: mode === 'set' ? 'Points must be between 0 and 1,000,000.' : 'Points to add or deduct must be greater than 0.' });
    return;
  }
  const known = new Set((await listStudents(pve(res))).map((s) => s.userid));
  const targets = [...new Set(userids.map(String))].filter((id) => known.has(id));
  if (!targets.length) {
    res.status(404).json({ message: 'None of the selected users is a student here.' });
    return;
  }
  const sec = pointsToSeconds(pts);
  const label = mode === 'add' ? `+${pts} pts` : mode === 'deduct' ? `-${pts} pts` : `set to ${pts} pts`;
  const note = typeof reason === 'string' && reason.trim() ? reason.trim() : `Admin adjustment (${label})`;
  const updated = await adjustStudentPoints({
    userids: targets,
    mode: mode as PointsAdjustMode,
    seconds: sec,
    reason: note,
    actor: res.locals.admin,
  });
  triggerPointsMeterNow();
  await audit(res.locals.admin, 'student.points', targets.length === 1 ? targets[0] : `${targets.length} students`, {
    mode,
    points: pts,
    hours: secondsToHours(sec),
    reason: note,
    users: targets,
  });
  res.json({ updated });
}));

adminRouter.patch('/students', requirePveAdmin, wrap(async (req, res) => {
  const { userids, enable, expire, cohort, renewPoints } = req.body ?? {};
  const change: { enable?: boolean; expire?: number; cohort?: string } = {};
  if (enable !== undefined) change.enable = enable === true;
  if (expire !== undefined) change.expire = expire;
  if (cohort !== undefined) change.cohort = cohort;
  if (!Array.isArray(userids) || !userids.length || userids.length > MAX_IMPORT || (!Object.keys(change).length && renewPoints !== true)) {
    res.status(400).json({ message: 'Expected userids and at least one of enable, expire, cohort.' });
    return;
  }
  if (expire !== undefined && !validExpire(expire)) {
    res.status(400).json({ message: 'Expiry must be a date or empty.' });
    return;
  }
  if (renewPoints !== undefined && typeof renewPoints !== 'boolean') {
    res.status(400).json({ message: 'renewPoints must be true or false.' });
    return;
  }
  if (cohort !== undefined && !(await listCohorts(pve(res))).some((c) => c.id === cohort)) {
    res.status(400).json({ message: 'Pick an existing cohort.' });
    return;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const byId = new Map((await listStudents(pve(res))).map((s) => [s.userid, s]));
  const updated: string[] = [];
  const renewTargets: string[] = [];
  const failed: { userid: string; error: string }[] = [];
  for (const id of userids.map(String)) {
    const s = byId.get(id);
    if (!s) {
      failed.push({ userid: id, error: 'not a student here' });
      continue;
    }
    try {
      if (Object.keys(change).length) {
        await updateStudent(pve(res), s, change);
        await updatePersonInDb(id, {
          ...change,
          ...(change.expire !== undefined && change.expire > nowSec ? { is_alumni: false } : {}),
        });
      }
      updated.push(id);
      const prevExpire = Number(s.expire ?? 0);
      const extendedFromExpired =
        change.expire !== undefined && change.expire > nowSec && prevExpire > 0 && prevExpire <= nowSec;
      if (renewPoints === true || (renewPoints !== false && extendedFromExpired)) {
        renewTargets.push(id);
      }
    } catch (e) {
      failed.push({ userid: id, error: pveError(e) });
    }
  }
  if (renewTargets.length) {
    await renewStudentPoints(renewTargets, res.locals.admin);
    triggerPointsMeterNow();
  }
  await audit(res.locals.admin, 'student.update', null, {
    change,
    updated,
    failed,
    ...(renewTargets.length ? { renewedPoints: renewTargets } : {}),
  });
  res.json({ updated, failed, renewedPoints: renewTargets });
}));

adminRouter.post('/students/:userid/password', requirePveAdmin, wrap(async (req, res) => {
  const s = await findStudent(res, req.params.userid);
  if (!s) return;
  const confirmation = typeof req.body?.confirmationPassword === 'string' ? req.body.confirmationPassword : undefined;
  const password = await resetPassword(pve(res), s.userid, confirmation);
  if (password === null) {
    res.status(400).json({ message: 'Proxmox wants your own password to confirm this change.', needsConfirmation: true });
    return;
  }
  await audit(res.locals.admin, 'student.password', s.userid);
  res.json({ userid: s.userid, password });
}));

adminRouter.get('/students/:userid/data-export', requireRole('owner'), wrap(async (req, res) => {
  const userid = String(req.params.userid ?? '');
  if (!USERID_RE.test(userid)) {
    res.status(400).json({ message: 'Enter a valid student ID.' });
    return;
  }
  const exported = await exportStudentData(userid);
  if (!exported) {
    res.status(404).json({ message: `${userid} wasn’t found.` });
    return;
  }
  await audit(res.locals.admin, 'dpdp.export', userid);
  const safeName = userid.replace(/[^a-z0-9_-]/gi, '-');
  res.setHeader('Content-Disposition', `attachment; filename="skynet-data-export-${safeName}.json"`);
  res.json(exported);
}));

adminRouter.post('/students/:userid/anonymize', requireRole('owner'), wrap(async (req, res) => {
  const userid = String(req.params.userid ?? '');
  const out = await anonymizeStudentData(userid, res.locals.admin);
  if ('error' in out) {
    res.status(out.status ?? 400).json({ message: out.error });
    return;
  }
  await audit(res.locals.admin, 'dpdp.anonymize', userid, {
    enrolmentsAnonymised: out.enrolmentsAnonymised,
    sessionsRevoked: out.sessionsRevoked,
  });
  res.json(out);
}));

adminRouter.delete('/students/:userid', requirePveAdmin, wrap(async (req, res) => {
  const s = await findRosterStudent(res, req.params.userid);
  if (!s) return;
  const labs = await labCount(s.userid);
  if (labs) {
    res.status(409).json({ message: `${s.userid} still has ${plural(labs, 'lab')}. Delete ${labs === 1 ? 'it' : 'them'} under Labs first.` });
    return;
  }
  if (s.has_pve_account) {
    await deleteStudent(pve(res), s.userid);
  }
  await removePersonFromDb(s.userid);
  await deleteStudentPoints(s.userid);
  await forgetInPosts({ userid: s.userid });
  await deleteContact(s.userid);
  await closeAccount(s.userid);
  await deleteExams(s.userid);
  await forgetStudentInstituteData(s.userid);
  await audit(res.locals.admin, 'student.delete', s.userid);
  res.status(204).end();
}));

/* ── Blueprints (course layouts, stored in Postgres) ──────────────────── */

const BLUEPRINT_NAME_MAX = 80;

/** Validate name + spec from a request body; answers 400 itself and returns null when invalid. */
function readBlueprint(res: Response, body: any) {
  const name = String(body?.name ?? '').trim();
  const spec = normalizeSpec(body?.spec);
  const errors = specErrors(spec);
  if (!name || name.length > BLUEPRINT_NAME_MAX) errors.unshift(`Give the blueprint a name (up to ${BLUEPRINT_NAME_MAX} characters).`);
  if (errors.length) {
    res.status(400).json({ message: `${errors.length} problem${errors.length === 1 ? '' : 's'} to fix before saving.`, errors });
    return null;
  }
  return { name, spec };
}

const blueprintId = (raw: string) => (/^\d{1,9}$/.test(raw) ? Number(raw) : null);

adminRouter.get('/blueprints', canTeachingOrLab, wrap(async (_req, res) => {
  res.json(await listBlueprints());
}));

/** Dry run for the editor: structural errors, live template warnings and per-node capacity. Saves nothing. */
adminRouter.post('/blueprints/check', requirePveAdmin, wrap(async (req, res) => {
  const spec = normalizeSpec(req.body?.spec);
  const { templates, nodes } = await fleetInventory(session(res));
  res.json({
    errors: specErrors(spec),
    warnings: templateWarnings(spec, templates),
    memoryMiB: labMemoryMiB(spec),
    capacity: capacity(spec, templates, nodes),
  });
}));

/** Build small Rocky 9 VM stand-ins for the layout's missing templates, so it can be provisioned before real RHEL templates exist. */
adminRouter.post('/blueprints/placeholder-templates', requirePveAdmin, wrap(async (req, res) => {
  const spec = normalizeSpec(req.body?.spec);
  let plan;
  try {
    plan = await planPlaceholders(pve(res), spec.machines);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
    return;
  }
  const vmids = plan.items.map((i) => i.vmid);
  const jobId = await enqueue('placeholder-templates', { plan, summary: `Temporary templates ${vmids.join(', ')} on ${plan.node}` }, session(res));
  await audit(res.locals.admin, 'template.placeholder', vmids.join(','), { jobId, node: plan.node, storage: plan.diskStorage, ...(plan.enableImport && { enabledImportOn: plan.importStorage }) });
  res.status(202).json({
    jobId,
    node: plan.node,
    vmids,
    storage: plan.diskStorage,
    download: !plan.haveImage,
    enabledImportOn: plan.enableImport ? plan.importStorage : null,
    replaced: plan.items.filter((i) => i.replace).map((i) => i.vmid),
    password: PLACEHOLDER_PASSWORD,
  });
}));

adminRouter.post('/blueprints', requirePveAdmin, wrap(async (req, res) => {
  const slug = String(req.body?.slug ?? '').trim();
  if (!SLUG_RE.test(slug)) {
    res.status(400).json({ message: 'Short name must be 2–24 lowercase letters, digits or -, starting with a letter (it becomes part of pool names).' });
    return;
  }
  const bp = readBlueprint(res, req.body);
  if (!bp) return;
  try {
    const saved = await insertBlueprint(slug, bp.name, bp.spec);
    await audit(res.locals.admin, 'blueprint.create', slug);
    res.status(201).json(saved);
  } catch (e) {
    if ((e as { code?: string }).code !== '23505') throw e; // unique_violation
    res.status(409).json({ message: `A blueprint called “${slug}” already exists.` });
  }
}));

adminRouter.put('/blueprints/:id', requirePveAdmin, wrap(async (req, res) => {
  const id = blueprintId(req.params.id);
  if (id === null) {
    res.status(404).json({ message: 'No such blueprint.' });
    return;
  }
  const bp = readBlueprint(res, req.body);
  if (!bp) return;
  const saved = await updateBlueprint(id, bp.name, bp.spec);
  if (!saved) {
    res.status(404).json({ message: 'No such blueprint.' });
    return;
  }
  await audit(res.locals.admin, 'blueprint.update', saved.slug, { version: saved.version });
  res.json(saved);
}));

// ponytail: refuses while labs use the blueprint (foreign key); add an archived flag if old layouts must stay listed.
adminRouter.delete('/blueprints/:id', requirePveAdmin, wrap(async (req, res) => {
  const id = blueprintId(req.params.id);
  let slug: string | null;
  try {
    slug = id === null ? null : await deleteBlueprint(id);
  } catch (e) {
    if ((e as { code?: string }).code !== '23503') throw e; // foreign_key_violation
    res.status(409).json({ message: 'Labs or notes still use this blueprint. Delete them under Labs and Notes first.' });
    return;
  }
  if (!slug) {
    res.status(404).json({ message: 'No such blueprint.' });
    return;
  }
  await audit(res.locals.admin, 'blueprint.delete', slug);
  res.status(204).end();
}));

/* ── Templates made from prepared machines or whole labs ─────────────── */

/** Machines a template can be made from, across online nodes. */
adminRouter.get('/templates/sources', requirePveAdmin, wrap(async (_req, res) => {
  const { guests, unreachable } = await fleetGuests(session(res));
  res.json({ guests: guests.filter((g) => !g.template), unreachable });
}));

/** Refuse early, with a clear reason, what the capture job would only trip over later. */
async function captureProblem(sources: FleetGuest[], names: string[], all: FleetGuest[], labIds: number[]): Promise<string | null> {
  const running = sources.filter((g) => g.status !== 'stopped');
  if (running.length) return `Shut down ${running.map((g) => g.name).join(', ')} first, so the copied disks are consistent.`;
  const taken = names.find((n) => all.some((g) => g.node === sources[0].node && g.name.toLowerCase() === n));
  if (taken) return `A machine or template called “${taken}” already exists on ${sources[0].node}. Pick another name.`;
  if ((await busyLabs(labIds)).length) return 'Another job is still working on that lab. Wait for it to finish.';
  return null;
}

async function startCapture(res: Response, payload: CapturePayload): Promise<string> {
  const jobId = await enqueue('capture-template', payload, session(res));
  await claimLabs(payload.labIds, jobId); // keeps idle reclaim and class actions off the lab while it's copied
  return jobId;
}

adminRouter.post('/templates', requirePveAdmin, wrap(async (req, res) => {
  const vmid = Number(req.body?.vmid);
  const name = String(req.body?.name ?? '').trim().toLowerCase();
  if (!TEMPLATE_NAME_RE.test(name)) {
    res.status(400).json({ message: 'Template name must be 1–63 letters, digits or -, starting and ending with a letter or digit.' });
    return;
  }
  const { guests } = await fleetGuests(session(res));
  const g = guests.find((x) => x.vmid === vmid && x.node === req.body?.node && !x.template);
  if (!g) {
    res.status(404).json({ message: 'That machine doesn’t exist any more, or is already a template.' });
    return;
  }
  const labIds = g.pool ? (await listLabs()).filter((l) => l.pool === g.pool).map((l) => l.id) : [];
  const problem = await captureProblem([g], [name], guests, labIds);
  if (problem) {
    res.status(409).json({ message: problem });
    return;
  }
  const jobId = await startCapture(res, {
    summary: `Template ${name} from ${g.name} (${g.vmid})`,
    labIds,
    nodeId: g.nodeId,
    pveNode: g.pveNode,
    items: [{ source: g.vmid, sourceName: g.name, type: g.type, name }],
  });
  await audit(res.locals.admin, 'template.create', name, { jobId, source: g.vmid, node: g.node });
  res.status(202).json({ jobId });
}));

/** Save a prepared lab as a reusable blueprint: one template per machine, plus the same layout pointing at them. */
adminRouter.post('/labs/:id/template', requirePveAdmin, wrap(async (req, res) => {
  const slug = String(req.body?.slug ?? '').trim();
  const name = String(req.body?.name ?? '').trim();
  if (!SLUG_RE.test(slug)) {
    res.status(400).json({ message: 'Short name must be 2–24 lowercase letters, digits or -, starting with a letter (it becomes part of pool names).' });
    return;
  }
  if (!name || name.length > BLUEPRINT_NAME_MAX) {
    res.status(400).json({ message: `Give the blueprint a name (up to ${BLUEPRINT_NAME_MAX} characters).` });
    return;
  }
  const labId = blueprintId(req.params.id);
  const lab = (await listLabs()).find((l) => l.id === labId);
  if (!lab || lab.status !== 'ready') {
    res.status(lab ? 409 : 404).json({ message: lab ? 'Only a ready lab can be saved. Pre-warm it first.' : 'No such lab.' });
    return;
  }
  if ((await listBlueprints()).some((b) => b.slug === slug)) {
    res.status(409).json({ message: `A blueprint called “${slug}” already exists.` });
    return;
  }
  const { guests } = await fleetGuests(session(res));
  const inLab = guests.filter((g) => g.pool === lab.pool && !g.template && (lab.node_id === null || g.nodeId === lab.node_id));
  const sources = lab.spec.machines.map((m) => inLab.find((g) => g.name === m.name));
  const missing = lab.spec.machines.filter((_, i) => !sources[i]).map((m) => m.name);
  if (missing.length) {
    res.status(409).json({ message: `${missing.join(', ')} can’t be found in ${lab.pool}. Check its node is online, or re-provision the lab.` });
    return;
  }
  const found = sources as FleetGuest[];
  const names = lab.spec.machines.map((m) => `tpl-${slug}-${m.name}`.slice(0, 63).replace(/-+$/, ''));
  if (new Set(names).size !== names.length) {
    res.status(400).json({ message: 'The machine names are too long to tell their templates apart. Use a shorter short name.' });
    return;
  }
  const problem = await captureProblem(found, names, guests, [lab.id]);
  if (problem) {
    res.status(409).json({ message: problem });
    return;
  }
  const jobId = await startCapture(res, {
    summary: `Blueprint ${slug} from ${lab.pool}`,
    labIds: [lab.id],
    nodeId: found[0].nodeId,
    pveNode: found[0].pveNode,
    items: found.map((g, i) => ({ source: g.vmid, sourceName: g.name, type: g.type, name: names[i] })),
    blueprint: { slug, name, spec: lab.spec },
  });
  await audit(res.locals.admin, 'lab.template', lab.pool, { jobId, blueprint: slug });
  res.status(202).json({ jobId });
}));

/* ── Notes and question papers (Markdown, shared per student and course) ─ */

adminRouter.get('/notes', canTeachingOrLab, wrap(async (_req, res) => {
  res.json(await listNotes());
}));

adminRouter.get('/notes/:id', canTeachingOrLab, wrap(async (req, res) => {
  const id = blueprintId(req.params.id);
  const detail = id === null ? null : await noteDetail(id);
  if (detail === null) {
    res.status(404).json({ message: 'That document doesn’t exist any more.' });
    return;
  }
  res.json(detail);
}));

/** Create or replace; the text and who can see it are saved together. */
const putNote = wrap(async (req, res) => {
  const id = req.params.id === undefined ? null : blueprintId(req.params.id);
  const note = readNote(req.body);
  if ('error' in note) {
    res.status(400).json({ message: note.error });
    return;
  }
  let saved: number | null;
  try {
    saved = req.params.id !== undefined && id === null ? null : await saveNote(id, note, res.locals.admin);
  } catch (e) {
    if ((e as { code?: string }).code !== '23503') throw e; // foreign_key_violation
    res.status(400).json({ message: 'That course doesn’t exist any more. Pick another one.' });
    return;
  }
  if (saved === null) {
    res.status(404).json({ message: 'That document doesn’t exist any more.' });
    return;
  }
  await audit(res.locals.admin, id === null ? 'note.create' : 'note.update', note.title, {
    kind: note.kind,
    course: note.blueprintId,
    sharedWith: note.everyone ? 'everyone' : note.labIds,
  });
  res.status(id === null ? 201 : 200).json({ id: saved });
});
adminRouter.post('/notes', canTeachingOrLab, putNote);
adminRouter.put('/notes/:id', canTeachingOrLab, putNote);

adminRouter.delete('/notes/:id', canTeachingOrLab, wrap(async (req, res) => {
  const id = blueprintId(req.params.id);
  const title = id === null ? null : await deleteNote(id);
  if (title === null) {
    res.status(404).json({ message: 'That document doesn’t exist any more.' });
    return;
  }
  await audit(res.locals.admin, 'note.delete', title);
  res.status(204).end();
}));

/* ── Labs (a blueprint cloned for one student) ────────────────────────── */

const LAB_ACTIONS = {
  destroy: 'Delete',
  reprovision: 'Re-provision',
  prewarm: 'Pre-warm',
  reclaim: 'Reclaim to on-demand',
  start: 'Start',
  stop: 'Stop',
  rebuild: 'Rebuild',
  autostop: 'Auto-stop',
  setEnd: 'End date',
  pin: 'Pin',
  unpin: 'Unpin',
  grantPoints: 'Grant points',
  setQuota: 'Lab point quota',
} as const;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const MAX_END_DAYS = 2 * 365;

/** An end date from a request: a Date, null for "no end date", or a message for the admin when it's unusable. */
function readEndsAt(raw: unknown): Date | null | { error: string } {
  if (raw === null || raw === undefined || raw === '') return null;
  const t = typeof raw === 'string' ? Date.parse(raw) : NaN;
  if (!Number.isFinite(t)) return { error: 'The end date isn’t a date. Pick one from the calendar.' };
  if (t <= Date.now()) return { error: 'The end date must be in the future.' };
  if (t > Date.now() + MAX_END_DAYS * 86_400_000) return { error: `The end date can be at most ${MAX_END_DAYS / 365} years away.` };
  return new Date(t);
}
const isError = (v: unknown): v is { error: string } => typeof v === 'object' && v !== null && 'error' in v;

/** Query guestsByPool across every online registered node so multi-node labs show live machines. */
async function fleetGuestsByNodeAndPool(res: Response) {
  const nodes = await listNodes();
  const byNodeId = new Map<number, Map<string, any[]>>();
  if (!nodes.length) {
    if (res.locals.ticket) {
      try {
        byNodeId.set(0, await guestsByPool(pve(res)));
      } catch {
        /* caller has no direct Proxmox ticket */
      }
    }
    return { nodes, byNodeId };
  }
  await Promise.all(
    nodes.map(async (n) => {
      if (n.power_state !== 'online') return;
      try {
        const api = asNodeClient(n, res.locals.ticket ? session(res) : undefined, 10_000);
        byNodeId.set(n.id, await guestsByPool(api));
      } catch {
        /* node temporarily unreachable or caller has no direct Proxmox ticket */
      }
    }),
  );
  return { nodes, byNodeId };
}

adminRouter.get('/labs', canTeachingOrLab, wrap(async (_req, res) => {
  const [labs, { nodes, byNodeId }, students] = await Promise.all([
    listLabs(),
    fleetGuestsByNodeAndPool(res),
    listRosterStudents(rosterPve(res.locals)),
  ]);
  const pointsByUser = await ensureStudentPoints(labs.map((l) => l.username));
  const primary = nodes.find((n) => n.is_primary);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const cohorts = new Map(students.map((s) => [s.userid, s.cohort]));

  const allGuests: { nodeSlug: string; vmid: number }[] = [];
  for (const [nid, pools] of byNodeId) {
    const slug = nodeById.get(nid)?.slug ?? 'primary';
    for (const gs of pools.values()) for (const g of gs) allGuests.push({ nodeSlug: slug, vmid: g.vmid });
  }
  const vmids = [...new Set(allGuests.map((g) => g.vmid))];
  const stops = new Map(
    (await AutoStopScheduleModel.getPendingFor(vmids)).map((s) => [`${s.node_slug}:${s.vmid}`, new Date(s.stop_at).getTime()]),
  );

  res.json(
    labs.map(({ spec, ...l }) => {
      const targetNodeId = l.node_id ?? (l.status !== 'assigned' && l.status !== 'waiting_for_node' ? (primary?.id ?? 0) : null);
      const targetSlug = (targetNodeId ? nodeById.get(targetNodeId)?.slug : null) ?? 'primary';
      const pools = targetNodeId !== null ? byNodeId.get(targetNodeId) : undefined;
      const guests = pools?.get(l.pool) ?? [];
      const due = guests.map((g) => stops.get(`${targetSlug}:${g.vmid}`)).filter((t): t is number => t !== undefined);
      const resolved = resolveLabNetwork(spec, l.subnet_index);
      const ipByName = new Map(resolved.machines.map((m) => [m.name, m.ip]));
      const quotaSec = l.quota_seconds !== null && l.quota_seconds !== undefined ? Number(l.quota_seconds) : null;
      const usedSec = Math.max(0, Number(l.used_seconds) || 0);
      const userPts = pointsByUser.get(l.username);
      return {
        ...l,
        quota_seconds: quotaSec,
        quota_points: quotaSec !== null ? secondsToPoints(quotaSec) : null,
        used_seconds: usedSec,
        used_points: secondsToPoints(usedSec),
        course_hours_per_vm: spec.hours_per_vm ?? settings().defaultHoursPerVm,
        course_points: secondsToPoints(courseBudgetSeconds(spec)),
        student_points: userPts?.points ?? 0,
        student_balance_seconds: userPts?.balance_seconds ?? 0,
        network: resolved.network,
        cohort: cohorts.get(l.username) ?? null,
        autostop_at: due.length ? new Date(Math.min(...due)).toISOString() : null,
        machines: guests
          .map(({ vmid, name, type, status }) => ({
            vmid,
            name,
            type,
            status,
            node: targetSlug,
            ip: ipByName.get(name) ?? null,
          }))
          .sort((a, b) => a.vmid - b.vmid),
      };
    }),
  );
}));

/** Ready labs nobody has started for `days` days (or ever) across all online nodes, for reclaiming. */
adminRouter.get('/labs/idle', requirePveAdmin, wrap(async (req, res) => {
  const days = Number(req.query.days ?? 14);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    res.status(400).json({ message: 'Idle days must be a whole number from 1 to 365.' });
    return;
  }
  const labs = (await listLabs()).filter((l) => l.status === 'ready');
  const nodes = await listNodes();
  const primary = nodes.find((n) => n.is_primary);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const last = new Map<string, number | null>();

  const byNode = new Map<number, string[]>();
  for (const l of labs) {
    const nid = l.node_id ?? primary?.id ?? 0;
    byNode.set(nid, [...(byNode.get(nid) ?? []), l.pool]);
  }
  for (const [nid, pools] of byNode) {
    const reg = nodeById.get(nid);
    const api = reg ? asNodeClient(reg, session(res), 15_000) : pve(res);
    const resMap = await lastStarted(api, pools);
    for (const [pool, ts] of resMap) last.set(pool, ts);
  }

  const cutoff = Date.now() - days * 86_400_000;
  res.json(
    labs
      .map((l) => ({ id: l.id, pool: l.pool, last_started: last.get(l.pool) ?? null }))
      .filter((l) => l.last_started === null || l.last_started < cutoff)
      .map((l) => ({ ...l, last_started: l.last_started === null ? null : new Date(l.last_started).toISOString() })),
  );
}));

/**
 * Assign a blueprint to students (or a cohort).
 * Defaults to `onDemand = true` (reserves `status = 'assigned'` rows immediately with 0 VMs cloned;
 * machines materialize onto any online node when the student clicks Launch Lab).
 * Pass `onDemand = false` to pre-provision immediately onto online nodes in a background job.
 */
adminRouter.post('/labs', requirePveAdmin, wrap(async (req, res) => {
  const {
    blueprintId: rawId,
    users,
    cohort,
    endsAt: rawEnd,
    onDemand = true,
    pinned = false,
    pointsMode = 'ensure_course',
    points: rawPoints,
    labQuotaPoints,
  } = req.body ?? {};
  const endsAt = readEndsAt(rawEnd);
  if (isError(endsAt)) {
    res.status(400).json({ message: endsAt.error });
    return;
  }
  const bp = Number.isInteger(rawId) ? await getBlueprint(rawId) : null;
  if (!bp) {
    res.status(400).json({ message: 'Pick a blueprint.' });
    return;
  }
  if (!['ensure_course', 'add', 'set', 'none'].includes(pointsMode)) {
    res.status(400).json({ message: 'Invalid points allocation mode.' });
    return;
  }
  const defaultCoursePts = secondsToPoints(courseBudgetSeconds(bp.spec));
  const grantPts = rawPoints === undefined || rawPoints === null || rawPoints === '' ? defaultCoursePts : Number(rawPoints);
  if (pointsMode !== 'none' && (!Number.isFinite(grantPts) || grantPts < 0 || grantPts > 1_000_000)) {
    res.status(400).json({ message: 'Course points must be between 0 and 1,000,000.' });
    return;
  }
  let quotaSeconds: number | null = null;
  if (labQuotaPoints !== undefined && labQuotaPoints !== null && labQuotaPoints !== '') {
    const qp = Number(labQuotaPoints);
    if (!Number.isFinite(qp) || qp <= 0 || qp > 1_000_000) {
      res.status(400).json({ message: 'Lab point cap must be greater than 0 (or empty for no separate cap).' });
      return;
    }
    quotaSeconds = pointsToSeconds(qp);
  }
  const students = await listStudents(pve(res));
  let targets: string[];
  if (typeof cohort === 'string' && cohort) {
    targets = students.filter((s) => s.cohort === cohort).map((s) => s.userid);
  } else if (Array.isArray(users)) {
    const known = new Set(students.map((s) => s.userid));
    const unknown = users.filter((u) => !known.has(String(u)));
    if (unknown.length) {
      res.status(400).json({ message: `Not students here: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''}.` });
      return;
    }
    targets = [...new Set(users.map(String))];
  } else targets = [];
  if (!targets.length || targets.length > MAX_IMPORT) {
    res.status(400).json({ message: targets.length ? `Assign up to ${MAX_IMPORT} students at a time.` : 'Pick at least one student (or a cohort that has some).' });
    return;
  }
  const errors = specErrors(bp.spec);
  if (errors.length) {
    res.status(400).json({ message: `The blueprint has problems: ${errors[0]}` });
    return;
  }

  const applyAssignmentPoints = async (assignedUsers: string[]) => {
    if (pointsMode === 'none' || !assignedUsers.length) return;
    await adjustStudentPoints({
      userids: assignedUsers,
      mode: pointsMode === 'ensure_course' ? 'ensure_min' : pointsMode,
      seconds: pointsToSeconds(grantPts),
      reason: `Course lab assigned: ${bp.name} (${bp.slug})`,
      actor: res.locals.admin,
    });
  };

  if (onDemand) {
    const { ids, skipped } = await insertLabs(
      bp,
      targets.map((userid) => ({ userid, node: null, nodeId: null })),
      endsAt,
      { status: 'assigned', pinned: Boolean(pinned), quotaSeconds },
    );
    if (!ids.length) {
      res.status(409).json({ message: 'Every selected student already has this blueprint.', skipped });
      return;
    }
    const assignedUsers = targets.filter((u) => !skipped.includes(u));
    await applyAssignmentPoints(assignedUsers);
    await audit(res.locals.admin, 'lab.assign', bp.slug, {
      users: assignedUsers,
      mode: 'on_demand',
      pointsMode,
      ...(pointsMode !== 'none' && { points: grantPts }),
      ...(quotaSeconds !== null && { labQuotaPoints: secondsToPoints(quotaSeconds) }),
      ...(endsAt && { endsAt }),
    });
    res.status(201).json({ jobId: null, onDemand: true, created: ids.length, skipped });
    return;
  }

  const { templates, nodes } = await fleetInventory(session(res));
  let placements;
  try {
    placements = selectNodesForLabs(targets.length, bp.spec, templates, nodes, await plannedMemory()).placements;
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
    return;
  }
  const { ids, skipped } = await insertLabs(
    bp,
    targets.map((userid, i) => ({ userid, node: placements[i].pveNode, nodeId: placements[i].nodeId })),
    endsAt,
    { status: 'provisioning', pinned: Boolean(pinned), quotaSeconds },
  );
  if (!ids.length) {
    res.status(409).json({ message: 'Every selected student already has this blueprint.', skipped });
    return;
  }
  const assignedUsers = targets.filter((u) => !skipped.includes(u));
  await applyAssignmentPoints(assignedUsers);
  const jobId = await enqueue('provision', { labIds: ids, summary: `${bp.slug} for ${plural(ids.length, 'student')}` }, session(res));
  await claimLabs(ids, jobId);
  await audit(res.locals.admin, 'lab.assign', bp.slug, {
    users: assignedUsers,
    mode: 'preprovision',
    jobId,
    pointsMode,
    ...(pointsMode !== 'none' && { points: grantPts }),
    ...(quotaSeconds !== null && { labQuotaPoints: secondsToPoints(quotaSeconds) }),
    ...(endsAt && { endsAt }),
  });
  res.status(202).json({ jobId, onDemand: false, created: ids.length, skipped });
}));

const MAX_AUTOSTOP_MINUTES = 24 * 60;

adminRouter.post('/labs/actions', requirePveAdmin, wrap(async (req, res) => {
  const { ids, action, minutes, endsAt: rawEnd } = req.body ?? {};
  if (!Object.hasOwn(LAB_ACTIONS, action)) {
    res.status(400).json({ message: 'Unknown action.' });
    return;
  }
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(Number.isInteger)) {
    res.status(400).json({ message: 'Pick at least one lab.' });
    return;
  }
  const labs = (await listLabs()).filter((l) => ids.includes(l.id));
  if (labs.length !== new Set(ids).size) {
    res.status(404).json({ message: 'Some of those labs don’t exist any more. Refresh and try again.' });
    return;
  }
  const verb = LAB_ACTIONS[action as keyof typeof LAB_ACTIONS];

  if (action === 'setEnd') {
    const endsAt = readEndsAt(rawEnd);
    if (isError(endsAt)) {
      res.status(400).json({ message: endsAt.error });
      return;
    }
    await setEndDate(ids, endsAt);
    await audit(res.locals.admin, 'lab.end', labs.map((l) => l.pool).join(','), { endsAt });
    res.json({ labs: labs.length, endsAt });
    return;
  }

  if (action === 'pin' || action === 'unpin') {
    const pinned = action === 'pin';
    await setLabsPinned(ids, pinned);
    await audit(res.locals.admin, `lab.${action}`, labs.map((l) => l.pool).join(','));
    res.json({ labs: labs.length, pinned });
    return;
  }

  if (action === 'setQuota') {
    const { quotaPoints, resetUsed } = req.body ?? {};
    let quotaSec: number | null = null;
    if (quotaPoints !== null && quotaPoints !== undefined && quotaPoints !== '') {
      const qp = Number(quotaPoints);
      if (!Number.isFinite(qp) || qp < 0 || qp > 1_000_000) {
        res.status(400).json({ message: 'Lab point cap must be between 0 and 1,000,000 (or empty to remove cap).' });
        return;
      }
      quotaSec = pointsToSeconds(qp);
    }
    await setLabsQuota(ids, quotaSec, Boolean(resetUsed));
    triggerPointsMeterNow();
    await audit(res.locals.admin, 'lab.quota', labs.map((l) => l.pool).join(','), {
      quotaPoints: quotaSec !== null ? secondsToPoints(quotaSec) : null,
      resetUsed: Boolean(resetUsed),
    });
    res.json({ labs: labs.length, quotaPoints: quotaSec !== null ? secondsToPoints(quotaSec) : null });
    return;
  }

  if (action === 'grantPoints') {
    const { pointsMode = 'add', points: rawPts, reason } = req.body ?? {};
    if (!['add', 'deduct', 'set', 'ensure_course'].includes(pointsMode)) {
      res.status(400).json({ message: 'Points mode must be add, deduct, set, or ensure_course.' });
      return;
    }
    const targetPools = labs.map((l) => l.pool).join(',');
    if (pointsMode === 'ensure_course') {
      const minByUser = new Map<string, number>();
      for (const l of labs) {
        minByUser.set(l.username, (minByUser.get(l.username) ?? 0) + courseBudgetSeconds(l.spec));
      }
      for (const [userid, sec] of minByUser) {
        await adjustStudentPoints({
          userids: [userid],
          mode: 'ensure_min',
          seconds: sec,
          reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'Course lab point budget restored',
          actor: res.locals.admin,
        });
      }
      triggerPointsMeterNow();
      await audit(res.locals.admin, 'lab.points', targetPools, { mode: 'ensure_course', students: minByUser.size });
      res.json({ labs: labs.length, students: minByUser.size });
      return;
    }

    const pts = Number(rawPts);
    if (!Number.isFinite(pts) || pts < 0 || pts > 1_000_000 || ((pointsMode === 'add' || pointsMode === 'deduct') && pts <= 0)) {
      res.status(400).json({ message: pointsMode === 'set' ? 'Points must be 0–1,000,000.' : 'Points must be greater than 0.' });
      return;
    }
    const uniqueUsers = [...new Set(labs.map((l) => l.username))];
    const note =
      typeof reason === 'string' && reason.trim()
        ? reason.trim()
        : `Lab points ${pointsMode === 'add' ? `+${pts}` : pointsMode === 'deduct' ? `-${pts}` : `set to ${pts}`}`;
    const updated = await adjustStudentPoints({
      userids: uniqueUsers,
      mode: pointsMode as PointsAdjustMode,
      seconds: pointsToSeconds(pts),
      reason: note,
      actor: res.locals.admin,
      labId: labs.length === 1 ? labs[0].id : null,
    });
    triggerPointsMeterNow();
    await audit(res.locals.admin, 'lab.points', targetPools, { mode: pointsMode, points: pts, students: updated.length, reason: note });
    res.json({ labs: labs.length, students: updated.length });
    return;
  }

  if (action === 'prewarm') {
    const targets = labs.filter((l) => l.status === 'assigned' || l.status === 'waiting_for_node' || l.status === 'failed');
    if (!targets.length) {
      res.status(409).json({ message: 'All selected labs are already provisioned on a node.' });
      return;
    }
    const busy = await busyLabs(targets.map((l) => l.id));
    if (busy.length) {
      res.status(409).json({ message: `${plural(busy.length, 'lab')} already belong to a running job.` });
      return;
    }
    const tIds = targets.map((l) => l.id);
    const jobId = await enqueue('provision', { labIds: tIds, summary: `Pre-warm ${plural(tIds.length, 'lab')}` }, session(res));
    await claimLabs(tIds, jobId);
    await audit(res.locals.admin, 'lab.prewarm', targets.map((l) => l.pool).join(','), { jobId });
    res.status(202).json({ jobId, skipped: labs.length - targets.length });
    return;
  }

  if (action === 'reclaim') {
    const targets = labs.filter((l) => l.status === 'ready' || l.status === 'failed');
    if (!targets.length) {
      res.status(409).json({ message: 'None of the selected labs has machines on a node to reclaim.' });
      return;
    }
    const busy = await busyLabs(targets.map((l) => l.id));
    if (busy.length) {
      res.status(409).json({ message: `${plural(busy.length, 'lab')} still belong to a running or paused job.` });
      return;
    }
    const tIds = targets.map((l) => l.id);
    const jobId = await enqueue('reclaim', { labIds: tIds, summary: `Reclaim ${plural(tIds.length, 'lab')} to on-demand` }, session(res));
    await claimLabs(tIds, jobId);
    await audit(res.locals.admin, 'lab.reclaim', targets.map((l) => l.pool).join(','), { jobId });
    res.status(202).json({ jobId, skipped: labs.length - targets.length });
    return;
  }

  if (action !== 'destroy' && action !== 'reprovision') {
    const ready = labs.filter((l) => l.status === 'ready');
    const skipped = labs.length - ready.length;
    if (!ready.length) {
      res.status(409).json({ message: 'None of those labs is ready yet (pre-warm or launch on-demand labs first).' });
      return;
    }
    const target = ready.map((l) => l.pool).join(',');
    if (action === 'autostop') {
      const mins = Number(minutes);
      if (!Number.isInteger(mins) || mins < 1 || mins > MAX_AUTOSTOP_MINUTES) {
        res.status(400).json({ message: `Auto-stop takes 1 to ${MAX_AUTOSTOP_MINUTES} minutes.` });
        return;
      }
      const { nodes, byNodeId } = await fleetGuestsByNodeAndPool(res);
      if (!settings().apiToken && !nodes.some((n) => Boolean(nodeDecryptedToken(n)))) {
        res.status(503).json({ message: 'Auto-stop needs an API token under Admin → Nodes or Settings.' });
        return;
      }
      const primary = nodes.find((n) => n.is_primary);
      const nodeById = new Map(nodes.map((n) => [n.id, n]));
      const stopAt = new Date(Date.now() + mins * 60_000);
      let machineCount = 0;
      for (const l of ready) {
        const nid = l.node_id ?? primary?.id ?? 0;
        const reg = nodeById.get(nid);
        const slug = reg?.slug ?? 'primary';
        const guests = byNodeId.get(nid)?.get(l.pool) ?? [];
        for (const g of guests) {
          await AutoStopScheduleModel.create({
            vmid: g.vmid,
            node_id: reg?.id ?? null,
            node_slug: slug,
            node_name: g.node,
            vm_name: g.name,
            vm_type: g.type,
            stop_at: stopAt,
            created_by: res.locals.admin,
          });
          machineCount++;
        }
      }
      await audit(res.locals.admin, 'lab.autostop', target, { minutes: mins });
      res.json({ machines: machineCount, stopAt, skipped });
      return;
    }
    const jobId = await enqueue(action, { labIds: ready.map((l) => l.id), summary: `${verb} ${plural(ready.length, 'lab')}` }, session(res));
    await audit(res.locals.admin, `lab.${action}`, target, { jobId });
    res.status(202).json({ jobId, skipped });
    return;
  }

  const busy = await busyLabs(ids);
  if (busy.length) {
    res.status(409).json({ message: `${plural(busy.length, 'lab')} still belong to a running or paused job. Let it finish, or cancel it under Jobs.` });
    return;
  }
  const jobId = await enqueue(action, { labIds: ids, summary: `${verb} ${plural(ids.length, 'lab')}` }, session(res));
  await claimLabs(ids, jobId);
  await audit(res.locals.admin, `lab.${action}`, labs.map((l) => l.pool).join(','), { jobId });
  res.status(202).json({ jobId });
}));

/* ── Practice exams ───────────────────────────────────────────────────── */

/** Everyone's timed exams, newest first: who is sitting one now, and how earlier ones went. */
adminRouter.get('/exams', canTeachingOrLab, wrap(async (_req, res) => {
  res.json(await listExams(null, 200));
}));

adminRouter.post('/exams/:id/grade', canTeachingOrLab, wrap(async (req, res) => {
  const id = blueprintId(req.params.id);
  if (id === null) {
    res.status(404).json({ message: 'That exam attempt wasn’t found.' });
    return;
  }
  const out = await regradeAttempt(id);
  if ('error' in out) {
    res.status(out.status ?? 400).json({ message: out.error });
    return;
  }
  await audit(res.locals.admin, 'exam.regrade', String(id));
  res.status(202).json({ ok: true });
}));

/* ── Audit log ────────────────────────────────────────────────────────── */

const AUDIT_FILTER_RE = /^[A-Za-z0-9@._!-]{1,64}$/;

adminRouter.get('/audit', canOwnerOrLab, wrap(async (req, res) => {
  const limit = Number(req.query.limit ?? 100);
  const actor = typeof req.query.actor === 'string' ? req.query.actor.trim() : '';
  const action = typeof req.query.action === 'string' ? req.query.action.trim() : '';
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    res.status(400).json({ message: 'Limit must be a whole number from 1 to 500.' });
    return;
  }
  if ((actor && !AUDIT_FILTER_RE.test(actor)) || (action && !AUDIT_FILTER_RE.test(action))) {
    res.status(400).json({ message: 'Filters are short names like root@pam or lab. (letters, digits, @ . _ ! -).' });
    return;
  }
  res.json(await listAudit({ limit, actor, action, fees: hasRole(res.locals.caller as Caller, 'owner') }));
}));

/* ── Jobs ─────────────────────────────────────────────────────────────── */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

adminRouter.get('/jobs', canOwnerOrLab, wrap(async (_req, res) => {
  res.json(await listJobs());
}));

adminRouter.get('/jobs/:id', canOwnerOrLab, wrap(async (req, res) => {
  const job = UUID_RE.test(req.params.id) ? await getJob(req.params.id) : null;
  if (!job) {
    res.status(404).json({ message: 'No such job.' });
    return;
  }
  res.json(job);
}));

/** Resume a paused or failed job with the caller's fresh ticket; finished steps are skipped. */
adminRouter.post('/jobs/:id/resume', requirePveAdmin, wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id) || !(await resume(req.params.id, session(res)))) {
    res.status(409).json({ message: 'Only paused or failed jobs can be resumed.' });
    return;
  }
  await audit(res.locals.admin, 'job.resume', req.params.id);
  res.status(202).end();
}));

adminRouter.post('/jobs/:id/cancel', requirePveAdmin, wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id) || !(await cancel(req.params.id))) {
    res.status(409).json({ message: 'That job has already finished.' });
    return;
  }
  await audit(res.locals.admin, 'job.cancel', req.params.id);
  res.status(204).end();
}));
