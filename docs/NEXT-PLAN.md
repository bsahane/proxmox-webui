# Next plan (handoff)

Written 2026-12-17 for whichever agent picks this up next. Read it top to bottom before touching code. It is self-contained: you don't need the earlier chat.

**Where things stand:** Phases 0–4 of [ADMIN-PLAN.md](ADMIN-PLAN.md) are built, committed (`6e49160`) and live-tested on a real Proxmox VE host. **Phase 5 (5.1–5.4) is built and committed, but not yet live-tested** (see the "As built" note in ADMIN-PLAN). The app also has themes now (SkyNet default, Aesthetic, Classic; see [DESIGN.md](../DESIGN.md)). Next up: the live checks for 5.1–5.2 and 5.5, then 5.6.

---

## 1. Read first

| File | Why |
|---|---|
| [PRODUCT.md](../PRODUCT.md) | What the app is, who uses it, design principles. |
| [ADMIN-PLAN.md](ADMIN-PLAN.md) | The full design. Sections 2–8 explain concepts, networking, permissions, data model, API and UI. Section 9 has an "As built" note per phase; keep that habit. |
| `backend/src/services/jobs.ts` | The job runner. Every long admin task is a job. Understand `step()`, `resume()`, and why tickets live in memory only. |
| `backend/src/services/labs.ts` | Provision/destroy/class-action jobs. Pattern to copy for new jobs. |
| `backend/src/routes/admin.ts` | All `/api/admin/*` routes. Pattern to copy for new routes. |
| `frontend/src/pages/AdminLabs.tsx` | The Labs grid and bulk bar. Pattern to copy for new admin UI. |

## 2. Run it locally

Postgres runs in Docker as `proxmox-webui-pg` on `localhost:5433` (`docker start proxmox-webui-pg` if it's stopped).

```bash
# backend (watch mode) on :4001
cd backend && PORT=4001 NODE_ENV=development POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=change-me npx tsx watch src/index.ts

# frontend on :5175, proxying /api to :4001 and /api2 to Proxmox
cd frontend && PROXMOX_URL=https://192.168.1.208:8006 BACKEND_URL=http://localhost:4001 npm run dev -- --port 5175 --strictPort
```

These are also in `.claude/launch.json`. Sign in at `http://localhost:5175` with a Proxmox admin account (the user does this; never type their password).

**Checks to run before every commit:**

```bash
cd backend && npx tsc --noEmit -p . && POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=change-me npm test
cd frontend && npx tsc --noEmit -p .
```

The backend tests need those env vars (config throws without `POSTGRES_PASSWORD`, and `jobs.test.ts` uses the real DB). Currently 20 tests, all passing.

## 3. Ground rules

### Safety: this is a live homelab
- The Proxmox host (`192.168.1.208`, node `pve`) runs **about 40 real services** (VMIDs 100–137, 200–231). Never stop, change or delete a guest that isn't inside an Exam Lab pool and tagged `examlab`. The existing code enforces this (`guestsIn(pool)`, `tagged()`); keep it that way.
- **Applying SDN (`PUT /cluster/sdn`) reloads networking on the node.** Any job that creates or deletes VNets does this. Ask the user before running such a job live.
- Ask the user before any live test that creates VMs, users or tokens. Clean up everything a test creates, and check that nothing is left (guests, disks on `local-hdd`, pools, VNets, `@pve` users, `cohort-*` groups).
- Never create API tokens or enter passwords yourself. The auto-stop token is the user's to create (Admin → Settings).

### House style (match it)
- **Smallest working diff.** Reuse what exists before writing anything new. No new dependencies unless unavoidable. No abstractions with one user.
- Where a shortcut has a known limit, leave a `// ponytail:` comment naming the limit and the upgrade path (see `labs.ts`).
- **Proxmox stays the source of truth.** Store only what Proxmox can't.
- **No new permission model.** Admin routes sit behind `requireAdmin` (Sys.Modify on `/`). Every admin write adds an `audit(...)` row.
- **Validate at the trust boundary** (regexes like `USERID_RE`, `SLUG_RE`, integer and range checks) and answer 400 with a sentence a human can act on.
- **Jobs:** every step is an idempotent "ensure X", named so a resumed job skips finished steps. One bad lab must not stop the others; rethrow `Cancelled`.
- **UI copy:** plain sentences, say what is lost before anything destructive (`ConfirmDialog`), no jargon. Reuse `Button`, `Modal` (from `AdminStudents.tsx`), `ConfirmDialog`, `StatusDot`, `Alert`, `Loading`, and the `panel`/`th`/`td` classes.
- **Tests:** one small `node:test` file per service with pure logic (see `labs.test.ts`). Test logic, not Proxmox.
- **Schema changes:** add the next numbered file in `backend/database/migrations/` (`NNN_what_it_does.sql`, e.g. `002_enquiry_source.sql`). Never edit a file that has already been applied (`001_baseline.sql` included): add a new one. `initDatabase()` applies pending files on boot, in order, each in its own transaction, under an advisory lock, and records them in `schema_migrations`; `npm run migrate` does the same without starting the server. Still prefer `IF NOT EXISTS` forms. `backend/database/init.sql` is frozen: don't mirror changes there.
- After finishing a phase, add an **"As built"** note under it in `ADMIN-PLAN.md`, in the same style as Phases 0–4.

### Commits
- Conventional, descriptive subject. No push unless the user asks.

## 4. Gotchas already learned (don't rediscover them)

- **`cluster/resources` lags a finished task by a few seconds.** Jobs wait for it (`guestsIn`), and the Labs grid keeps polling fast for 20 s after class jobs end. Any new UI that shows machine state after an action needs the same care.
- **Proxmox keeps a VM's `description` across snapshot rollback.** To test Rebuild, change `cores` or `memory`, not the description.
- **Containers on `dir` storage can't be snapshotted**, so they can't be provisioned (no Rebuild point).
- **`local` storage is full (0 GB free).** Use `local-hdd` for test templates.
- **Jobs run one at a time** in creation order. Class actions (start/stop/rebuild) deliberately don't lock labs; lifecycle actions (destroy/reprovision) do (`claimLabs` / `busyLabs`).
- **A backend restart pauses running jobs** (`waiting_for_admin`) because the admin ticket was in memory. Resume hands over a fresh ticket. This is by design: no admin secret is ever stored.
- Live testing without real OS images: create a 128 MB, no-OS VM with a 1 GB qcow2 disk on `local-hdd`, convert it to a template (VMID 9900 was used), use it in a throwaway blueprint, then delete it.

---

## 5. Work items, in order

### 5.1 Lab end dates (`ends_at`): Phase 5, part 1. ✅ Built; live check owed

**Goal:** an assignment can have an end date. When it passes, the lab's machines stop. After a grace period an admin confirms deletion with one click.

1. **Schema:** `ALTER TABLE labs ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ` in `initDatabase()` and `init.sql`.
2. **API:**
   - `POST /api/admin/labs` accepts optional `endsAt` (ISO date, must be in the future).
   - `POST /api/admin/labs/actions` gets action `setEnd` with `endsAt` (or `null` to clear), applied directly like `autostop` (no job). Audit it.
   - `GET /api/admin/labs` already returns `l.*`, so `ends_at` comes for free.
3. **Expiry (stop):** in `services/scheduler.ts`, on the existing cron tick, find ready labs with `ends_at <= NOW()` whose machines are still running, and shut them down with the **auto-stop token** (reuse `shutdownVm`). The token has `VM.PowerMgmt` on `/vms`, so no admin ticket is needed. If no token is set, skip and let the Overview show a warning.
4. **Expiry (delete after grace):** this must **not** run unattended, because deleting needs the admin's ticket and the plan forbids storing one.
   - After `ends_at` + grace (default 7 days; a constant is fine), insert a `destroy` job row with status `waiting_for_admin` and `payload.summary = "Delete N expired labs"`. That needs a small helper in `jobs.ts` that inserts a job without a session; `resume()` already accepts `waiting_for_admin`.
   - Don't create a second job for labs that already have one: check `busyLabs`, and call `claimLabs` so they show as busy.
   - The Jobs page already shows **Resume**. Pressing it is the admin's confirmation. Make the job's summary say this clearly.
5. **UI:**
   - Assign dialog: optional "Ends on" `<input type="date">`.
   - Labs grid: an "Ends" column; past dates shown in `text-danger`.
   - Bulk bar: "End date…" button opening a `Modal` with a date input and a "No end date" option.
   - Overview: if any labs are expired and the auto-stop token is missing, say so.
6. **Tests:** a pure function `expiredLabs(labs, now, graceDays)` that returns `{ toStop, toDelete }`, unit-tested on the boundaries (exactly at `ends_at`, exactly at grace).
   - **Live check still owed:** set an end date on a throwaway lab, then move it into the past in Postgres (`UPDATE labs SET ends_at = NOW() - interval '1 minute'`), because the API refuses past dates. Restart the backend with `LAB_END_GRACE_DAYS=0`. The auto-stop token must have **VM.Audit** as well as VM.PowerMgmt on `/vms`.
7. **Done when:** a lab with `ends_at` a minute in the past gets its machines shut down on the next tick. With the grace temporarily set to 0, a paused "Delete expired labs" job appears in Jobs, and Resume deletes it cleanly.

### 5.2 Idle-lab report: Phase 5, part 2. ✅ Built; live check owed

**Goal:** find labs nobody has started in N days and reclaim them with one click.

1. Students power machines straight through the Proxmox API (the frontend calls `/api2/json`), so the app never sees those starts. Use Proxmox's own task log instead: `GET nodes/{node}/tasks?vmid=<id>&typefilter=qmstart` (and `vzstart` for containers), `limit=1`. The newest start across a lab's machines is the lab's "last used".
   - `// ponytail:` one call per machine. Fine for a few hundred machines; cache per request or batch with `nodes/{node}/tasks?since=` if it gets slow.
2. `GET /api/admin/labs/idle?days=14` returns labs with `last_started` (or `null` = never) older than N days.
3. UI: a filter in the Labs tab ("Idle for 14+ days"). The existing Select all → Delete or Re-provision does the reclaiming, so no new actions are needed.
4. **Done when:** a lab created and never started shows as "never started", and one started today doesn't.

### 5.3 Audit page: Phase 5, part 3. ✅ Built

1. `GET /api/admin/audit?limit=100&actor=&action=` reads `audit_log` newest first. Validate `limit` (1–500) and filter values (short strings). Add paging with `before=<id>` only if needed.
2. New **Audit** tab (`frontend/src/pages/AdminAudit.tsx`, route `/admin/audit`, add the tab to the admin layout): a table of when, who, action, target, and the details as a short summary. Filter chips by action prefix (`student.`, `lab.`, `blueprint.`, `cohort.`, `job.`, `settings.`).
3. **Done when:** assigning a lab, running Rebuild and resetting a password all appear there with the right actor.

### 5.4 Small cleanups (do alongside, low risk)

- ✅ Done: `init.sql` no longer creates the unused `system_logs` and `user_sessions` tables, the function, or the insert. Existing volumes still have them; ask the user before adding any `DROP TABLE`.
- The Auto-stop dialog says "This replaces any earlier auto-stop", but nothing lets an admin **clear** auto-stop for a class. Add a "Cancel auto-stop" bulk action only if the user asks.

### 5.5 Verification still owed by Phases 3–4 (needs the user)

These need real RHEL templates or a token, which only the user can provide. Ask; don't fake them.

- [ ] **Auto-stop with a real token:** the user adds a token under Settings. Set auto-stop to 2 min on a test lab and confirm the machines shut down, and that the grid's Auto-stop column shows the time.
- [ ] **Student sign-in:** a test student signs in and sees exactly their own lab's machines on the Lab page and in exam mode (the lab picker shows only their pools).
- [ ] **Isolation:** with real OS templates, `servera` in one lab can't ping another lab's `servera` (same IP, different VNet), nor the internet in `isolated` mode. Later this can be automated with `qemu-guest-agent` `agent/exec`.

### 5.6 E2E tests (README roadmap item 10)

Playwright isn't installed yet; ask before adding it as a dev dependency. Scope: sign in → Lab page → exam mode, with the Proxmox API mocked through `page.route('/api2/json/**')`. Keep it to one spec file at first.

---

### 5.7 Updates and WhatsApp (built 2026-12-23)

Design, Red Hat comparison and what comes next: [ACCESS-PLAN.md](ACCESS-PLAN.md). Checked against a mock Proxmox and a mock OpenWA only. Still owed, and needs the user:

- [ ] **A real number:** start OpenWA (`--profile whatsapp`), link a spare number by QR code, and send one message to the user's own phone.
- [ ] **A real student sign-in:** a student in a `cohort-*` group sees only the updates for their cohort.

### 5.8 WhatsApp desk (built 2026-12-23)

`/admin/desk` drafts replies to class enquiries; an admin approves every one, unless automatic sending is on for that number (added 2026-12-24, off by default; the rules are in "Sending by itself" in `desk.ts`). Any mix of linked numbers can be on it, each with its own AI switch. Code: `backend/src/services/desk.ts`, `backend/src/services/ai.ts` (providers), `frontend/src/pages/AdminDesk.tsx`. It polls OpenWA, so it needs no webhook. Checked against stand-ins for Proxmox, OpenWA and the AI services only. Still owed, and needs the user:

- [ ] **A real key and number:** the user sets up an AI provider and puts an enquiry number on the desk, then writes in from another phone and approves one reply.
- [ ] **Draft quality:** read the first 20 or so real drafts before relying on the class details, and before turning on automatic sending.

Not built: answers about a student's own lab or points, a daily summary.

### 5.9 Interface rework and exam history (built 2026-12-24)

What changed: [ADMIN-PLAN.md](ADMIN-PLAN.md), Phase 7. Checked against a mock Proxmox only. Still owed, and needs the user:

- [ ] **A real exam:** a test student starts an exam on a lab with a question paper, marks a few tasks, ends it, and finds it under Past exams and in Admin → Exams.
- [ ] **The admin Lab page on the real server:** guests outside labs show no Start all, Shut down all or Auto-stop.

### 5.10 Improvement plan, sprint 1 (built 2026-12-26)

The owner approved [IMPROVEMENT-PLAN.md](IMPROVEMENT-PLAN.md): a plan from the owner's, student's and prospect's point of view, plus a technical audit. Sprint 1 covers its Phase 0 and quick wins 1–3:

- **CI** (`.github/workflows/ci.yml`), a backend ESLint config, and Docker log rotation.
- **Versioned migrations** (`backend/database/migrations/`, `schema_migrations`, advisory lock). See "Schema changes" in §3.
- **Exam fixes S1–S7:**
  - grading lock on power, rebuild and automatic shutdowns, expiring 60 min after the attempt ends
  - countdown from the server's deadline
  - no unrecorded graded starts
  - an honest `rebuilt` flag
  - check-by-check results kept in Past exams
  - ticket renewal on wake
  - marks saved on the attempt
- **Enquiry WhatsApp reply and staff alert** (Settings → Institute), and due follow-ups in Needs attention.
- **Institute branding** on sign-in, verify, receipts and reminders. Receipts show the balance as of that payment.
- **`/` is the course page for visitors**; sign-in moved to `/login`.

Checked with unit and DB tests, both typechecks, lint, the build, and a browser walk of the public pages (unconfigured dev server only). Still owed, and needs the user:

- [ ] **A real graded exam:** shut-down is refused while grading runs, the countdown matches the server, and Show result reopens the checks after a refresh.
- [ ] **A real enquiry:** with a linked number chosen under Settings → Institute, the visitor and the staff numbers each get one message.
- [ ] **The public pages on a configured server:** institute name, footer and the phone Call/WhatsApp bar (the dev DB had no institute settings; run `scripts/seed-skynet.sql` or fill Settings → Institute).
- [ ] **First boot of the migration runner on the production volume:** expect one `Applied migration 001_baseline.sql` log line and no errors. Take a backup first (`./backup.sh`).

Next from the plan: decisions D1–D10 (§10 of IMPROVEMENT-PLAN), then Phase 1 (people, roles, app-owned sessions, notification hub).

### 5.11 Improvement plan, Phase 1: people, staff roles, HttpOnly sessions & notification hub (built 2026-12-26)

With owner decisions D1 (`Yes: app-owned people, staff roles and HttpOnly sessions`), all 6 staff roles (`owner`, `counsellor`, `trainer`, `accountant`, `placement`, `lab_admin`), password + WhatsApp OTP reset for staff, and unchanged Proxmox credentials for students:

- **Migrations `002_notifications.sql` and `003_people_roles_sessions.sql`:** `notifications`, `batches`, `people`, `staff_users`, `app_sessions`, and `staff_password_resets`.
- **HttpOnly sessions, CSRF & CSP (`services/auth.ts`, `routes/auth.ts`, `middleware/admin.ts`):** `el_session` (`HttpOnly; SameSite=Strict`) holds an opaque token; Proxmox tickets stay encrypted server-side in `app_sessions` and auto-renew every 15 minutes (no `PVEAuthCookie` or ticket in `localStorage`). Mutating `/api/*` requests require `X-CSRF-Token`; SPA and JSON routes set `Content-Security-Policy` (`script-src 'self'`).
- **People, walk-ins & 6 staff roles (`services/people.ts`, `AdminStaff.tsx`, `AdminStudents.tsx`):** roster syncs Proxmox students into `people` and lets Counsellors/Accountants/Owners admit walk-in students (`has_pve_account = false`) before a lab exists. Regrouped admin navigation into 8 role-filtered workspaces (`Today`, `Admissions`, `Students`, `Teaching`, `Careers`, `Money`, `Lab infrastructure`, `System`), added `/admin/staff`, WhatsApp 6-digit forgot-password reset for staff on `/login`, and self-service password change in the masthead.
- **Notification hub & WhatsApp Cloud API driver (`services/notify.ts`, `services/openwa.ts`):** unified `notify()` across 11 events (`doubt.reply`, `placement.stage`, `exam.graded`, 25%/10% `points.low`, class/fee/enquiry events), student bell inbox, per-event channel toggles, and a pluggable Meta Cloud API `v20.0` driver alongside OpenWA.

Still owed on the live server:
- [ ] **Console smoke check under `el_session`:** sign in as a student and as a Proxmox admin and open a VM noVNC / LXC xterm.js console (verifies server-side ticket injection end-to-end against live `pveproxy`).
- [ ] **Staff account & WhatsApp OTP reset:** create one Counsellor account under **Admin → Staff & roles**, sign in on `/login` (lands on **Today** with Admissions & Students only), and test *"Forgot staff password?"* with a linked WhatsApp number.

Next from [IMPROVEMENT-PLAN.md](IMPROVEMENT-PLAN.md): **Phase 2 (Front door)** — unified `leads` (merging Enquiries + Desk + corporate), `/courses/:slug` pages & upcoming batches with seat caps, demo slot booking, and one-click **Admit** conversion.

### 5.12 Improvement plan, Phase 2: front door, unified leads CRM, demo bookings, QR certificates & SEO (built 2026-12-26)

With owner decisions D3 (hide fees by default until `show_fee` is toggled on per course), D8 (live aggregate trust counters + admin-curated trainers & testimonials), and D2 (work on single domain + optional `PUBLIC_DOMAIN_NAME` public-host isolation in nginx):

- **Migration `004_front_door_leads.sql`:** `courses` (`slug`, `faq`, `trainer_name`, `brochure_url`), `batches` (`course_id`, `starts_on`, `ends_on`, `timing`, `mode`, `capacity`, `trainer`, `listed`), unified `enquiries` columns, `lead_events`, `demo_slots`, `demo_bookings`, `public_trainers`, `public_testimonials`, and corporate portal `expires_at` / `views_count` / `last_viewed_at`.
- **Public front door & SEO (`Courses.tsx`, `CourseDetail.tsx`, `CorporateTraining.tsx`, `Privacy.tsx`, `Verify.tsx`, `lib/qr.ts`, `lib/seo.ts`):** Home & `/courses/:slug` pages with `EducationalOrganization` and `Course` + `FAQPage` JSON-LD, `/sitemap.xml` + `/robots.txt`, upcoming batches with live seats left, free demo slot booking (`FOR UPDATE` seat lock + WhatsApp confirmation & 1-hr reminder), trainers & testimonials, `/corporate` proposal form, `/privacy` DPDP & AI Desk disclosure, UTM session capture, and scannable ISO 18004 SVG QR codes on `/verify/:code` certificates.
- **Admissions CRM (`AdminEnquiries.tsx`, `services/leads.ts`, `services/desk.ts`):** 4-tab Admissions workspace (**Leads**, **Demo slots**, **Batches**, **Public site**), automatic WhatsApp Desk → Lead sync, activity timeline (`lead_events` + Desk preview), counsellor assignment, required lost reasons, soft-archive, 15-min unattended lead escalation, and one-click **Admit** (`people` + optional `enrolments`). Corporate HR reports now strip `username`, scope metrics to cohort session dates, enforce link expiry, and set `noindex`.

Next from [IMPROVEMENT-PLAN.md](IMPROVEMENT-PLAN.md): **Phase 3 (Student success)** — Student **Today** home, structured learning path (modules → lessons with notes, labs, recordings & homework), objective-tagged exam readiness engine & mini-drills, mobile console key row & paste helper, and alumni access; OR **Phase 4 (Money)** — Razorpay/UPI online fee links, GST/FY PDF invoices, refunds/write-offs, revenue reports & CSV/Tally export, and daily owner WhatsApp digest.

### 5.13 Improvement plan, Phase 3: student success, readiness engine, mobile console keys & alumni access (built 2026-12-26)

With owner decisions D9 (automatic 7-day & 1-day expiry warnings + RHLS-style reset of unused points on renewal) and unified WhatsApp OTP password reset for students + alumni sign-in:

- **Migration `005_student_success.sql`:** `class_sessions.recording_url`, `course_lessons`, `student_lesson_progress`, `notes.(is_drill, drill_minutes, objective_tag)`, `exam_attempts.params`, `point_daily_usage`, `people.(password_hash, is_alumni)`, `student_password_resets`, and `doubt_messages.attachment_data`.
- **Today home, learning path & readiness (`services/learning.ts`, `services/grading.ts`, `Dashboard.tsx`, `MyCourse.tsx`, `Exam.tsx`):** `/api/me/today` card (next class & recordings, homework lessons, per-objective mastery & weak areas, practice streak, answered doubts, fee due), `[objective]` check tags across `rhcsa-practice-1.checks`, parameterized `# @param` variants & `rhcsa-selinux-drill`, unbiased surveys, screenshot paste/upload on doubts, printable A4 resume preview, and Exam Centre readiness + Red Hat ID prefill.
- **Mobile console, daily usage, expiry warnings & alumni (`Console.tsx`, `lib/console-keys.ts`, `services/points.ts`, `services/auth.ts`):** touch special-key strip (`Ctrl`/`Alt` latch, `Esc`, `Tab`, `Ctrl+C`, arrows, `Ctrl+Alt+Del`), *"Type text"* VNC/xterm paste helper, mobile Notes drawer while running, per-lab daily usage ledger, RHLS points reset on renewal, 7-day & 1-day expiry warnings, and unified student WhatsApp OTP reset + **Skynet Alumni Hub**.

Next from [IMPROVEMENT-PLAN.md](IMPROVEMENT-PLAN.md): **Phase 4 (Money)** — online fee payment links & webhook auto-receipts (Razorpay/UPI), GST-ready PDF invoices with FY series (`SKY/26-27/0001`), refunds/write-offs/scholarships/coupons, certificate gates, collections/forecast/ageing reports + CSV/Tally export, infra cost per student, and the 9 PM daily owner WhatsApp digest.

### 5.14 Improvement plan, Phase 4: money, GST/FY invoices, Razorpay & UPI QR, reports/Tally export, certificate gates & daily owner digest (built 2026-12-26)

With owner decisions D4 (Razorpay Payment Links + webhook auto-receipts AND direct static UPI QR fallback), D6 (toggleable GST tax invoice + non-GST fee receipt mode with gap-free FY series `SKY/26-27/0001`), and configurable certificate gates with audited Owner override:

- **Migration `006_money_invoices_reports.sql`:** `invoice_counters`, `payments` FY/GST/gateway columns + Indian FY `invoice_no` backfill, `enrolments.(coupon_code, discount_reason)`, `fee_coupons`, `fee_adjustments` (`refund` with `credit_note_no`, `write_off`, `scholarship`), `payment_orders` (`razorpay` & `upi_qr`), and `proxmox_nodes.(monthly_cost_inr, watts, kwh_rate_inr)`.
- **Invoices, online payments & audited adjustments (`services/billing.ts`, `services/fees.ts`, `components/invoice-sheet.tsx`, `AdminFees.tsx`, `MyCourse.tsx`):** gap-free FY invoice & credit-note numbering (`SKY/26-27/0001`, `SKY/CN/26-27/0001`), paise-exact GST breakup (`CGST`+`SGST` or `IGST`), A4 printable `<InvoiceModal />` & `<CreditNoteModal />`, O3 write-off audit fix when marking `'left'`, coupons, Razorpay Payment Links + HMAC-SHA256 webhook auto-receipts (`/api/public/webhooks/razorpay`), and scannable student UPI QR + 12-char UTR verification queue.
- **Reports, Tally export, certificate gates, unit economics & owner digest (`AdminFees.tsx`, `AdminCertificates.tsx`, `AdminNodes.tsx`):** 12-month collections trend, 30/60/90-day instalment forecast, overdue ageing, node infra ₹/lab-hour & per-course net margin, UTF-8 BOM CSV & Tally Prime XML downloads, certificate eligibility checks + audited Owner override, and the 9 PM IST daily Owner WhatsApp digest (with live preview).

Next from [IMPROVEMENT-PLAN.md](IMPROVEMENT-PLAN.md): **Phase 5 (Growth & scale)** — student/alumni referral programme, automated Google review requests after certification/pass, segmented WhatsApp campaigns, Hindi/Marathi i18n, installable PWA + offline notes, and server-side cluster polling cache / SSE.

### 5.15 Improvement plan, Phase 5: growth, referrals, campaigns, corporate B2B quotes, mock interviews, Hindi/Marathi i18n, offline PWA, DPDP & scale hardening (built 2026-12-26)

All phases (Phase 0 through Phase 5 + Quick Wins 1–8) of [IMPROVEMENT-PLAN.md](IMPROVEMENT-PLAN.md) are now built and tested:

- **Migration `007_growth_scale_pwa.sql`:** `people.(referral_code, leaderboard_opt_in)`, `referrals`, extended `corporate_clients` contract/PO/GSTIN/billing columns, `corporate_proposals` (`SKY-Q-YYYY-NNN`), `interview_slots` & `interview_bookings`, and `desk_quota_usage`.
- **Growth, B2B, Career & DPDP (`services/growth.ts`, `AdminGrowth.tsx`, `AdminCorporate.tsx`, `AdminPlacements.tsx`, `MyCourse.tsx`):** `SKY-...` referral codes auto-linked on enquiry & admission + scholarship/cash reward payouts, automated Google review invites on certificate/Red Hat pass, 5-segment WhatsApp campaigns, A4 printable B2B proposals & contract tracking, 1:1 mock interview booking + Linux/Ansible/OpenShift/DevOps interview Q&A bank, objective badges & opt-in batch leaderboard, and DPDP JSON data export + audited anonymisation.
- **Multilingual (`EN | हिंदी | मराठी`) & Offline PWA (`lib/i18n.ts`, `lib/offline-notes.ts`, `public/manifest.webmanifest`, `public/sw.js`):** full English/Hindi/Marathi public switcher, installable standalone PWA, and ~2 MB LRU offline Course Notes sync & network-fallback reader.
- **AI Desk Safety & Scale Hardening (`services/desk.ts`, `services/nodeCache.ts`, `services/leader.ts`, `routes/health.ts`, `AdminDesk.tsx`):** `autoSendSafetyProblem` blocking unverified promises & destructive study-mode shell commands, persistent `desk_quota_usage`, AI-sent weekly review modal, 5s coalesced `cluster/resources` polling cache, Postgres advisory leader locks, and loop heartbeats on `/health/detailed`.

Ready for live deployment (`./backup.sh` then `./deploy.sh`) on `sknt.tech247.in` (`192.168.1.239`).

---

## 6. Not in this plan (don't start without the user)

Server-side exam sessions with power lock, console extras, cohort-scoped instructor permissions, LDAP sync. See README "Roadmap" and ADMIN-PLAN section 9 "Later".

## 7. Handoff checklist when you stop

1. Both typechecks and the backend tests pass.
2. The "As built" note is updated in `ADMIN-PLAN.md` for whatever you finished, including what was and wasn't verified live.
3. Anything you created on the Proxmox host is deleted (or listed for the user).
4. Work committed with a clear message, not pushed.
5. Tick off or update the items in section 5 of this file so the next agent knows where you stopped.
