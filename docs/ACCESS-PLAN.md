# Access and communication plan

Written 2026-12-23. How Red Hat Learning Subscription (RHLS) handles student access, what Exam Lab already matches, what is missing, and in which order to close the gaps. Part A (Updates and WhatsApp) is built; Part B is the access roadmap and is **not** built.

## 1. How Red Hat does it

| Topic | What RHLS does | Source |
|---|---|---|
| Identity | One subscription belongs to one Red Hat account; only its owner may use it. No sharing. | [FAQ] |
| Term | 1 year. The buyer may pick a start date up to 90 days ahead. | [FAQ] |
| Lab hours | 400 h in total on Standard and Premium, 100 h per course on Course. Time counts while one or more machines of an environment run, rounded up to a whole hour. Live-class labs don't count. | [FAQ] |
| Renewal | Limits reset; unused hours don't carry over. Progress stays with the account. | [FAQ] |
| Lab clean-up | Learners report an auto-destroy timer they can extend. Default lengths are not stated in the sources read. | [Forum] |
| Roles | Enterprise administrators see the whole organisation. Managers see **only the learners assigned to them**; a learner has at most one manager. | [Reporting] |
| Reports | Course progress, lab hours used, exam status, time on the platform, last login, active and inactive learners. Can be scheduled. | [Reporting], [FAQ] |
| Skills paths | A set of courses with a title and **due date**, assigned to learners. | [Reporting] |
| Telling learners | An assigned learner is notified at next login and sees it on their home page. | [Reporting] |

Not confirmed: the getting-started PDF on docs.redhat.com refused automated access, so exact auto-stop and auto-destroy defaults are left out rather than guessed.

[FAQ]: https://www.redhat.com/en/resources/learning-subscription-options-faq
[Reporting]: https://www.redhat.com/en/resources/rhls-management-reporting-getting-started-detail
[Forum]: https://learn.redhat.com/t5/General/Red-Hat-Online-Learning-ROLE-classroom-subscription-time/td-p/42407

## 2. Where Exam Lab stands

| Topic | Today | Gap |
|---|---|---|
| Identity | One Proxmox account per student, in a cohort | Nothing notices one account used in two places |
| Term | Account expiry date | No start date; no warning before expiry |
| Lab hours | Points per student, plus a quota per lab; metered per running VM (stricter than RHLS) | Students get no warning except the balance itself |
| Lab clean-up | Auto-stop, end dates, delete after a grace period, idle reclaim | Matches |
| Roles | Admin or student | No instructor limited to their own cohorts |
| Reports | Points used, idle labs, audit of admin actions | No last sign-in, no per-student activity view |
| Skills paths | Labs assigned one by one | No order, no due date the student can see |
| Telling learners | Notes tied to one course | **Closed by Part A** |

## 3. Part A: Updates and WhatsApp (built)

**Updates** are Markdown posts, either an *announcement* or an *article*, saved as a draft or published. Each goes to everyone, or to any mix of cohorts and picked students. Students get a bell with an unread count, a notice on the Lab page and a reading page. Notes stay as they are: course documents beside the console.

- A student's cohort is read from Proxmox with **their own ticket** on every request, so moving a student changes what they can read at once. No copy to go stale.
- Audience is checked again when a post is opened, not only in the list.

**WhatsApp** goes through a self-hosted [OpenWA](https://github.com/rmyndharis/OpenWA) gateway.

- **Admin only.** The browser never talks to OpenWA and never sees its key. In Compose it publishes no port.
- **Several numbers.** Each is one OpenWA session, linked by QR code in the admin panel. You pick the number for each message.
- **Student numbers** live in `student_contacts`. Admins type or import them; students can add their own and can stop messages. A stop always wins over an admin.
- **Sending** is a Postgres outbox: one message per number every 5 seconds. A restart loses nothing, and an idempotency key per message stops a retry from sending twice. Messages that can't leave within 24 hours are marked failed.
- It is not in the job runner on purpose: that runs one job at a time and pauses for an admin after a restart, so a class message would block lab provisioning.
- "Sent" means OpenWA accepted it. It is not proof of delivery.

**Know the risk.** OpenWA drives WhatsApp through unofficial clients. WhatsApp can restrict or ban a number, and OpenWA's own advice is to use a spare number, message only people who expect it and start slowly. If this becomes business-critical, replace `services/openwa.ts` with Meta's official Cloud API; the outbox and screens can stay.

## 4. Part B: access roadmap (proposed, in this order)

1. **Warnings before access runs out.** On the scheduler tick, tell a student at 7 days and 1 day before account expiry or a lab's end date, and at 10% points left. Notice in the app; WhatsApp optional per class. Small, and uses Part A as it is.
2. **Last sign-in and activity.** Record `last_seen_at` per student when the app verifies their ticket. Show it on Students with an "inactive 14+ days" filter and one CSV export (points used, labs, last seen).
3. **Start dates.** `starts_at` on labs: assign a batch today, open it on Monday. The student sees "Opens Monday" and cannot launch before it.
4. **Course path with due dates.** An ordered list of blueprints per cohort. The student's Lab page shows what is next and when it is due.
5. **Instructor role limited to cohorts.** The largest item, and it bends principle 4 in PRODUCT.md ("no permission model of its own"). Best done with Proxmox ACLs on `/access/groups/cohort-*` and the lab pools, with the app asking Proxmox who may manage which cohort. Needs a decision before design.
6. **One active session per account.** Needs the app to own its sessions. Do it together with HttpOnly sessions (listed under "Not in this plan" in NEXT-PLAN.md), not before.

## 5. Decisions to confirm

- Should running out of time or points message students on WhatsApp automatically, or only on an admin's click? Today every message is an admin's click.
- Do you have instructors who must not see other batches? If not, skip item 5.
- Should unused points carry over when a student is renewed? Red Hat's don't; ours do.
