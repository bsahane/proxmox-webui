import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { wrap } from '../middleware/admin.js';
import { CODE_RE, catalogue, publicCertificate, queueEnquiryAlerts, visitorPhone } from '../services/academy.js';
import { audit } from '../services/audit.js';
import { handleRazorpayWebhook } from '../services/billing.js';
import { publicCorporateReport } from '../services/institute.js';
import {
  bookDemoSlot,
  buildRobotsTxt,
  generateSitemapXml,
  getPublicCourseBySlug,
  getPublicHome,
  queueDemoBookingAlerts,
  readCorporateEnquiry,
  readDemoBookingInput,
  readLeadSubmission,
  resolvePublicOrigin,
  submitLead,
} from '../services/leads.js';
import { publicInstitute, settings } from '../services/settings.js';
import { logger } from '../utils/logger.js';

/** What a visitor who hasn't signed in may use: the public front door, courses, demos, leads, SEO and verification. */
export const publicRouter = Router();

const bad = (res: Response, message: string, status = 400) => void res.status(status).json({ message });
const idOf = (raw: string) => (/^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : 0);

function rejectLargeBody(req: Request, res: Response, next: NextFunction): void {
  if (req.body !== undefined && JSON.stringify(req.body).length > 16_384) {
    bad(res, 'Your message is too large (maximum 16 KB). Please shorten it and try again.', 413);
    return;
  }
  next();
}

// Outer IP burst ceiling so a Jio/Airtel CGNAT IP shared by many genuine students works, while floods stop.
const ipBurstLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many submissions from this network right now. Please try again in an hour.' },
});

// Per-(IP + normalised phone) limit: stops repeat spam for one number without punishing other CGNAT neighbours.
const ipPhoneLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  validate: false,
  keyGenerator: (req) => `${req.ip}:${visitorPhone(req.body?.phone) ?? 'invalid'}`,
  message: { message: 'You’ve sent a few requests already. We’ll call you back, or try again in an hour.' },
});

const lookupLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many checks. Try again in a few minutes.' },
});

publicRouter.get('/home', wrap(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await getPublicHome());
}));

publicRouter.get('/courses', wrap(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ institute: publicInstitute(settings().institute), courses: await catalogue() });
}));

publicRouter.get('/courses/:slug', wrap(async (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  const detail = await getPublicCourseBySlug(String(req.params.slug ?? ''));
  if (!detail) return bad(res, 'That course wasn’t found or is no longer listed.', 404);
  res.json(detail);
}));

publicRouter.post('/enquiries', rejectLargeBody, ipBurstLimit, ipPhoneLimit, wrap(async (req, res) => {
  // Hidden honeypot field: bots fill it in; they get the same thank-you and nothing is saved.
  if (typeof req.body?.website === 'string' && req.body.website.trim()) {
    logger.info('Dropped an enquiry that filled in the hidden field');
    return void res.status(201).json({ ok: true });
  }
  const e = readLeadSubmission(req.body, { requireConsent: false });
  if ('error' in e) return bad(res, e.error);
  const saved = await submitLead(e);
  res.status(201).json({ ok: true });
  queueEnquiryAlerts({ id: saved.id, name: e.name, phone: e.phone, course: saved.course, mode: e.mode }, saved.isNew).catch((err) =>
    logger.warn(`Enquiry ${saved.id}: couldn’t queue its WhatsApp messages: ${(err as Error).message}`),
  );
}));

publicRouter.post('/corporate-enquiries', rejectLargeBody, ipBurstLimit, ipPhoneLimit, wrap(async (req, res) => {
  if (typeof req.body?.website === 'string' && req.body.website.trim()) {
    logger.info('Dropped a corporate enquiry that filled in the hidden field');
    return void res.status(201).json({ ok: true });
  }
  const e = readCorporateEnquiry(req.body);
  if ('error' in e) return bad(res, e.error);
  const saved = await submitLead(e);
  res.status(201).json({ ok: true });
  const label = saved.course || `Corporate training (${e.company})`;
  queueEnquiryAlerts({ id: saved.id, name: e.name, phone: e.phone, course: label, mode: e.mode }, saved.isNew).catch((err) =>
    logger.warn(`Corporate enquiry ${saved.id}: couldn’t queue WhatsApp messages: ${(err as Error).message}`),
  );
}));

publicRouter.post('/demos/:id/book', rejectLargeBody, ipBurstLimit, ipPhoneLimit, wrap(async (req, res) => {
  if (typeof req.body?.website === 'string' && req.body.website.trim()) {
    logger.info('Dropped a demo booking that filled in the hidden field');
    return void res.status(201).json({ ok: true });
  }
  const input = readDemoBookingInput(req.body);
  if ('error' in input) return bad(res, input.error);
  const out = await bookDemoSlot(idOf(req.params.id), input);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  res.status(201).json({ ok: true, bookingId: out.bookingId });
  queueDemoBookingAlerts(out).catch((err) =>
    logger.warn(`Demo booking ${out.bookingId}: couldn’t queue WhatsApp confirmation: ${(err as Error).message}`),
  );
}));

publicRouter.get('/certificates/:code', lookupLimit, wrap(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const c = CODE_RE.test(code) ? await publicCertificate(code) : null;
  if (!c) return bad(res, 'No certificate has that code. Check it against the printed certificate.', 404);
  res.json({ ...c, institute: publicInstitute(settings().institute) });
}));

publicRouter.get('/corporate/:code', lookupLimit, wrap(async (req, res) => {
  res.set('X-Robots-Tag', 'noindex, nofollow');
  const report = await publicCorporateReport(String(req.params.code));
  if (!report) return bad(res, 'This corporate report link isn’t active. Ask the training coordinator for a fresh link.', 404);
  res.json(report);
}));

publicRouter.post('/webhooks/razorpay', wrap(async (req, res) => {
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  const signature = req.get('X-Razorpay-Signature') ?? '';
  const out = await handleRazorpayWebhook(rawBody, signature, req.body, undefined, {
    onAudit: (actor, action, target, detail) => audit(actor, action, target, detail),
  });
  res.status(out.status).json(out.body);
}));

publicRouter.get('/sitemap.xml', wrap(async (req, res) => {
  res.set('Content-Type', 'application/xml; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=300');
  res.send(await generateSitemapXml(resolvePublicOrigin(req)));
}));

publicRouter.get('/robots.txt', (req, res) => {
  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=300');
  res.send(buildRobotsTxt(resolvePublicOrigin(req)));
});
