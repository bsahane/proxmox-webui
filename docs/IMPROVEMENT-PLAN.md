# Skynet Training Institute: Improvement Plan

Written 2026-12-26 from a read of the whole codebase (about 56k lines, 40 tables, 35 pages) and four separate audits: prospect, enrolled student, owner/staff, and technical. The file:line references point at what exists today.

---

## 1. The big picture

The app started as **Exam Lab**, a thin front end over Proxmox for RHCSA practice. In nine phases it grew into the **operating system of the whole institute**: labs, graded exams, classes, attendance, fees, enquiries, a WhatsApp AI desk, placements, the Red Hat exam centre and corporate reports. Feature coverage is impressive. The weak spots are in **how the pieces join up** and in **who can use them**:

| # | Problem | Who it hurts |
|---|---|---|
| 1 | **The front door is a login page.** `/` is "Sign in to your lab" with the brand "Exam Lab" ([App.tsx](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/App.tsx), [Login.tsx](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/pages/Login.tsx)). Fees are hidden by default, there are no batch dates and no SEO, and nobody hears about a new enquiry. | Prospects, Owner (lost revenue) |
| 2 | **Every person is a Proxmox user.** Students, staff and owners all sign in to Proxmox. A counsellor has to be a full cluster admin to answer enquiries, a walk-in can't pay a deposit before an account exists, and an expired student loses their certificates and placements. | Owner, staff, alumni |
| 3 | **The student lifecycle is broken into islands.** Desk lead ≠ Enquiry ≠ Student ≠ Enrolment ≠ Alumni. "Joined" only shows a toast telling you to retype the person elsewhere ([AdminEnquiries.tsx:167](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/pages/AdminEnquiries.tsx#L167)). | Owner (no funnel numbers), counsellors |
| 4 | **Students have no "what next".** The lab page says nothing about today's class, homework or weak areas. There's no password self-service and no readiness score. | Students (pass rate is the institute's main marketing asset) |
| 5 | **Exam grading has real bugs.** A student can lose marks because of a shutdown during grading, clock skew, or a silent offline start. | Students, and the institute's reputation |
| 6 | **The engineering base hasn't caught up with the scope.** A large amount of work is uncommitted and the branch has never been merged to `main`. There is no CI, no versioned migrations, the session ticket is readable by JavaScript, the only WhatsApp gateway is unofficial, and the institute has no DPDP compliance. | Everyone, eventually |

> [!IMPORTANT]
> **Core recommendation:** turn the app from "a Proxmox front end with institute features bolted on" into **"the Skynet platform, which also runs labs on Proxmox."** In practice:
> 1. Give the app its own **People + Roles** layer. Proxmox accounts become lab access only.
> 2. Build **one lifecycle**: Visitor → Lead → Demo → Admitted → Student → Graduate → Alumni.
> 3. Build **one Notification hub**: in-app, WhatsApp, email and web push.
>
> Nearly every persona-level improvement below depends on these three.

---

## 2. North star and how we measure it

```mermaid
flowchart LR
  V["Visitor"] --> L["Lead"]
  L --> D["Demo attended"]
  D --> A["Admitted (deposit paid)"]
  A --> S["Student (active batch)"]
  S --> G["Graduate (certificate)"]
  G --> R["Red Hat certified"]
  G --> P["Placed"]
  G --> AL["Alumni / Referrer"]
  AL -.referral.-> L
```

| Persona | North-star metric | Supporting metrics |
|---|---|---|
| **Prospect** | Enquiry → Admission conversion % | Time to first response (target < 15 min working hours), demo show-up %, % of leads with a known source |
| **Student** | First-attempt Red Hat pass rate | Weekly lab hours, mock exams before the real one, doubt response time, attendance %, readiness score at booking |
| **Owner** | Monthly collections and collection efficiency (collected ÷ due) | Seat fill rate per batch, overdue %, revenue per course, infra cost per student, Google rating, referral share of admissions |
| **Corporate** | Repeat or expanded contracts | Report views, attendance and completion %, certification % |

None of these can be measured today. Phase 0 and Phase 1 have to add the data first: lead source, enrolment linked to lead, payment dates, Red Hat results tied to the student.

---

## 3. Persona: new student / customer (prospect)

### 3.1 Today
- `/` is the student login. A visitor sees "Exam Lab… RHCSA and RHCE practice environment on Proxmox VE". On an unconfigured server they see a *"Connect your Proxmox server"* admin form.
- `/courses` shows course cards (name, duration, mode, summary, syllabus). **The fee is hidden for all 7 seeded courses** (`show_fee=FALSE`). The enquiry form only shows an on-page thank-you: **no WhatsApp acknowledgement and no staff alert**.
- `index.html` has no OG, canonical, JSON-LD, sitemap or robots. It's a client-only SPA, so Google sees an empty `#root`.
- There are no upcoming batches, demo booking, trainer profiles, results, testimonials, FAQ, footer, privacy notice or consent.
- WhatsApp Desk leads are stored in `desk_chats.lead` and **never reach Enquiries**. They are erased after 90 days.

### 3.2 What the prospect wants, in their own words
1. "Is this institute real and good?" → trust signals
2. "What exactly will I learn, from whom, and when does the next batch start?" → batches, trainers, syllabus
3. "How much does it cost, and can I pay in parts?" → transparent fees, EMI, UPI
4. "Can I try first?" → free demo, sample lab
5. "Will it get me a job or a certificate?" → pass rates, placements, exam centre
6. "Answer me on WhatsApp, now, in my language."

### 3.3 Target experience
**A public website on its own hostname** (for example `skynetlinux.in` or `www.`), separate from `lab.` where the Proxmox proxy lives. The public site then never exposes `/api2` or `/novnc`.

| Page | Content | Built from (existing data) |
|---|---|---|
| **Home** | Value proposition, *Authorised Red Hat Exam Centre* badge, live stats ("142 verified certificates · 87% RHCSA pass rate · 63 placed"), next batches, testimonials, WhatsApp + Call sticky buttons | `certificates`, `exam_bookings.result`, `placement_applications`, `class_sessions` |
| **/courses/:slug** | One shareable, indexable page per course: syllabus, duration, fee or "from ₹X / EMI", upcoming batches, trainer, FAQ, "Book a free demo" | `courses` (+ slug, faq, trainer) |
| **Upcoming batches** | Start date, timing (weekday/weekend, morning/evening), mode, **seats left**, "Reserve a seat" | cohorts + new `batches` fields (capacity, starts_on, timing) |
| **Book a demo** | Pick a demo slot → WhatsApp confirmation and reminder | new `demo_slots` (reuse the `exam_slots` seat-locking pattern) |
| **Results** | Anonymised pass list (opt-in), placement wall, Google reviews | `exam_bookings`, `placement_applications`, consent flag |
| **Trainers** | Photo, certifications (RHCA etc.), years, courses taught | new `staff` profile |
| **Verify a certificate** | Shown prominently. QR code on every printed certificate | `certificates` + QR |
| **Corporate training** | Offerings, client logos, *"Request a proposal"* form (company, headcount, tech, onsite/online, dates) | new `lead.type = corporate` |
| **Privacy and terms** | DPDP-compliant notice, retention, contact for erasure | static |

**Technical approach:** prerender the public pages at build time (or render them on the backend for the course and batch pages) so they carry real HTML, meta tags, OG images, `Course` and `LocalBusiness` JSON-LD, plus `sitemap.xml` and `robots.txt`. Keep it in the same repo so the data stays live.

### 3.4 The enquiry → admission machine
1. **One `leads` table.** Merge `enquiries` with `desk_chats.lead`, and add a corporate type. Fields: `source` (web, whatsapp, walk-in, phone, referral, google, instagram, corporate), `utm_*`, `referrer_code`, `assigned_to` (counsellor), `lost_reason`, `converted_person_id`, `next_follow_up`, and an activity timeline (calls, messages, demo, notes).
2. **Instant response:**
   - The visitor gets a WhatsApp acknowledgement with the course brochure and a demo-booking link within a minute.
   - The assigned counsellor gets an alert (in-app, WhatsApp, or both).
   - If nobody responds in 15 minutes, the lead escalates to the owner.
3. **Desk → Lead:** every new WhatsApp enquiry chat creates or updates a lead automatically. The AI-extracted `{name, course, note}` fills it in. Desk becomes the **conversation view** of a lead, no longer a separate silo.
4. **Convert in one click:** "Admit" on a lead creates the Person, the Enrolment, the first instalment and a payment link. A **Proxmox account is created later, only when a lab is assigned**.
5. **Follow-up discipline:** "Follow-ups due today" on the counsellor's home page. A lead with no activity for N days goes to a "going cold" list. Lost reasons are required, which gives the owner real reasons ("fee too high", "joined competitor", "timing").
6. **Abuse hardening:** rate limit by IP + phone (not IP alone, because Jio and Airtel CGNAT puts many users behind one IP), optional WhatsApp OTP, a 10 KB body limit on public routes, and no blind overwrite of an earlier enquiry from the same number ([academy.ts:77-91](file:///Users/bsahane/Developer/proxmox-webui/backend/src/services/academy.ts#L77-L91)).
7. **Consent:** a checkbox that records consent text, version and timestamp, and a notice that WhatsApp chats may be processed by an AI provider.

### 3.5 Language
- Course pages and the enquiry form in **English, Hindi and Marathi** (a lightweight i18n dictionary, with Markdown syllabus per locale where the owner provides it).
- The Desk already replies in the sender's language.

---

## 4. Persona: enrolled student

### 4.1 Today (what works)
Labs with launch, power and rebuild; exam mode with **auto-grading** (300 points, 210 to pass) and a check-by-check debrief; notes beside the console; doubts; placements; exam-centre booking; updates with a bell; attendance and fees on `/course`.

### 4.2 Critical bugs: fix before anything new

> [!CAUTION]
> These can make a student fail a practice exam they actually passed, which undermines trust in the whole platform.

| # | Bug | Fix |
|---|---|---|
| S1 | **Shutting down during grading scores 0.** The debrief offers "Shut down N machines" while grading is queued, and the grader then blames `/etc/fstab` ([exam-debrief.tsx:163-200](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/components/exam-debrief.tsx#L163-L200), [grading.ts:403-408](file:///Users/bsahane/Developer/proxmox-webui/backend/src/services/grading.ts#L403-L408)) | Server-side **grading lock**: refuse power actions, auto-stop and points shutdown on the attempt's VMs while `grade_state ∈ {queued, running}`. Hide the button in the UI. |
| S2 | **Client clock vs server deadline.** The UI timer starts after up to 12 s of preparation, on the device clock. The grader reboots at the server deadline ([Exam.tsx:217](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/pages/Exam.tsx#L217), [exams.ts:54](file:///Users/bsahane/Developer/proxmox-webui/backend/src/services/exams.ts#L54)) | The server returns `ends_at` and `server_now`. The UI counts down from those. Fix the "machines keep running" toast for graded papers. |
| S3 | **An exam started offline is silently never graded** ([Exam.tsx:195-200](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/pages/Exam.tsx#L195-L200)) | A visible banner saying "This attempt isn't recorded and won't be graded", with Retry. Graded papers refuse to start unrecorded. |
| S4 | **The `rebuilt` flag is set before the rollback** and rollback failures are ignored ([Exam.tsx:193-205](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/pages/Exam.tsx#L193-L205)) | Move exam start to the server: rollback → start → verify agent → *then* start the clock. This is the start of "server-side exam sessions" (README roadmap 5). |
| S5 | **The check breakdown is lost on refresh.** It is kept in memory only | Persist the per-check results on `exam_attempts.grade` (already a column) and show them in Past exams. |
| S6 | **Mid-exam logout after sleep or a network drop.** Renewal runs on a timer only ([App.tsx](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/App.tsx)) | Renew on `visibilitychange`/`online`. On a 401, try one renew before logging out. Disappears entirely with app-owned sessions. |
| S7 | Task marks live in `localStorage` only | Save them on the attempt row. |

### 4.3 Target experience: "My day at Skynet"
A **Today** home (replacing the lab-first dashboard as the landing page; the lab stays one tap away):

```
┌ Good evening, Rahul ─────────────────────────── RHCSA · Batch Jan-Eve ┐
│ ▶ Next class: LVM & Stratis · Today 7:00 PM · Online [Join]           │
│ 📌 Homework: Lab 3.2 Extend a logical volume · due tomorrow  [Start lab]│
│ 🎯 Readiness for EX200: 68%  ▲ +9 this week   Weak: SELinux, autofs     │
│ ⏱ Lab time: 41 h left of 300 h  ·  Course access until 30 Apr          │
│ 💬 Your doubt "firewalld zones" was answered · 2 h ago                  │
│ 💳 Instalment 2 of ₹7,500 due 5 Jan  [Pay with UPI]                     │
└────────────────────────────────────────────────────────────────────────┘
```

### 4.4 Feature plan for students

**A. Learning path (the biggest learning win)**
- The course syllabus becomes **Modules → Lessons**. Each lesson can link a **note**, a **lab blueprint/task**, a **practice check**, a **class recording**, and **homework** with a due date.
- **Per-student progress**, not only "topics covered in the batch". A lesson is done when its auto-check passes or the trainer ticks it.
- Recordings: a `recording_url` on `class_sessions` (YouTube unlisted, Drive, or self-hosted), shown in past classes.

**B. Exam readiness engine**
- Tag every grading check with an **exam objective** (EX200 objectives are public). This only needs an extra field in the `.checks` format.
- **Per-objective mastery** = rolling pass rate across attempts → a **readiness score** per exam, with trend and weakest areas. Each failed check links to the matching note or solution.
- **Question bank with variants**: parameterised tasks (random user names, sizes, VG names) so retakes test skill, not memory. Paper 1 currently misses root password recovery, autofs/NFS and broken services ([GRADING-PLAN.md §6](file:///Users/bsahane/Developer/proxmox-webui/docs/GRADING-PLAN.md)).
- **Mini-drills**: 10-minute single-objective graded labs ("SELinux drill") for daily practice.
- Exam-centre booking shows the readiness score, and suggests waiting below a threshold that the owner sets.

**C. Self-service and notifications**
- **Change password** (Proxmox lets users change their own password with their ticket) and **Forgot password** via WhatsApp OTP to the registered number.
- **Warnings** at 7 days and 1 day before access ends, and at 25% and 10% lab time left (today the warning appears at ≤ 1 VM-hour, roughly 20 minutes with 3 VMs), in-app and on WhatsApp.
- **Doubt replies notify** the student. Add screenshot attachments to doubts. On mobile, opening a doubt scrolls to its thread.
- Points ledger shows **usage per lab per day**.

**D. Mobile and offline**
- **PWA**: installable, web push for class reminders and doubt replies, offline cache of notes and question papers.
- Console on phones: the notes toggle stays available while machines run ([Console.tsx:120](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/pages/Console.tsx#L120)), plus a key row (Ctrl, Alt, Tab, Esc, arrows, Ctrl+C, Ctrl+Alt+Del) and a "type this text" paste helper.
- Disabled-button reasons shown inline, not in `title` tooltips that touch screens never show.
- Plain-language provisioning copy ("Preparing your 3 machines… about 1 minute"), with no "SDN VNet" or VMIDs.

**E. Career and alumni**
- **Alumni tier**: when a course ends, the student keeps sign-in for certificates, placements, updates and notes, but no lab. This needs app-owned identity (§6.1).
- Resume **upload** (PDF) plus a simple resume builder generated from profile, certificates and lab hours. Placement **stage changes notify** the student.
- Interview prep: a Markdown question bank per role (Linux admin, DevOps), and mock-interview slots booked like exam slots.
- Red Hat ID remembered from the last booking. Voucher price and instructions shown.

**F. Motivation (light, not gimmicky)**
- Practice streaks (days with lab or drill activity), objective badges, and an opt-in batch leaderboard on practice scores.
- The feedback survey **must not preselect 5★** ([MyCourse.tsx:127](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/pages/MyCourse.tsx#L127)). It skews the owner's data.

---

## 5. Persona: owner and staff

### 5.1 Today
- Strong: fee book with instalments, discounts kept visible, voids with a reason, overdue WhatsApp reminders (approved by hand), At-a-glance, enquiry pipeline, classes and attendance, certificates, exam centre, corporate links, nightly test-restored backups, audit log.
- Missing for running a business:
  - No revenue trends or reports.
  - No lead source or conversion numbers, no GST invoices, no online payment, no refunds or write-off trail.
  - No staff roles.
  - No trainer on classes, no batch capacity, no infra cost view.
  - No daily digest.
  - **23 admin pages in one sidebar** that mixes Proxmox plumbing with business.

### 5.2 Bugs and risks to fix now

| # | Issue | Fix |
|---|---|---|
| O1 | Receipt and reminder branding is hard-coded to `'SkyNet Classes'` ([lib/fees.ts:4](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/lib/fees.ts#L4)) | Use Settings → Institute name |
| O2 | An old receipt prints **today's** balance ([lib/fees.ts:42-45](file:///Users/bsahane/Developer/proxmox-webui/frontend/src/lib/fees.ts#L42-L45)) | Print the balance as of that payment |
| O3 | Marking a student `left` silently writes the balance down to 0, unaudited ([fees.ts:104](file:///Users/bsahane/Developer/proxmox-webui/backend/src/services/fees.ts#L104)) | Explicit **write-off** record with a reason and an audit row; report it separately |
| O4 | Enquiries can be hard-deleted, which destroys funnel history | Archive instead of delete |
| O5 | "Needs attention" leaves out due follow-ups, overdue fees and missed backups | Add them |
| O6 | **Corporate report inflates numbers**: lab hours and exam scores aren't scoped to the cohort's dates. It also **publicly shows lab usernames** ([institute.ts:1041-1087](file:///Users/bsahane/Developer/proxmox-webui/backend/src/services/institute.ts#L1041-L1087)) | Scope to the cohort's date range, drop usernames, give links an expiry, add `noindex` |
| O7 | Owner claim: any Proxmox admin can claim first; recovery is a DB edit | Set the owner during first-run setup, or by an env/CLI command |
| O8 | Payments only by manual entry, receipt numbers have gaps, no FY series | §5.4 |

### 5.3 Target: role-based workspaces
Regroup the 23 pages by **job**, not by table. Each role sees only its workspaces.

| Workspace | Pages (existing → regrouped) | Roles |
|---|---|---|
| **Today** | New owner/staff home: KPIs, due follow-ups, classes today, absentees, overdue, infra health | All, personalised |
| **Admissions** | Leads (Enquiries + Desk merged into one inbox), Demo slots, Public site content (courses, batches, FAQ, testimonials) | Owner, Counsellor |
| **Students** | People, Batches (cohorts + capacity + trainer), Enrolments | Owner, Counsellor, Trainer (read) |
| **Teaching** | Classes & attendance, Learning path / syllabus, Notes & papers, Exams & grading, Doubts, Updates | Trainer, Owner |
| **Careers** | Placements, Certificates, Red Hat exam centre | Owner, Placement officer, Trainer |
| **Money** | Fees & payments, Invoices, Refunds/write-offs, Reports, Corporate contracts | Owner, Accountant |
| **Lab infrastructure** | Labs, Blueprints, Templates, Nodes, Jobs | Lab admin (Proxmox admin) |
| **System** | Settings, WhatsApp numbers, AI, Audit, Backups | Owner, Lab admin |

### 5.4 Business capabilities to add

**Money**
- **Online collection**: a Razorpay (or Cashfree/PhonePe PG) payment link or UPI QR per instalment. A webhook records the payment automatically and sends the receipt on WhatsApp. EMI options come through the gateway.
- **Proper invoices and receipts**: PDF with institute GSTIN (if registered), SAC code, tax split, and a **financial-year series** (`SKY/26-27/0001`) separate from DB ids. Credit notes for refunds. *Confirm the GST rate and registration with your CA.*
- **Refunds, write-offs, scholarships and coupons** as first-class records with reason codes and owner approval.
- **Reports**: collections by month, course, batch and method; forecast of instalments due in the next 30/60/90 days; ageing of overdue (0-30/31-60/60+). Date-range filters. **CSV/Excel and Tally export**.
- **Exam voucher sales** tracked as revenue lines.

**Admissions and growth**
- Funnel dashboard: leads by source → demo → admitted, conversion %, time to convert, **per counsellor**, lost reasons.
- **Referral programme**: each student or alumnus gets a code or link. A referred admission credits a reward (fee discount or cash), tracked in the ledger.
- **Google review request** sent on WhatsApp after a certificate is issued or a Red Hat pass is recorded.
- Segmented WhatsApp campaigns (for example "RHCSA graduates who haven't taken RHCE" → RHCE batch launch). Opt-out always respected.

**Operations**
- **Batches**: capacity, room, timing, trainer, start/end; seats-left feeds the public site; waitlist.
- **Trainer** on each class session: workload, hours taught per month (payroll input), feedback score per trainer.
- **Certificate rules**: optional gates (fees cleared, attendance ≥ X%, final exam passed) with an owner override.
- **Infra cost per student**: enter node cost (₹/month, or watts × tariff) → cost per lab-hour → margin per course.
- **Daily digest at 9 PM on WhatsApp to the owner**: collections today, new leads and unattended ones, demos tomorrow, absentees, overdue count, backup status, nodes down.

**Corporate (B2B-lite)**
- Corporate lead → proposal (PDF quote from a template) → contract (value, PO number, headcount, dates) → invoices → the existing HR report link.
- Report link expiry and view tracking.

---

## 6. Cross-cutting foundations (these unlock the persona work)

### 6.1 People and roles: decouple identity from Proxmox

> [!WARNING]
> This changes **Product Principle 4** ("Proxmox is the source of truth; the app adds no permission model of its own"). That principle fit a lab tool. It doesn't fit a business system where most users (counsellors, accountants, prospects, alumni) never need Proxmox. **It needs your decision** (§10).

Proposed design:
- `people` table: one row per human (lead, student, alumnus, staff), with phone as the natural key and email optional. **Proxmox userid becomes an optional link** (`people.proxmox_userid`) for lab access only.
- `staff_roles`: owner, counsellor, trainer, accountant, placement, lab_admin. Lab infrastructure pages still require Proxmox `Sys.Modify` on top of `lab_admin`, so Proxmox stays the authority **over Proxmox**.
- **App-owned sessions**: the backend issues an HttpOnly, SameSite=Strict session cookie with a CSRF token. Students can still sign in with their Proxmox password (the backend checks it against `/access/ticket` and keeps the ticket server-side). Staff and alumni can sign in with **phone + OTP** or a password. This also closes README roadmap #8 (HttpOnly) and enables "one active session per account" and "last seen".
- Migration path: a background backfill links every existing Proxmox student to a `people` row, enrolments move from `userid` to `person_id` (keeping `userid` for history), and the owner list moves into `staff_roles`.

### 6.2 Notification hub
- One `notifications` table plus delivery attempts per channel (in-app, WhatsApp, email, web push) and per-person preferences and quiet hours.
- Every event goes through it: enquiry acknowledgement, staff alert, class reminder, absence check-in, doubt reply, placement stage, fee due, payment receipt, low points, access expiry, daily digest.
- **WhatsApp driver abstraction**: keep OpenWA for the two-way Desk if you like. Add the **official WhatsApp Business Cloud API** (directly or through a BSP) for business-initiated template messages: reminders, receipts, alerts. This removes the ban risk from fee and class messages. Fall back to SMS or email if a WhatsApp send fails.

### 6.3 Data protection (India DPDP Act 2023)
- Consent records (purpose, text version, time, channel) for enquiries and WhatsApp.
- Privacy notice page, and AI-processing disclosure on the Desk.
- Retention policy per table (for example, unconverted leads 12 months, desk chats 90 days as today, financial records 8 years for tax).
- Data export and erasure on request (financial records anonymised, not deleted).
- **Encrypted, off-site backups** (age/GPG + rclone to cloud storage or a NAS), plus a quarterly restore drill.

### 6.4 AI safety on the WhatsApp Desk
- Today the model itself decides whether its own reply is safe, and a reply with no numbers or links ("placement guaranteed") passes the deterministic check.
- Add: a deny-list and second-pass classifier for promises, guarantees, refunds, discounts and abuse; persistent daily quotas (today they're in memory); study-mode auto-send off by default with destructive shell commands blocked; and a weekly sample review screen for the owner.

---

## 7. Technical foundation

| Priority | Item | Why |
|---|---|---|
| **P0** | Commit the ~35 untracked files and 39 modified ones in logical commits, then merge `feat/course-notes` → `main` | A disk failure today loses phases 8–9 |
| **P0** | **CI** (GitHub Actions): both typechecks, lint (add the missing backend ESLint config), backend tests with a Postgres service, frontend build | No CI exists |
| **P0** | **Versioned migrations** (numbered SQL files + `schema_migrations` + advisory lock; baseline the current schema as `001`). Fix the leaked `client.release()` ([database/index.ts:577](file:///Users/bsahane/Developer/proxmox-webui/backend/src/database/index.ts#L577)); remove the dead `migrate` script | 560 lines of DDL run on every boot, with no ordering or rollback |
| P1 | HttpOnly sessions + strict **CSP** + CSRF token on DB writes | An XSS today leaks a cluster-admin ticket |
| P1 | Route-level tests for `requireAdmin`/roles, public routes and fees; one Playwright smoke test (sign-in → lab → exam) with mocked Proxmox | Authorisation is untested |
| P1 | Leader lock (pg advisory) for the six background loops, or a separate worker container | Two backend replicas would double-send WhatsApp and double-grade |
| P1 | Health that covers Proxmox reachability, loop heartbeats, outbox backlog and grader queue; Docker log rotation; error tracking (Sentry or GlitchTip self-hosted); uptime alerts to the owner's WhatsApp | Silent failures today |
| P2 | Split oversized files by domain: `routes/admin.ts` (1355 lines), `services/labs.ts`, `types/proxmox.ts` (mixes Proxmox and business types), `proxmox-api.ts` → `api/{lab,academy,fees}.ts`, and the 1000+ line pages into feature folders | Every change gets riskier |
| P2 | Cut polling: a short-TTL server cache of `cluster/resources` per node, SSE push for lab state and Desk, and pause on hidden tabs | 50 students ≈ 5–8 Proxmox requests per second around the clock |
| P2 | Update stale docs (README security notes and NEXT-PLAN say grading isn't built) | Onboarding new contributors or agents |

---

## 8. Roadmap

Each phase is shippable on its own and delivers visible value. Durations assume one developer working with AI agents. The phases with no dependency between them (2, 3 and 4) can overlap.

```mermaid
flowchart TD
  P0["Phase 0: Stabilise (1–2 wks)"] --> P1["Phase 1: Foundations: people, roles, sessions, notifications (3–4 wks)"]
  P0 --> QW["Quick wins (parallel, days)"]
  P1 --> P2["Phase 2: Front door: public site, leads, demos (3–4 wks)"]
  P1 --> P3["Phase 3: Student success: Today, path, readiness (4–6 wks)"]
  P1 --> P4["Phase 4: Money: payments, invoices, reports (3–4 wks)"]
  P2 --> P5["Phase 5: Growth & scale: referrals, campaigns, corporate, i18n, PWA (ongoing)"]
  P3 --> P5
  P4 --> P5
```

### Quick wins (days each, no foundations needed)
1. WhatsApp/in-app **alert to staff on every new enquiry**, and an automatic WhatsApp acknowledgement to the visitor.
2. Institute branding everywhere: login page, `index.html` title and meta, receipts (O1), the Verify header.
3. Put the course page (or a simple landing page) at `/` for visitors. Sign-in moves to `/login`.
4. Sticky WhatsApp and Call buttons on `/courses`; footer with address, map, hours and email.
5. `source` + UTM capture on enquiries; consent checkbox; privacy page.
6. Fix O2–O6 (receipts, write-off audit, archive instead of delete, Needs-attention items, corporate report scope and usernames).
7. Unbiased feedback survey; inline disabled-button reasons; plain-language provisioning copy.
8. Change-password screen for students (Proxmox supports it with their own ticket).

### Phase 0: Stabilise (1–2 weeks)
- Commit and merge to `main`; CI; versioned migrations; fix the release leak.
- **Exam bugs S1–S7** (grading lock, server deadline, offline warning, persisted breakdown, renew on wake).
- Encrypted off-site backups; log rotation; basic uptime alerting.
- Run the live checks still owed in [NEXT-PLAN.md §5](file:///Users/bsahane/Developer/proxmox-webui/docs/NEXT-PLAN.md) (real token, real student sign-in, isolation, real WhatsApp number, real exam).
- **Done when:** CI is green on `main`; a student can't lose grading marks through a power action; a backup is restored on a fresh VM.

### Phase 1: Foundations (3–4 weeks)
- `people` + `staff_roles` + app-owned HttpOnly sessions + CSRF + CSP (§6.1).
- Notification hub + WhatsApp driver interface (OpenWA today, Cloud API pluggable) (§6.2).
- Role-based admin workspaces and the new navigation (§5.3); **Today** home for staff.
- **Done when:** a counsellor without Proxmox rights can work leads but can't see labs or fees; every existing notification goes through the hub.

### Phase 2: Front door (3–4 weeks)
- Public site: home, `/courses/:slug`, upcoming batches with seats, trainers, results, FAQ, corporate page; SEO, prerendering, JSON-LD, sitemap.
- Unified `leads` (Enquiries + Desk + corporate), assignment, timeline, lost reasons, follow-up discipline, escalation.
- Demo slot booking with reminders; one-click **Admit** (person → enrolment → payment link → lab later).
- Batch capacity, timing and trainer; certificate QR code; public live stats (opt-in).
- **Done when:** a visitor from Google can book a demo and get a WhatsApp confirmation; the owner sees conversion by source.

### Phase 3: Student success (4–6 weeks)
- Student **Today** home; learning path (modules → lessons with note, lab, check, recording, homework).
- Objective-tagged checks, readiness score, weak areas, mini-drills, parameterised question variants, more papers (RHCE EX294 and OpenShift EX280 next).
- Server-side exam sessions (start on the server, clock on the server, power lock at time-up).
- Forgot-password via OTP; expiry and points warnings; doubt notifications and attachments; per-lab usage ledger.
- Mobile console key row and notes beside the console; alumni tier.
- **Done when:** every student sees their next class, homework and readiness score at sign-in, and the owner can compare readiness with real Red Hat results.

### Phase 4: Money (3–4 weeks)
- Payment gateway links and webhook auto-receipts; PDF invoices with an FY series and GST fields; credit notes.
- Refunds, write-offs, scholarships and coupons with approval; certificate gates.
- Reports (collections trend, forecast, ageing, per course and batch); CSV/Tally export; daily owner digest.
- Infra cost per student and margin per course.
- **Done when:** 80%+ of instalments are paid online without staff keying them in, and month-end needs one export.

### Phase 5: Growth and scale (ongoing)
- Referral programme; Google review requests; segmented campaigns; corporate proposals, contracts and invoices.
- Hindi/Marathi; PWA with web push and offline notes; resume builder; mock-interview slots; streaks and badges.
- Multi-branch (branch dimension + per-branch timezone) if Skynet opens a second centre.
- Performance: server cache and SSE; worker split; split the large files.

---

## 9. What to simplify or deliberately not build

- **Don't build a full LMS video host.** Link recordings (YouTube unlisted or Drive) instead.
- **Don't build accounting.** Export to Tally or your CA's tool.
- **Merge, don't add:** Desk becomes the conversation view of a Lead; Doubts stays the *only* place for course help (Desk study mode then points students to Doubts, or files one for them); Notes = course content, Updates = announcements (keep both, but surface both on the student Today page).
- **Keep human approval** wherever money, promises or grades are involved. Today's careful AI defaults are right; harden them rather than loosen them.

---

## 10. Decisions I need from you (the owner)

| # | Question | My recommendation |
|---|---|---|
| D1 | Decouple identity from Proxmox (app-owned people, roles, sessions)? This changes Product Principle 4. | **Yes.** Without it there are no counsellor/accountant roles, no alumni, and no admission before a lab exists. |
| D2 | Public website on a separate hostname from the lab app? | **Yes** (`www.` vs `lab.`), for security and SEO. |
| D3 | Show fees publicly? | Show "from ₹X, EMI available" on every course; seed data currently hides all fees. |
| D4 | Payment gateway? | Razorpay (UPI, cards, EMI, payment links, good webhook support). Cashfree as an alternative. |
| D5 | Official WhatsApp Cloud API (per-conversation cost, template approval) for reminders and receipts? | **Yes** for business-initiated messages; OpenWA optionally stays for the Desk. |
| D6 | GST registered? Invoice requirements? | Confirm with your CA before Phase 4. |
| D7 | Staff list and roles (how many counsellors, trainers, accountant?) | Needed to design the roles in Phase 1. |
| D8 | Can we publish pass rates, placements and testimonials (with student consent)? | Yes, opt-in. It's the strongest trust signal. |
| D9 | Should unused lab points carry over on renewal, and should low-points/expiry messages go on WhatsApp automatically? | Carry over: owner's choice. Automatic warnings: yes. |
| D10 | Order of phases 2–4 | **Phase 2 (front door) first.** It brings revenue; Phases 3 and 4 follow, in either order. |

---

## 11. Suggested immediate next step
Start **Phase 0 + Quick wins 1–3** in one sprint: commit/merge/CI, the exam grading bugs, enquiry alerts and acknowledgement, and the branded landing page. That makes the base safe and gives you visible wins (faster lead response, no wrongly failed mock exams) within about two weeks, while you decide D1–D10.
