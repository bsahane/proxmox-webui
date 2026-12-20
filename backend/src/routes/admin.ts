import { Router, type Response } from 'express';
import { requireAdmin, wrap } from '../middleware/admin.js';
import { asAdmin, pveError } from '../services/proxmox.js';
import { cancel, enqueue, getJob, listJobs, resume } from '../services/jobs.js';
import { busyLabs, claimLabs, guestsByPool, insertLabs, labCount, lastStarted, listLabs, placeLabs, plannedMemory, setEndDate } from '../services/labs.js';
import { audit, listAudit } from '../services/audit.js';
import { settings } from '../services/settings.js';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { fixRole, fixZone, inventory, readiness } from '../services/readiness.js';
import { PLACEHOLDER_PASSWORD, planPlaceholders } from '../services/placeholders.js';
import {
  SLUG_RE, capacity, deleteBlueprint, getBlueprint, insertBlueprint, labMemoryMiB, listBlueprints, normalizeSpec, resolveLabNetwork, specErrors,
  templateWarnings, updateBlueprint,
} from '../services/blueprints.js';
import {
  COHORT_RE, USERID_RE, createCohort, createStudents, deleteCohort, deleteStudent, listCohorts, listStudents,
  resetPassword, studentProblems, updateStudent, type NewStudent,
} from '../services/students.js';

export const adminRouter = Router();

// Everything here runs as the calling admin against Proxmox; Proxmox checks each call.
adminRouter.use(requireAdmin);

const pve = (res: Response) => asAdmin(res.locals as { ticket: string; csrf: string });
/** The caller's ticket, handed to a job (memory only). */
const session = (res: Response) => ({ username: res.locals.admin as string, ticket: res.locals.ticket as string, csrf: res.locals.csrf as string });

adminRouter.get('/readiness', wrap(async (_req, res) => {
  res.json(await readiness(pve(res)));
}));

const fixes = { role: fixRole, 'sdn-zone': fixZone } as const;

adminRouter.post('/readiness/:check/fix', wrap(async (req, res) => {
  const check = req.params.check as keyof typeof fixes;
  if (!Object.hasOwn(fixes, check)) {
    res.status(404).json({ message: 'Nothing to fix automatically for that check.' });
    return;
  }
  await fixes[check](pve(res));
  await audit(res.locals.admin, 'readiness.fix', check);
  res.status(204).end();
}));

/* ── Cohorts (Proxmox groups named cohort-<id>) ───────────────────────── */

adminRouter.get('/cohorts', wrap(async (_req, res) => {
  res.json(await listCohorts(pve(res)));
}));

adminRouter.post('/cohorts', wrap(async (req, res) => {
  const id = String(req.body?.id ?? '').trim();
  const comment = String(req.body?.comment ?? '').trim().slice(0, 200);
  if (!COHORT_RE.test(id)) {
    res.status(400).json({ message: 'Cohort names use lowercase letters, digits, - and _ (up to 40), for example rhcsa-2027-jan.' });
    return;
  }
  await createCohort(pve(res), id, comment);
  await audit(res.locals.admin, 'cohort.create', id);
  res.status(201).json({ id, comment });
}));

adminRouter.delete('/cohorts/:id', wrap(async (req, res) => {
  const id = req.params.id;
  if (!COHORT_RE.test(id)) {
    res.status(400).json({ message: 'Invalid cohort.' });
    return;
  }
  const members = (await listStudents(pve(res))).filter((s) => s.cohort === id).length;
  if (members) {
    res.status(409).json({ message: `Move or delete its ${members} student${members === 1 ? '' : 's'} first.` });
    return;
  }
  await deleteCohort(pve(res), id);
  await audit(res.locals.admin, 'cohort.delete', id);
  res.status(204).end();
}));

/* ── Students (@pve users in a cohort) ────────────────────────────────── */

const MAX_IMPORT = 200;
const validExpire = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;

/** Look up a student by userid; answers 404 itself when it isn't one. */
async function findStudent(res: Response, userid: string) {
  const s = USERID_RE.test(userid) ? (await listStudents(pve(res))).find((x) => x.userid === userid) : undefined;
  if (!s) res.status(404).json({ message: `${userid} isn’t a student here (an @pve user in a cohort).` });
  return s;
}

adminRouter.get('/students', wrap(async (_req, res) => {
  res.json(await listStudents(pve(res)));
}));

adminRouter.post('/students', wrap(async (req, res) => {
  const { cohort, expire = 0, users } = req.body ?? {};
  if (!Array.isArray(users) || !users.length || users.length > MAX_IMPORT) {
    res.status(400).json({ message: `Send between 1 and ${MAX_IMPORT} students at a time.` });
    return;
  }
  if (!validExpire(expire)) {
    res.status(400).json({ message: 'Expiry must be a date or empty.' });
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
  await audit(res.locals.admin, 'student.create', cohort, { created: result.created.map((c) => c.userid), failed: result.failed });
  res.status(201).json(result);
}));

adminRouter.patch('/students', wrap(async (req, res) => {
  const { userids, enable, expire, cohort } = req.body ?? {};
  const change: { enable?: boolean; expire?: number; cohort?: string } = {};
  if (enable !== undefined) change.enable = enable === true;
  if (expire !== undefined) change.expire = expire;
  if (cohort !== undefined) change.cohort = cohort;
  if (!Array.isArray(userids) || !userids.length || userids.length > MAX_IMPORT || !Object.keys(change).length) {
    res.status(400).json({ message: 'Expected userids and at least one of enable, expire, cohort.' });
    return;
  }
  if (expire !== undefined && !validExpire(expire)) {
    res.status(400).json({ message: 'Expiry must be a date or empty.' });
    return;
  }
  if (cohort !== undefined && !(await listCohorts(pve(res))).some((c) => c.id === cohort)) {
    res.status(400).json({ message: 'Pick an existing cohort.' });
    return;
  }

  const byId = new Map((await listStudents(pve(res))).map((s) => [s.userid, s]));
  const updated: string[] = [];
  const failed: { userid: string; error: string }[] = [];
  for (const id of userids.map(String)) {
    const s = byId.get(id);
    if (!s) {
      failed.push({ userid: id, error: 'not a student here' });
      continue;
    }
    try {
      await updateStudent(pve(res), s, change);
      updated.push(id);
    } catch (e) {
      failed.push({ userid: id, error: pveError(e) });
    }
  }
  await audit(res.locals.admin, 'student.update', null, { change, updated, failed });
  res.json({ updated, failed });
}));

adminRouter.post('/students/:userid/password', wrap(async (req, res) => {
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

adminRouter.delete('/students/:userid', wrap(async (req, res) => {
  const s = await findStudent(res, req.params.userid);
  if (!s) return;
  const labs = await labCount(s.userid);
  if (labs) {
    res.status(409).json({ message: `${s.userid} still has ${plural(labs, 'lab')}. Delete ${labs === 1 ? 'it' : 'them'} under Labs first.` });
    return;
  }
  await deleteStudent(pve(res), s.userid);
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

adminRouter.get('/blueprints', wrap(async (_req, res) => {
  res.json(await listBlueprints());
}));

/** Dry run for the editor: structural errors, live template warnings and per-node capacity. Saves nothing. */
adminRouter.post('/blueprints/check', wrap(async (req, res) => {
  const spec = normalizeSpec(req.body?.spec);
  const { templates, nodes } = await inventory(pve(res));
  res.json({
    errors: specErrors(spec),
    warnings: templateWarnings(spec, templates),
    memoryMiB: labMemoryMiB(spec),
    capacity: capacity(spec, templates, nodes),
  });
}));

/** Build small Rocky 9 VM stand-ins for the layout's missing templates, so it can be provisioned before real RHEL templates exist. */
adminRouter.post('/blueprints/placeholder-templates', wrap(async (req, res) => {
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

adminRouter.post('/blueprints', wrap(async (req, res) => {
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

adminRouter.put('/blueprints/:id', wrap(async (req, res) => {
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
adminRouter.delete('/blueprints/:id', wrap(async (req, res) => {
  const id = blueprintId(req.params.id);
  let slug: string | null;
  try {
    slug = id === null ? null : await deleteBlueprint(id);
  } catch (e) {
    if ((e as { code?: string }).code !== '23503') throw e; // foreign_key_violation
    res.status(409).json({ message: 'Labs still use this blueprint. Delete them under Labs first.' });
    return;
  }
  if (!slug) {
    res.status(404).json({ message: 'No such blueprint.' });
    return;
  }
  await audit(res.locals.admin, 'blueprint.delete', slug);
  res.status(204).end();
}));

/* ── Labs (a blueprint cloned for one student) ────────────────────────── */

const LAB_ACTIONS = { destroy: 'Delete', reprovision: 'Re-provision', start: 'Start', stop: 'Stop', rebuild: 'Rebuild', autostop: 'Auto-stop', setEnd: 'End date' } as const;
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

adminRouter.get('/labs', wrap(async (_req, res) => {
  const [labs, pools, students] = await Promise.all([listLabs(), guestsByPool(pve(res)), listStudents(pve(res))]);
  const cohorts = new Map(students.map((s) => [s.userid, s.cohort]));
  const vmids = [...pools.values()].flat().map((g) => g.vmid);
  const stops = new Map((await AutoStopScheduleModel.getPendingFor(vmids)).map((s) => [s.vmid, new Date(s.stop_at).getTime()]));
  res.json(
    labs.map(({ spec, ...l }) => {
      const guests = pools.get(l.pool) ?? [];
      const due = guests.map((g) => stops.get(g.vmid)).filter((t): t is number => t !== undefined);
      const resolved = resolveLabNetwork(spec, l.subnet_index);
      const ipByName = new Map(resolved.machines.map((m) => [m.name, m.ip]));
      return {
        ...l,
        network: resolved.network,
        cohort: cohorts.get(l.username) ?? null,
        autostop_at: due.length ? new Date(Math.min(...due)).toISOString() : null,
        machines: guests
          .map(({ vmid, name, type, status, node }) => ({ vmid, name, type, status, node, ip: ipByName.get(name) ?? null }))
          .sort((a, b) => a.vmid - b.vmid),
      };
    }),
  );
}));

/** Ready labs nobody has started for `days` days (or ever), for reclaiming. */
adminRouter.get('/labs/idle', wrap(async (req, res) => {
  const days = Number(req.query.days ?? 14);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    res.status(400).json({ message: 'Idle days must be a whole number from 1 to 365.' });
    return;
  }
  const labs = (await listLabs()).filter((l) => l.status === 'ready');
  const last = await lastStarted(pve(res), labs.map((l) => l.pool));
  const cutoff = Date.now() - days * 86_400_000;
  res.json(
    labs
      .map((l) => ({ id: l.id, pool: l.pool, last_started: last.get(l.pool) ?? null }))
      .filter((l) => l.last_started === null || l.last_started < cutoff)
      .map((l) => ({ ...l, last_started: l.last_started === null ? null : new Date(l.last_started).toISOString() })),
  );
}));

/** Assign a blueprint to students (or a whole cohort): reserve a lab per student, then provision them in one job. */
adminRouter.post('/labs', wrap(async (req, res) => {
  const { blueprintId: rawId, users, cohort, endsAt: rawEnd } = req.body ?? {};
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
  const { templates, nodes } = await inventory(pve(res));
  let placement: string[];
  try {
    placement = placeLabs(targets.length, bp.spec, templates, nodes, await plannedMemory());
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
    return;
  }
  const { ids, skipped } = await insertLabs(bp, targets.map((userid, i) => ({ userid, node: placement[i] })), endsAt);
  if (!ids.length) {
    res.status(409).json({ message: 'Every selected student already has this blueprint.', skipped });
    return;
  }
  const jobId = await enqueue('provision', { labIds: ids, summary: `${bp.slug} for ${plural(ids.length, 'student')}` }, session(res));
  await claimLabs(ids, jobId);
  await audit(res.locals.admin, 'lab.assign', bp.slug, { users: targets.filter((u) => !skipped.includes(u)), jobId, ...(endsAt && { endsAt }) });
  res.status(202).json({ jobId, created: ids.length, skipped });
}));

const MAX_AUTOSTOP_MINUTES = 24 * 60;

adminRouter.post('/labs/actions', wrap(async (req, res) => {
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

  // An end date is just a row change, applied at once to labs in any state; the scheduler acts on it.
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
  // Class actions touch only machines, never the lab itself, so they skip unfinished labs instead of
  // waiting on them, and they don't lock labs: jobs run one at a time, so Rebuild then Start queue in order.
  if (action !== 'destroy' && action !== 'reprovision') {
    const ready = labs.filter((l) => l.status === 'ready');
    const skipped = labs.length - ready.length;
    if (!ready.length) {
      res.status(409).json({ message: 'None of those labs is ready yet.' });
      return;
    }
    const target = ready.map((l) => l.pool).join(',');
    if (action === 'autostop') {
      const mins = Number(minutes);
      if (!Number.isInteger(mins) || mins < 1 || mins > MAX_AUTOSTOP_MINUTES) {
        res.status(400).json({ message: `Auto-stop takes 1 to ${MAX_AUTOSTOP_MINUTES} minutes.` });
        return;
      }
      if (!settings().apiToken) {
        res.status(503).json({ message: 'Auto-stop needs an API token. Add one under Settings.' });
        return;
      }
      const pools = await guestsByPool(pve(res));
      const stopAt = new Date(Date.now() + mins * 60_000);
      const guests = ready.flatMap((l) => pools.get(l.pool) ?? []);
      for (const g of guests)
        await AutoStopScheduleModel.create({ vmid: g.vmid, node_name: g.node, vm_name: g.name, vm_type: g.type, stop_at: stopAt, created_by: res.locals.admin });
      await audit(res.locals.admin, 'lab.autostop', target, { minutes: mins });
      res.json({ machines: guests.length, stopAt, skipped });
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

/* ── Audit log ────────────────────────────────────────────────────────── */

const AUDIT_FILTER_RE = /^[A-Za-z0-9@._!-]{1,64}$/;

adminRouter.get('/audit', wrap(async (req, res) => {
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
  res.json(await listAudit({ limit, actor, action }));
}));

/* ── Jobs ─────────────────────────────────────────────────────────────── */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

adminRouter.get('/jobs', wrap(async (_req, res) => {
  res.json(await listJobs());
}));

adminRouter.get('/jobs/:id', wrap(async (req, res) => {
  const job = UUID_RE.test(req.params.id) ? await getJob(req.params.id) : null;
  if (!job) {
    res.status(404).json({ message: 'No such job.' });
    return;
  }
  res.json(job);
}));

/** Resume a paused or failed job with the caller's fresh ticket; finished steps are skipped. */
adminRouter.post('/jobs/:id/resume', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id) || !(await resume(req.params.id, session(res)))) {
    res.status(409).json({ message: 'Only paused or failed jobs can be resumed.' });
    return;
  }
  await audit(res.locals.admin, 'job.resume', req.params.id);
  res.status(202).end();
}));

adminRouter.post('/jobs/:id/cancel', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id) || !(await cancel(req.params.id))) {
    res.status(409).json({ message: 'That job has already finished.' });
    return;
  }
  await audit(res.locals.admin, 'job.cancel', req.params.id);
  res.status(204).end();
}));
