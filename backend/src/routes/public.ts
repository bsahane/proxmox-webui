import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { wrap } from '../middleware/admin.js';
import { CODE_RE, addEnquiry, catalogue, publicCertificate, queueEnquiryAlerts, readEnquiry } from '../services/academy.js';
import { publicCorporateReport } from '../services/institute.js';
import { logger } from '../utils/logger.js';
import { publicInstitute, settings } from '../services/settings.js';

/** What a visitor who hasn't signed in may use: the course page, the enquiry form and certificate checks. */
export const publicRouter = Router();

const bad = (res: any, message: string, status = 400) => void res.status(status).json({ message });

// Enough for a family sharing one connection, too few to fill the list with junk.
const enquiryLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'You’ve sent a few enquiries already. We’ll call you back, or try again in an hour.' },
});
const lookupLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many checks. Try again in a few minutes.' } });

publicRouter.get('/courses', wrap(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ institute: publicInstitute(settings().institute), courses: await catalogue() });
}));

publicRouter.post('/enquiries', enquiryLimit, wrap(async (req, res) => {
  // A field people never see. Bots fill it in; they get the same thank-you and nothing is saved.
  if (typeof req.body?.website === 'string' && req.body.website.trim()) {
    logger.info('Dropped an enquiry that filled in the hidden field');
    return void res.status(201).json({ ok: true });
  }
  const e = readEnquiry(req.body);
  if ('error' in e) return bad(res, e.error);
  const saved = await addEnquiry(e);
  res.status(201).json({ ok: true });
  // After the answer, so a WhatsApp problem never costs the visitor their enquiry.
  queueEnquiryAlerts({ id: saved.id, name: e.name, phone: e.phone, course: saved.course, mode: e.mode }, saved.isNew).catch((err) =>
    logger.warn(`Enquiry ${saved.id}: couldn’t queue its WhatsApp messages: ${(err as Error).message}`),
  );
}));

publicRouter.get('/certificates/:code', lookupLimit, wrap(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const c = CODE_RE.test(code) ? await publicCertificate(code) : null;
  if (!c) return bad(res, 'No certificate has that code. Check it against the printed certificate.', 404);
  res.json({ ...c, institute: publicInstitute(settings().institute) });
}));

publicRouter.get('/corporate/:code', lookupLimit, wrap(async (req, res) => {
  const report = await publicCorporateReport(String(req.params.code));
  if (!report) return bad(res, 'This corporate report link isn’t active. Ask the training coordinator for a fresh link.', 404);
  res.json(report);
}));
