import { Router, type Request, type Response } from 'express';
import {
  CsrfError, hasRole, isOwnerClaimed, requireOwnerOrPveAdmin, requireRole, requireStaff, resolveCaller, wrap, type Caller,
} from '../middleware/admin.js';
import { query } from '../database/index.js';
import { audit } from '../services/audit.js';
import {
  addSessions, changeEnquiry, changeSession, cohortAttendance, deleteSession, issueCertificate, listCertificates, listEnquiries,
  listSessions, myCourse, readCertificate, readEnquiryChange, readInstitute, readMarks, readRepeat, readSession, revokeCertificate, saveMarks, sessionDates, sessionMarks,
} from '../services/academy.js';
import {
  admitLead, archiveEnquiry, computePublicStats, deleteDemoSlot, deletePublicTestimonial, deletePublicTrainer, getLeadTimeline,
  listAdminBatches, listAdminDemos, listAdminTestimonials, listAdminTrainers, readBatchMeta, readDemoSlot, readManualLeadInput,
  readPublicTestimonial, readPublicTrainer, saveBatchMeta, saveDemoSlot, savePublicTestimonial, savePublicTrainer, submitLead,
  updateDemoBookingStatus,
} from '../services/leads.js';
import {
  applyToPlacement, bookExamSlot, buildCorporateReport, cancelOwnExamBooking, createDoubt, createSurvey, deleteCorporateClient,
  deleteExamSlot, deletePlacementJob, deleteSurvey, draftDoubtReply, getBatchSyllabus, getDoubtThread, listAdminDoubts,
  listAdminExamCentre, listAdminPlacements, listCohortSurveys, listCorporateClients, listStudentDoubts, listStudentExamCentre,
  listStudentPlacements, listStudentSurveys, readClassAlerts, readCorporateClient, readDoubtInput, readExamSlot, readPlacementJob,
  readStudentProfile, readSurveyInput, readSurveyResponse, replyToDoubt, rotateCorporateCode, saveCorporateClient, saveExamSlot,
  savePlacementJob, saveStudentProfile, sendAbsenceAlertsForSession, setBatchCourse, setDoubtStatus, submitSurveyResponse,
  toggleSurvey, toggleSyllabusItem, updateExamBooking, updatePlacementApplication,
} from '../services/institute.js';
import {
  createCourseLesson,
  deleteCourseLesson,
  getStudentToday,
  listCourseLessons,
  listStudentLessons,
  readLessonInput,
  setStudentLessonComplete,
  updateCourseLesson,
} from '../services/learning.js';
import {
  getNotificationSettingsView, listUserNotifications, markNotificationsRead, readMarkNotificationsInput, readNotificationSettings,
} from '../services/notify.js';
import {
  checkCertificateEligibility,
  createRazorpayPaymentLink,
  getBillingSettingsView,
  getUpiPayView,
  readCertificateGates,
  submitUpiClaim,
} from '../services/billing.js';
import {
  bookInterviewSlot,
  cancelOwnInterviewBooking,
  deleteCorporateProposal,
  deleteInterviewSlot,
  exportStudentData,
  getStudentAchievements,
  isSegmentId,
  listAdminInterviews,
  listAdminReferrals,
  listCorporateProposals,
  listStudentInterviews,
  listStudentReferrals,
  previewCampaignSegment,
  readCorporateProposal,
  readGrowthSettings,
  readInterviewBookingPatch,
  readInterviewSlot,
  readReferralRewardInput,
  rewardReferral,
  saveCorporateProposal,
  saveInterviewSlot,
  sendManualReviewRequests,
  sendSegmentedCampaign,
  setStudentLeaderboardOptIn,
  updateInterviewBooking,
} from '../services/growth.js';
import { getPerson, listRosterStudents, rosterPve } from '../services/people.js';
import { publicInstitute, saveSettings, settings } from '../services/settings.js';
import { COHORT_RE, USERID_RE, ownCohorts } from '../services/students.js';

const bad = (res: Response, message: string, status = 400) => void res.status(status).json({ message });
const idOf = (raw: string) => (/^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : 0); // 0 matches no row
const studentsOf = (res: Response) => listRosterStudents(rosterPve(res.locals));

/** Enquiries, timetables, attendance, syllabus, feedback, doubts, placements, exam centre, corporate and certificates. */
export const academyRouter = Router();
academyRouter.use(requireStaff);

/* Institute details and automatic WhatsApp class alerts */

academyRouter.get('/institute', requireOwnerOrPveAdmin, (_req, res) => {
  res.json(settings().institute);
});

academyRouter.put('/institute', requireOwnerOrPveAdmin, wrap(async (req, res) => {
  const i = readInstitute(req.body);
  if ('error' in i) return bad(res, i.error);
  await saveSettings({ institute: i });
  await audit(res.locals.admin, 'settings.institute', i.name, {
    email: Boolean(i.email),
    showLiveStats: i.showLiveStats,
    enquiryNumberId: i.enquiryNumberId,
    enquiryReply: Boolean(i.enquiryReply),
    staffPhones: i.staffPhones.length,
  });
  res.json(i);
}));

academyRouter.get('/class-alerts', requireRole('owner', 'trainer', 'lab_admin'), (_req, res) => {
  res.json(settings().classAlerts);
});

academyRouter.put('/class-alerts', requireRole('owner', 'trainer', 'lab_admin'), wrap(async (req, res) => {
  const a = readClassAlerts(req.body);
  if ('error' in a) return bad(res, a.error);
  await saveSettings({ classAlerts: a });
  await audit(res.locals.admin, 'settings.class_alerts', null, a);
  res.json(a);
}));

academyRouter.get('/notification-settings', requireOwnerOrPveAdmin, (_req, res) => {
  res.json(getNotificationSettingsView());
});

academyRouter.put('/notification-settings', requireOwnerOrPveAdmin, wrap(async (req, res) => {
  const parsed = readNotificationSettings(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  await saveSettings(parsed);
  await audit(res.locals.admin, 'settings.notifications', parsed.whatsappDriver, {
    cloudConfigured: Boolean(parsed.whatsappCloud.phoneNumberId && parsed.whatsappCloud.accessTokenEnc),
    overrides: Object.keys(parsed.notifications).length,
  });
  res.json(getNotificationSettingsView());
}));

/* Growth settings, referrals, Google review automation & segmented WhatsApp campaigns */
const canGrowth = requireRole('owner', 'counsellor');
const canReferralsRead = requireRole('owner', 'accountant', 'counsellor');
const canReferralsReward = requireRole('owner', 'accountant');
const canCorporateProposals = requireRole('owner', 'placement', 'counsellor', 'lab_admin');

academyRouter.get('/growth-settings', canGrowth, (_req, res) => {
  res.json(settings().growth);
});

academyRouter.put('/growth-settings', canGrowth, wrap(async (req, res) => {
  const parsed = readGrowthSettings(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  await saveSettings({ growth: parsed });
  await audit(res.locals.admin, 'settings.growth', null, parsed);
  res.json(settings().growth);
}));

academyRouter.post('/growth/review-request', canGrowth, wrap(async (req, res) => {
  const out = await sendManualReviewRequests(req.body?.userids, res.locals.admin);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'growth.review_request', null, out);
  res.json(out);
}));

academyRouter.get('/referrals', canReferralsRead, wrap(async (_req, res) => {
  res.json(await listAdminReferrals());
}));

academyRouter.post('/referrals/:id/reward', canReferralsReward, wrap(async (req, res) => {
  const parsed = readReferralRewardInput(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  const out = await rewardReferral(idOf(req.params.id), parsed, res.locals.admin);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'referral.reward', out.referrerUserid, {
    id: out.id,
    status: out.status,
    rewardAmount: out.rewardAmount,
    applyToEnrolmentId: parsed.applyToEnrolmentId,
    adjustmentId: out.adjustmentId,
  });
  res.json(out);
}));

academyRouter.get('/campaigns/preview', canGrowth, wrap(async (req, res) => {
  const segment = req.query.segment;
  if (!isSegmentId(segment)) return bad(res, 'Choose a valid campaign audience segment.');
  res.json(await previewCampaignSegment(segment));
}));

academyRouter.post('/campaigns/send', canGrowth, wrap(async (req, res) => {
  const out = await sendSegmentedCampaign(req.body, res.locals.admin);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'campaign.send', out.segment, {
    broadcastId: out.id,
    queued: out.queued,
    sender: out.senderName,
  });
  res.status(202).json({ id: out.id, segment: out.segment, queued: out.queued });
}));

/* Enquiries / Unified Leads (owner, counsellor, or legacy Proxmox admin) */
const canAdmissions = requireRole('owner', 'counsellor', 'lab_admin');
const canAdmitLead = requireRole('owner', 'counsellor', 'accountant');
const canBatchesOrDemos = requireRole('owner', 'counsellor', 'trainer', 'lab_admin');
const canPublicSite = requireRole('owner', 'counsellor');

academyRouter.get('/enquiries', canAdmissions, wrap(async (req, res) => {
  const includeArchived = req.query.archived === '1' || req.query.archived === 'true';
  res.json(await listEnquiries({ includeArchived }));
}));

academyRouter.post('/enquiries', canAdmissions, wrap(async (req, res) => {
  const parsed = readManualLeadInput(req.body, res.locals.admin);
  if ('error' in parsed) return bad(res, parsed.error);
  const saved = await submitLead(parsed);
  await audit(res.locals.admin, 'enquiry.create', parsed.name, {
    id: saved.id,
    source: parsed.source,
    leadType: parsed.leadType,
  });
  res.status(201).json({ id: saved.id });
}));

academyRouter.get('/enquiries/:id/events', requireRole('owner', 'counsellor', 'accountant', 'lab_admin'), wrap(async (req, res) => {
  const timeline = await getLeadTimeline(idOf(req.params.id));
  if (!timeline) return bad(res, 'That enquiry wasn’t found.', 404);
  res.json(timeline);
}));

academyRouter.patch('/enquiries/:id', canAdmissions, wrap(async (req, res) => {
  const c = readEnquiryChange(req.body);
  if ('error' in c) return bad(res, c.error);
  const name = await changeEnquiry(idOf(req.params.id), c, res.locals.admin);
  if (!name) return bad(res, 'That enquiry was deleted. Reload the page.', 404);
  await audit(res.locals.admin, 'enquiry.change', name, {
    id: idOf(req.params.id),
    status: c.status,
    ...(c.assignedTo !== undefined ? { assignedTo: c.assignedTo } : {}),
    ...(c.lostReason !== undefined ? { lostReason: c.lostReason } : {}),
  });
  res.status(204).end();
}));

academyRouter.delete('/enquiries/:id', canAdmissions, wrap(async (req, res) => {
  const name = await archiveEnquiry(idOf(req.params.id), res.locals.admin);
  if (!name) return bad(res, 'That enquiry was already archived.', 404);
  await audit(res.locals.admin, 'enquiry.archive', name, { id: idOf(req.params.id) });
  res.status(204).end();
}));

academyRouter.post('/enquiries/:id/admit', canAdmitLead, wrap(async (req, res) => {
  const caller = res.locals.caller as Caller;
  const canCustomTerms =
    hasRole(caller, 'owner', 'accountant') || (caller.hasPveAdmin && !(await isOwnerClaimed()));
  const out = await admitLead(idOf(req.params.id), req.body, {
    actor: res.locals.admin,
    canCustomTerms,
  });
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'enquiry.admit', out.userid, {
    enquiryId: idOf(req.params.id),
    cohort: out.student.cohort,
    enrolmentId: out.enrolmentId,
  });
  res.status(201).json(out);
}));

/* Batches metadata (schedule, seat capacity, trainer, public listing) */

academyRouter.get('/batches', canBatchesOrDemos, wrap(async (_req, res) => {
  res.json(await listAdminBatches(rosterPve(res.locals)));
}));

academyRouter.put('/batches/:id', canBatchesOrDemos, wrap(async (req, res) => {
  const batchId = String(req.params.id ?? '');
  if (!COHORT_RE.test(batchId)) return bad(res, 'Pick a valid batch.');
  const meta = readBatchMeta(req.body);
  if ('error' in meta) return bad(res, meta.error);
  const out = await saveBatchMeta(batchId, meta, rosterPve(res.locals));
  if ('error' in out) return bad(res, out.error, out.status);
  await audit(res.locals.admin, 'batch.update', batchId, {
    courseId: meta.courseId,
    startsOn: meta.startsOn,
    capacity: meta.capacity,
    listed: meta.listed,
  });
  res.json(out.batch);
}));

/* Free demo slots & bookings */

academyRouter.get('/demos', canBatchesOrDemos, wrap(async (_req, res) => {
  res.json(await listAdminDemos());
}));

const putDemoSlot = wrap(async (req, res) => {
  const s = readDemoSlot(req.body);
  if ('error' in s) return bad(res, s.error);
  try {
    const isCreate = req.params.id === undefined;
    const id = await saveDemoSlot(isCreate ? null : idOf(req.params.id), s, res.locals.admin);
    if (id === null) return bad(res, 'That demo slot wasn’t found.', 404);
    await audit(res.locals.admin, 'demo.slot', s.title, { id, startsAt: s.startsAt.toISOString(), seats: s.seats });
    res.status(isCreate ? 201 : 200).json({ id });
  } catch (e) {
    if ((e as { code?: string }).code === '23503') return bad(res, 'That course doesn’t exist.', 404);
    throw e;
  }
});
academyRouter.post('/demos', canBatchesOrDemos, putDemoSlot);
academyRouter.put('/demos/:id', canBatchesOrDemos, putDemoSlot);

academyRouter.delete('/demos/:id', canBatchesOrDemos, wrap(async (req, res) => {
  const title = await deleteDemoSlot(idOf(req.params.id));
  if (!title) return bad(res, 'That demo slot was already deleted.', 404);
  await audit(res.locals.admin, 'demo.slot.delete', title, { id: idOf(req.params.id) });
  res.status(204).end();
}));

academyRouter.patch('/demos/bookings/:id', canBatchesOrDemos, wrap(async (req, res) => {
  const out = await updateDemoBookingStatus(idOf(req.params.id), req.body?.status, res.locals.admin);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'demo.booking', out.name, { id: idOf(req.params.id), status: out.status });
  res.status(204).end();
}));

/* Public site trust content (trainers & student testimonials) */

academyRouter.get('/public-site', canPublicSite, wrap(async (_req, res) => {
  const [trainers, testimonials, stats] = await Promise.all([
    listAdminTrainers(),
    listAdminTestimonials(),
    computePublicStats(true),
  ]);
  res.json({
    institute: settings().institute,
    trainers,
    testimonials,
    stats,
  });
}));

const putTrainer = wrap(async (req, res) => {
  const t = readPublicTrainer(req.body);
  if ('error' in t) return bad(res, t.error);
  const isCreate = req.params.id === undefined;
  const id = await savePublicTrainer(isCreate ? null : idOf(req.params.id), t);
  if (id === null) return bad(res, 'That trainer profile wasn’t found.', 404);
  await audit(res.locals.admin, 'public.trainer', t.name, { id, listed: t.listed });
  res.status(isCreate ? 201 : 200).json({ id });
});
academyRouter.post('/trainers', canPublicSite, putTrainer);
academyRouter.put('/trainers/:id', canPublicSite, putTrainer);

academyRouter.delete('/trainers/:id', canPublicSite, wrap(async (req, res) => {
  const name = await deletePublicTrainer(idOf(req.params.id));
  if (!name) return bad(res, 'That trainer profile was already deleted.', 404);
  await audit(res.locals.admin, 'public.trainer.delete', name, { id: idOf(req.params.id) });
  res.status(204).end();
}));

const putTestimonial = wrap(async (req, res) => {
  const t = readPublicTestimonial(req.body);
  if ('error' in t) return bad(res, t.error);
  const isCreate = req.params.id === undefined;
  const id = await savePublicTestimonial(isCreate ? null : idOf(req.params.id), t);
  if (id === null) return bad(res, 'That testimonial wasn’t found.', 404);
  await audit(res.locals.admin, 'public.testimonial', t.studentName, { id, listed: t.listed });
  res.status(isCreate ? 201 : 200).json({ id });
});
academyRouter.post('/testimonials', canPublicSite, putTestimonial);
academyRouter.put('/testimonials/:id', canPublicSite, putTestimonial);

academyRouter.delete('/testimonials/:id', canPublicSite, wrap(async (req, res) => {
  const name = await deletePublicTestimonial(idOf(req.params.id));
  if (!name) return bad(res, 'That testimonial was already deleted.', 404);
  await audit(res.locals.admin, 'public.testimonial.delete', name, { id: idOf(req.params.id) });
  res.status(204).end();
}));

/* Timetable, attendance, syllabus progress and module feedback */
const canTeach = requireRole('owner', 'trainer', 'lab_admin');

academyRouter.get('/classes', canTeach, wrap(async (req, res) => {
  const cohort = String(req.query.cohort ?? '');
  if (!COHORT_RE.test(cohort)) return bad(res, 'Pick a batch.');
  const [sessions, attendance, syllabus, surveys, courses, students] = await Promise.all([
    listSessions(cohort),
    cohortAttendance(cohort),
    getBatchSyllabus(cohort),
    listCohortSurveys(cohort),
    query('SELECT id, name FROM courses WHERE active ORDER BY name'),
    studentsOf(res),
  ]);
  const roster = students.filter((s) => s.cohort === cohort).map((s) => ({ userid: s.userid, name: `${s.firstname} ${s.lastname}`.trim() || s.username }));
  res.json({ sessions, attendance, roster, syllabus, surveys, courses: courses.rows, alerts: settings().classAlerts });
}));

academyRouter.post('/classes', canTeach, wrap(async (req, res) => {
  const s = readSession(req.body);
  if ('error' in s) return bad(res, s.error);
  const r = readRepeat(req.body);
  if ('error' in r) return bad(res, r.error);
  const added = await addSessions(s, sessionDates(s.startsAt, r.repeat, r.count), res.locals.admin);
  await audit(res.locals.admin, 'class.add', s.cohort, { topic: s.topic, count: added });
  res.status(201).json({ added });
}));

academyRouter.put('/classes/:id', canTeach, wrap(async (req, res) => {
  const s = readSession(req.body);
  if ('error' in s) return bad(res, s.error);
  if (!(await changeSession(idOf(req.params.id), s, req.body.cancelled === true))) return bad(res, 'That class was deleted. Reload the page.', 404);
  await audit(res.locals.admin, req.body.cancelled === true ? 'class.cancel' : 'class.change', s.cohort, { id: idOf(req.params.id), topic: s.topic });
  res.status(204).end();
}));

academyRouter.delete('/classes/:id', canTeach, wrap(async (req, res) => {
  const topic = await deleteSession(idOf(req.params.id));
  if (!topic) return bad(res, 'That class was already deleted.', 404);
  await audit(res.locals.admin, 'class.delete', topic, { id: idOf(req.params.id) });
  res.status(204).end();
}));

academyRouter.get('/classes/:id/marks', canTeach, wrap(async (req, res) => {
  res.json(await sessionMarks(idOf(req.params.id)));
}));

academyRouter.put('/classes/:id/marks', canTeach, wrap(async (req, res) => {
  const marks = readMarks(req.body?.marks);
  if ('error' in marks) return bad(res, marks.error);
  const sessionId = idOf(req.params.id);
  if (!(await saveMarks(sessionId, marks, res.locals.admin))) return bad(res, 'That class was cancelled or deleted, so it has no register.', 409);
  await audit(res.locals.admin, 'class.attendance', null, { id: sessionId, marked: marks.length });

  let alerted = 0;
  if (settings().classAlerts.enabled && settings().classAlerts.absenceAlert && marks.some((m) => m.status === 'absent')) {
    const students = await studentsOf(res).catch(() => []);
    const names = new Map(students.map((s) => [s.userid, `${s.firstname} ${s.lastname}`.trim() || s.username]));
    alerted = await sendAbsenceAlertsForSession(sessionId, names, res.locals.admin).catch(() => 0);
  }
  res.json({ alerted });
}));

academyRouter.put('/syllabus/:cohort', canTeach, wrap(async (req, res) => {
  const cohort = String(req.params.cohort ?? '');
  if (!COHORT_RE.test(cohort)) return bad(res, 'Pick a valid batch.');
  const rawCourse = req.body?.courseId ?? null;
  const courseId = rawCourse === null || rawCourse === '' ? null : idOf(String(rawCourse));
  if (rawCourse !== null && rawCourse !== '' && courseId === 0) return bad(res, 'Pick a course from the list.');
  if (!(await setBatchCourse(cohort, courseId, res.locals.admin))) return bad(res, 'That course doesn’t exist.', 404);
  await audit(res.locals.admin, 'syllabus.course', cohort, { courseId });
  res.status(204).end();
}));

academyRouter.post('/syllabus/:cohort/toggle', canTeach, wrap(async (req, res) => {
  const cohort = String(req.params.cohort ?? '');
  if (!COHORT_RE.test(cohort)) return bad(res, 'Pick a valid batch.');
  const itemKey = typeof req.body?.itemKey === 'string' ? req.body.itemKey.trim() : '';
  if (!itemKey) return bad(res, 'Pick a syllabus topic.');
  const out = await toggleSyllabusItem(cohort, itemKey, req.body?.covered === true, res.locals.admin);
  if ('error' in out) return bad(res, out.error);
  await audit(res.locals.admin, 'syllabus.progress', cohort, { itemKey, covered: req.body?.covered === true });
  res.status(204).end();
}));

academyRouter.post('/surveys', canTeach, wrap(async (req, res) => {
  const s = readSurveyInput(req.body);
  if ('error' in s) return bad(res, s.error);
  const id = await createSurvey(s, res.locals.admin);
  await audit(res.locals.admin, 'survey.create', s.cohort, { id, title: s.title });
  res.status(201).json({ id });
}));

academyRouter.patch('/surveys/:id', canTeach, wrap(async (req, res) => {
  const active = req.body?.active === true;
  if (!(await toggleSurvey(idOf(req.params.id), active))) return bad(res, 'That survey wasn’t found.', 404);
  await audit(res.locals.admin, active ? 'survey.open' : 'survey.close', null, { id: idOf(req.params.id) });
  res.status(204).end();
}));

academyRouter.delete('/surveys/:id', canTeach, wrap(async (req, res) => {
  const title = await deleteSurvey(idOf(req.params.id));
  if (!title) return bad(res, 'That survey was already deleted.', 404);
  await audit(res.locals.admin, 'survey.delete', title, { id: idOf(req.params.id) });
  res.status(204).end();
}));

/* Structured learning path (modules -> lessons per course) */

academyRouter.get('/courses/:courseId/lessons', canTeach, wrap(async (req, res) => {
  const courseId = idOf(req.params.courseId);
  const lessons = courseId ? await listCourseLessons(courseId) : null;
  if (lessons === null) return bad(res, 'That course wasn’t found.', 404);
  res.json(lessons);
}));

academyRouter.post('/courses/:courseId/lessons', canTeach, wrap(async (req, res) => {
  const courseId = idOf(req.params.courseId);
  if (!courseId) return bad(res, 'That course wasn’t found.', 404);
  const parsed = readLessonInput(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  const created = await createCourseLesson(courseId, parsed);
  if ('error' in created) return bad(res, created.error, created.status ?? 400);
  await audit(res.locals.admin, 'lesson.create', created.title, {
    id: created.id,
    courseId,
    moduleTitle: created.module_title,
    objectiveTag: created.objective_tag,
  });
  res.status(201).json(created);
}));

academyRouter.put('/lessons/:id', canTeach, wrap(async (req, res) => {
  const lessonId = idOf(req.params.id);
  if (!lessonId) return bad(res, 'That lesson wasn’t found.', 404);
  const parsed = readLessonInput(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  const updated = await updateCourseLesson(lessonId, parsed);
  if ('error' in updated) return bad(res, updated.error, updated.status ?? 400);
  await audit(res.locals.admin, 'lesson.update', updated.title, {
    id: updated.id,
    courseId: updated.course_id,
    moduleTitle: updated.module_title,
    objectiveTag: updated.objective_tag,
  });
  res.json(updated);
}));

academyRouter.delete('/lessons/:id', canTeach, wrap(async (req, res) => {
  const lessonId = idOf(req.params.id);
  const deleted = lessonId ? await deleteCourseLesson(lessonId) : null;
  if (!deleted) return bad(res, 'That lesson was already deleted.', 404);
  await audit(res.locals.admin, 'lesson.delete', deleted.title, {
    id: lessonId,
    courseId: deleted.course_id,
  });
  res.status(204).end();
}));

/* Doubts / tickets */

academyRouter.get('/doubts', canTeach, wrap(async (_req, res) => {
  res.json(await listAdminDoubts());
}));

academyRouter.get('/doubts/:id', canTeach, wrap(async (req, res) => {
  const thread = await getDoubtThread(idOf(req.params.id), null);
  if (!thread) return bad(res, 'That doubt wasn’t found.', 404);
  res.json(thread);
}));

academyRouter.post('/doubts/:id/reply', canTeach, wrap(async (req, res) => {
  const out = await replyToDoubt(
    idOf(req.params.id),
    { userid: null, author: res.locals.admin, fromStaff: true },
    req.body?.body,
    req.body?.attachment ?? req.body?.attachment_data,
  );
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'doubt.reply', out.student, { id: idOf(req.params.id) });
  res.status(204).end();
}));

academyRouter.post('/doubts/:id/draft', canTeach, wrap(async (req, res) => {
  const out = await draftDoubtReply(idOf(req.params.id));
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'doubt.draft', null, { id: idOf(req.params.id) });
  res.json(out);
}));

academyRouter.patch('/doubts/:id', canTeach, wrap(async (req, res) => {
  if (!(await setDoubtStatus(idOf(req.params.id), null, req.body?.status))) return bad(res, 'Choose open or resolved.', 400);
  await audit(res.locals.admin, 'doubt.status', null, { id: idOf(req.params.id), status: req.body?.status });
  res.status(204).end();
}));

/* Placements & internships */
const canCareers = requireRole('owner', 'placement', 'lab_admin');
const canExamCentre = requireRole('owner', 'placement', 'trainer', 'lab_admin');

academyRouter.get('/placements', canCareers, wrap(async (_req, res) => {
  res.json(await listAdminPlacements());
}));

const putPlacementJob = wrap(async (req, res) => {
  const j = readPlacementJob(req.body);
  if ('error' in j) return bad(res, j.error);
  const id = await savePlacementJob(req.params.id === undefined ? null : idOf(req.params.id), j, res.locals.admin);
  if (id === null) return bad(res, 'That opening wasn’t found.', 404);
  await audit(res.locals.admin, 'placement.job', `${j.company}: ${j.title}`, { id });
  res.json({ id });
});
academyRouter.post('/placements/jobs', canCareers, putPlacementJob);
academyRouter.put('/placements/jobs/:id', canCareers, putPlacementJob);

academyRouter.delete('/placements/jobs/:id', canCareers, wrap(async (req, res) => {
  const title = await deletePlacementJob(idOf(req.params.id));
  if (!title) return bad(res, 'That opening was already deleted.', 404);
  await audit(res.locals.admin, 'placement.job.delete', title, { id: idOf(req.params.id) });
  res.status(204).end();
}));

academyRouter.patch('/placements/applications/:id', canCareers, wrap(async (req, res) => {
  const out = await updatePlacementApplication(idOf(req.params.id), req.body);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'placement.application', out.student, { id: idOf(req.params.id), status: out.status });
  res.status(204).end();
}));

/* Red Hat exam centre */

academyRouter.get('/exam-centre', canExamCentre, wrap(async (_req, res) => {
  res.json(await listAdminExamCentre());
}));

const putExamSlot = wrap(async (req, res) => {
  const s = readExamSlot(req.body);
  if ('error' in s) return bad(res, s.error);
  const id = await saveExamSlot(req.params.id === undefined ? null : idOf(req.params.id), s, res.locals.admin);
  if (id === null) return bad(res, 'That exam slot wasn’t found.', 404);
  await audit(res.locals.admin, 'exam_centre.slot', s.examCode, { id, startsAt: s.startsAt.toISOString() });
  res.json({ id });
});
academyRouter.post('/exam-centre/slots', canExamCentre, putExamSlot);
academyRouter.put('/exam-centre/slots/:id', canExamCentre, putExamSlot);

academyRouter.delete('/exam-centre/slots/:id', canExamCentre, wrap(async (req, res) => {
  try {
    const code = await deleteExamSlot(idOf(req.params.id));
    if (!code) return bad(res, 'That exam slot was already deleted.', 404);
    await audit(res.locals.admin, 'exam_centre.slot.delete', code, { id: idOf(req.params.id) });
    res.status(204).end();
  } catch (e) {
    if ((e as { code?: string }).code !== '23503') throw e;
    bad(res, 'Students have booked this slot. Close it to new bookings instead.', 409);
  }
}));

academyRouter.patch('/exam-centre/bookings/:id', canExamCentre, wrap(async (req, res) => {
  const out = await updateExamBooking(idOf(req.params.id), req.body);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'exam_centre.booking', out.student, { id: idOf(req.params.id), status: out.status });
  res.status(204).end();
}));

/* Corporate batches and HR training reports */

academyRouter.get('/corporate', canCareers, wrap(async (_req, res) => {
  res.json(await listCorporateClients());
}));

const putCorporate = wrap(async (req, res) => {
  const c = readCorporateClient(req.body);
  if ('error' in c) return bad(res, c.error);
  const out = await saveCorporateClient(req.params.id === undefined ? null : idOf(req.params.id), c, res.locals.admin);
  if (!out) return bad(res, 'That corporate client wasn’t found.', 404);
  await audit(res.locals.admin, 'corporate.save', c.company, { id: out.id, cohorts: c.cohorts });
  res.json(out);
});
academyRouter.post('/corporate', canCareers, putCorporate);
academyRouter.put('/corporate/:id', canCareers, putCorporate);

academyRouter.post('/corporate/:id/rotate-code', canCareers, wrap(async (req, res) => {
  const code = await rotateCorporateCode(idOf(req.params.id));
  if (!code) return bad(res, 'That corporate client wasn’t found.', 404);
  await audit(res.locals.admin, 'corporate.rotate_code', null, { id: idOf(req.params.id) });
  res.json({ portalCode: code });
}));

academyRouter.delete('/corporate/:id', canCareers, wrap(async (req, res) => {
  const company = await deleteCorporateClient(idOf(req.params.id));
  if (!company) return bad(res, 'That corporate client was already deleted.', 404);
  await audit(res.locals.admin, 'corporate.delete', company, { id: idOf(req.params.id) });
  res.status(204).end();
}));

academyRouter.get('/corporate/:id/report', canCareers, wrap(async (req, res) => {
  const row = (await query('SELECT id, company, contact_name, cohorts FROM corporate_clients WHERE id = $1', [idOf(req.params.id)])).rows[0];
  if (!row) return bad(res, 'That corporate client wasn’t found.', 404);
  const students = await studentsOf(res);
  const roster = students.map((s) => ({ userid: s.userid, name: `${s.firstname} ${s.lastname}`.trim() || s.username, cohort: s.cohort }));
  res.json({ ...(await buildCorporateReport(row, roster)), institute: settings().institute });
}));

/* Corporate proposals / quotes (SKY-Q-YYYY-NNN) */

academyRouter.get('/corporate-proposals', canCorporateProposals, wrap(async (_req, res) => {
  res.json(await listCorporateProposals());
}));

const putCorporateProposal = wrap(async (req, res) => {
  const parsed = readCorporateProposal(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  const isCreate = req.params.id === undefined;
  const out = await saveCorporateProposal(isCreate ? null : idOf(req.params.id), parsed, res.locals.admin);
  if (!out) return bad(res, 'That corporate proposal wasn’t found.', 404);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, isCreate ? 'corporate.proposal.create' : 'corporate.proposal.update', out.quoteNo, {
    id: out.id,
    company: parsed.company,
    amount: parsed.amount,
    status: parsed.status,
  });
  res.status(isCreate ? 201 : 200).json(out);
});
academyRouter.post('/corporate-proposals', canCorporateProposals, putCorporateProposal);
academyRouter.put('/corporate-proposals/:id', canCorporateProposals, putCorporateProposal);

academyRouter.delete('/corporate-proposals/:id', canCorporateProposals, wrap(async (req, res) => {
  const quoteNo = await deleteCorporateProposal(idOf(req.params.id));
  if (!quoteNo) return bad(res, 'That corporate proposal was already deleted.', 404);
  await audit(res.locals.admin, 'corporate.proposal.delete', quoteNo, { id: idOf(req.params.id) });
  res.status(204).end();
}));

/* Mock interviews & curated technical interview question bank */

academyRouter.get('/interviews', canExamCentre, wrap(async (_req, res) => {
  res.json(await listAdminInterviews());
}));

const putInterviewSlot = wrap(async (req, res) => {
  const parsed = readInterviewSlot(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  const isCreate = req.params.id === undefined;
  const id = await saveInterviewSlot(isCreate ? null : idOf(req.params.id), parsed, res.locals.admin);
  if (id === null) return bad(res, 'That mock interview slot wasn’t found.', 404);
  await audit(res.locals.admin, 'interview.slot', parsed.title, {
    id,
    track: parsed.track,
    startsAt: parsed.startsAt.toISOString(),
    seats: parsed.seats,
  });
  res.status(isCreate ? 201 : 200).json({ id });
});
academyRouter.post('/interviews/slots', canExamCentre, putInterviewSlot);
academyRouter.put('/interviews/slots/:id', canExamCentre, putInterviewSlot);

academyRouter.delete('/interviews/slots/:id', canExamCentre, wrap(async (req, res) => {
  const title = await deleteInterviewSlot(idOf(req.params.id));
  if (!title) return bad(res, 'That mock interview slot was already deleted.', 404);
  await audit(res.locals.admin, 'interview.slot.delete', title, { id: idOf(req.params.id) });
  res.status(204).end();
}));

academyRouter.patch('/interviews/bookings/:id', canExamCentre, wrap(async (req, res) => {
  const patch = readInterviewBookingPatch(req.body);
  if ('error' in patch) return bad(res, patch.error);
  const out = await updateInterviewBooking(idOf(req.params.id), patch);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'interview.booking', out.student, {
    id: idOf(req.params.id),
    status: out.status,
    rating: patch.rating,
  });
  res.status(204).end();
}));

/* Certificates */

/** Course names for the certificate form. Names only, so admins who aren't owners can use it. */
academyRouter.get('/course-names', requireRole('owner', 'placement', 'trainer', 'lab_admin'), wrap(async (_req, res) => {
  res.json((await query('SELECT name FROM courses WHERE active ORDER BY name')).rows.map((r) => r.name));
}));

academyRouter.get('/certificates', requireRole('owner', 'placement', 'trainer', 'lab_admin'), wrap(async (_req, res) => {
  res.json(await listCertificates());
}));

academyRouter.get('/certificate-gates', canCareers, (_req, res) => {
  res.json(settings().certificateGates);
});

academyRouter.put('/certificate-gates', requireRole('owner'), wrap(async (req, res) => {
  const parsed = readCertificateGates(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  await saveSettings({ certificateGates: parsed });
  await audit(res.locals.admin, 'certificate.gates', null, parsed);
  res.json(settings().certificateGates);
}));

academyRouter.get('/certificates/eligibility/:userid', canCareers, wrap(async (req, res) => {
  const userid = String(req.params.userid ?? '');
  if (!USERID_RE.test(userid)) return bad(res, 'Pick a valid student.');
  res.json(await checkCertificateEligibility(userid));
}));

academyRouter.post('/certificates', canCareers, wrap(async (req, res) => {
  const c = readCertificate(req.body);
  if ('error' in c) return bad(res, c.error);
  const s = (await studentsOf(res)).find((x) => x.userid === c.userid);
  if (!s) return bad(res, 'Pick a student from the list.');

  const eligibility = await checkCertificateEligibility(c.userid);
  let didOverride = false;
  let overrideReason = '';
  if (eligibility.blockers.length > 0) {
    const caller = res.locals.caller as Caller;
    const isOwnerCaller =
      hasRole(caller, 'owner') || (caller.hasPveAdmin && !(await isOwnerClaimed()));
    const summary = eligibility.blockers.join(' ');
    if (!isOwnerCaller) {
      return void res.status(409).json({
        message: `Certificate gates not met: ${summary}`,
        blockers: eligibility.blockers,
        eligibility,
      });
    }
    if (req.body?.overrideGates !== true) {
      return void res.status(409).json({
        message: `Certificate gates not met: ${summary}`,
        blockers: eligibility.blockers,
        eligibility,
      });
    }
    overrideReason = typeof req.body?.overrideReason === 'string' ? req.body.overrideReason.trim().slice(0, 300) : '';
    if (!overrideReason) {
      return bad(res, 'Give a reason for overriding the certificate eligibility gates.', 400);
    }
    didOverride = true;
  }

  const student = `${s.firstname} ${s.lastname}`.trim() || s.username;
  const out = await issueCertificate({ ...c, student, cohort: s.cohort }, res.locals.admin);
  if (didOverride) {
    await audit(res.locals.admin, 'certificate.gate_override', c.userid, {
      code: out.code,
      course: c.course,
      reason: overrideReason,
      blockers: eligibility.blockers,
      unpaidBalance: eligibility.unpaidBalance,
      attendancePct: eligibility.attendancePct,
      bestExamPct: eligibility.bestExamPct,
    });
  }
  await audit(res.locals.admin, 'certificate.issue', c.userid, { code: out.code, course: c.course });
  res.status(201).json(out);
}));

academyRouter.post('/certificates/:id/revoke', canCareers, wrap(async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
  if (!reason) return bad(res, 'Say why it is being revoked. Anyone checking the code will see it is no longer valid.');
  const code = await revokeCertificate(idOf(req.params.id), reason, res.locals.admin);
  if (!code) return bad(res, 'That certificate is already revoked.', 409);
  await audit(res.locals.admin, 'certificate.revoke', code, { reason });
  res.status(204).end();
}));

/* ── A student's own course, doubts, surveys, placements and exam centre ── */

export const meRouter = Router();

interface StudentIdentity {
  userid: string;
  student: string;
  cohorts: string[];
  isStudent: boolean;
}

async function resolveMe(req: Request, res: Response): Promise<StudentIdentity | null> {
  let caller: Caller | null;
  try {
    caller = await resolveCaller(req);
  } catch (e) {
    if (e instanceof CsrfError) {
      bad(res, e.message, 403);
      return null;
    }
    throw e;
  }
  if (!caller) {
    bad(res, 'Your session has ended. Sign in again.', 401);
    return null;
  }
  if (!caller.isStudent || !USERID_RE.test(caller.actor)) {
    return { userid: caller.actor, student: caller.displayName || caller.actor.replace(/@[^@]+$/, ''), cohorts: [], isStudent: false };
  }

  let cohorts = caller.pveTicket ? await ownCohorts(caller.pveTicket, caller.actor).catch(() => []) : [];
  const person = await getPerson(caller.actor);
  if (!cohorts.length && person?.cohort) cohorts = [person.cohort];
  const full = person ? `${person.firstname} ${person.lastname}`.trim() : '';
  return {
    userid: caller.actor,
    student: full || caller.displayName || caller.actor.replace(/@pve$/, ''),
    cohorts,
    isStudent: true,
  };
}

function requireStudent(me: StudentIdentity | null, res: Response): me is StudentIdentity {
  if (!me) return false;
  if (!me.isStudent) {
    bad(res, 'Sign in with a student account to use this.', 403);
    return false;
  }
  return true;
}

meRouter.get('/today', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!me) return;
  res.json(await getStudentToday(me));
}));

meRouter.get('/lessons', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  res.json(await listStudentLessons(me.userid, me.cohorts));
}));

meRouter.post('/lessons/:id/complete', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const lessonId = idOf(req.params.id);
  if (!lessonId) return bad(res, 'That lesson wasn’t found.', 404);
  if (typeof req.body?.completed !== 'boolean') {
    return bad(res, 'Specify completed: true or false.');
  }
  const out = await setStudentLessonComplete(me.userid, me.cohorts, lessonId, req.body.completed);
  if ('error' in out) return bad(res, out.error, out.status);
  res.json({ ok: true, ...out });
}));

meRouter.get('/course', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!me) return;
  const uid = me.isStudent ? me.userid : '';
  const [base, syllabi, lessons, surveys, doubts, placements, examCentre] = await Promise.all([
    myCourse(uid, me.cohorts),
    Promise.all(me.cohorts.map((c) => getBatchSyllabus(c))),
    me.isStudent ? listStudentLessons(uid, me.cohorts) : Promise.resolve([]),
    me.isStudent ? listStudentSurveys(uid, me.cohorts) : Promise.resolve([]),
    me.isStudent ? listStudentDoubts(uid) : Promise.resolve([]),
    me.isStudent ? listStudentPlacements(uid, me.cohorts) : Promise.resolve({ profile: null, jobs: [], applications: [] }),
    me.isStudent ? listStudentExamCentre(uid) : Promise.resolve({ slots: [], bookings: [] }),
  ]);
  res.json({
    cohorts: me.cohorts,
    institute: publicInstitute(settings().institute),
    upiPay: getUpiPayView(),
    razorpayEnabled: getBillingSettingsView().razorpayEnabled,
    ...base,
    syllabi: syllabi.filter((x) => x !== null),
    lessons,
    surveys,
    doubts,
    placements,
    examCentre,
  });
}));

/* Student self-service online fee payment links & direct UPI UTR claims */

meRouter.post('/enrolments/:id/payment-link', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const out = await createRazorpayPaymentLink(idOf(req.params.id), {
    amount: req.body?.amount,
    actor: me.userid,
    expectUserid: me.userid,
  });
  if ('error' in out) return bad(res, out.error, out.status);
  res.status(201).json({ orderId: out.orderId, shortUrl: out.shortUrl, amount: out.amount });
}));

meRouter.post('/enrolments/:id/upi-claim', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const out = await submitUpiClaim(idOf(req.params.id), me.userid, me.student, req.body);
  if ('error' in out) return bad(res, out.error, out.status);
  res.status(201).json(out);
}));

/* Student doubts */

meRouter.post('/doubts', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const d = readDoubtInput(req.body);
  if ('error' in d) return bad(res, d.error);
  const out = await createDoubt({ userid: me.userid, student: me.student, cohort: me.cohorts[0] ?? '' }, d);
  if (typeof out !== 'number') return bad(res, out.error);
  res.status(201).json({ id: out });
}));

meRouter.get('/doubts/:id', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const thread = await getDoubtThread(idOf(req.params.id), me.userid);
  if (!thread) return bad(res, 'That doubt wasn’t found.', 404);
  res.json(thread);
}));

meRouter.post('/doubts/:id/reply', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const out = await replyToDoubt(
    idOf(req.params.id),
    { userid: me.userid, author: me.student, fromStaff: false },
    req.body?.body,
    req.body?.attachment ?? req.body?.attachment_data,
  );
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  res.status(204).end();
}));

meRouter.patch('/doubts/:id', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  if (!(await setDoubtStatus(idOf(req.params.id), me.userid, req.body?.status))) return bad(res, 'Choose open or resolved.', 400);
  res.status(204).end();
}));

/* Student module feedback */

meRouter.post('/surveys/:id', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const r = readSurveyResponse(req.body);
  if ('error' in r) return bad(res, r.error);
  const out = await submitSurveyResponse(idOf(req.params.id), me.userid, me.cohorts, r);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  res.status(204).end();
}));

/* Student placement profile & applications */

meRouter.put('/profile', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const p = readStudentProfile(req.body);
  if ('error' in p) return bad(res, p.error);
  await saveStudentProfile(me.userid, p);
  res.status(204).end();
}));

meRouter.post('/placements/:id/apply', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const out = await applyToPlacement(idOf(req.params.id), { userid: me.userid, student: me.student, cohorts: me.cohorts }, req.body?.note);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  res.status(201).json(out);
}));

/* Student Red Hat exam centre bookings */

meRouter.post('/exam-centre/:id/book', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const out = await bookExamSlot(idOf(req.params.id), { userid: me.userid, student: me.student, cohort: me.cohorts[0] ?? '' }, req.body?.redhatId);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  res.status(201).json(out);
}));

meRouter.delete('/exam-centre/bookings/:id', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  if (!(await cancelOwnExamBooking(idOf(req.params.id), me.userid)))
    return bad(res, 'Only a pending booking for an upcoming slot can be cancelled online. Contact the exam coordinator.', 409);
  res.status(204).end();
}));

/* Student & account notifications */

meRouter.get('/notifications', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!me) return;
  res.json(await listUserNotifications(me.userid));
}));

meRouter.post('/notifications/read', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!me) return;
  const parsed = readMarkNotificationsInput(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  const marked = await markNotificationsRead(me.userid, parsed);
  res.json({ marked });
}));

/* Student referrals, mock interviews, badges/leaderboard & DPDP personal data export */

meRouter.get('/referrals', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  res.json(await listStudentReferrals(me.userid));
}));

meRouter.get('/interviews', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  res.json(await listStudentInterviews(me.userid));
}));

meRouter.post('/interviews/:id/book', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const out = await bookInterviewSlot(idOf(req.params.id), { userid: me.userid, student: me.student });
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  res.status(201).json(out);
}));

meRouter.delete('/interviews/bookings/:id', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  if (!(await cancelOwnInterviewBooking(idOf(req.params.id), me.userid))) {
    return bad(res, 'Only an active booking for an upcoming interview slot can be cancelled.', 409);
  }
  res.status(204).end();
}));

meRouter.get('/achievements', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  res.json(await getStudentAchievements(me));
}));

meRouter.put('/leaderboard-opt-in', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  if (typeof req.body?.optIn !== 'boolean') {
    return bad(res, 'Specify optIn: true or false.');
  }
  const optIn = await setStudentLeaderboardOptIn(me.userid, req.body.optIn);
  res.json({ optIn });
}));

meRouter.get('/data-export', wrap(async (req, res) => {
  const me = await resolveMe(req, res);
  if (!requireStudent(me, res)) return;
  const exported = (await exportStudentData(me.userid)) ?? {
    schemaVersion: 'dpdp-2026-12',
    exportedAt: new Date().toISOString(),
    userid: me.userid,
    profile: null,
    contact: null,
    careerProfile: null,
    enrolments: [],
    attendance: [],
    lessonProgress: [],
    doubts: [],
    examAttempts: [],
    examCentreBookings: [],
    interviewBookings: [],
    placementApplications: [],
    certificates: [],
    labPoints: null,
    referrals: [],
    notifications: [],
  };
  const safeName = me.userid.replace(/[^a-z0-9_-]/gi, '-');
  res.setHeader('Content-Disposition', `attachment; filename="skynet-data-export-${safeName}.json"`);
  res.json(exported);
}));
