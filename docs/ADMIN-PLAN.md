# Admin management plan

How an administrator sets up exam-practice labs (VMs and LXCs), their networks, the students who use them, and who gets which lab, all from the **Admin** area of Exam Lab instead of the `pveum` / `qm` steps in the README.

Status: plan, nothing built yet. Written against the code as of 2026-12-17. Expands README roadmap items 1–3 and 6.

---

## 1. Where we start

| Area | Today | Gap |
|---|---|---|
| Admin check | `isAdmin()` = `Sys.Modify` on `/` (`backend/src/services/proxmox.ts`) | Fine. Reuse it for every admin route. |
| Admin page | Host, auto-stop token, rebuild snapshot (`frontend/src/pages/Admin.tsx`) | Becomes the **Settings** tab of a larger admin area. |
| Students | Created by hand with `pveum user add` | No UI. |
| Labs | Cloned and snapshotted by hand with `qm` | No UI, no record of which blueprint a lab came from. |
| Networking | Whatever bridge the template has (usually `vmbr0`) | Students share one LAN and can reach each other and the internet. |
| Assignment | Pool + ACL by hand | No UI. |
| Monitoring | Admin sees every pool on the lab page | No class view, no bulk actions. |
| Exam mode | Shows every machine the user can see | A student with two labs (RHCSA + RHCE) gets both in one exam. |
| DB | `autostop_schedules`, `app_settings`; `system_logs` unused | Needs blueprints, labs, jobs, audit. |

### Principles carried over from PRODUCT.md

1. **Proxmox stays the source of truth.** Students are Proxmox users, cohorts are Proxmox groups, a lab is a Proxmox pool, access is a Proxmox ACL. The app stores only what Proxmox can't: blueprints, the lab → blueprint/network mapping, job progress and the audit log.
2. **The app adds no permission model.** Every admin route checks `Sys.Modify` on `/` against Proxmox. Students keep the narrow `LabStudent` role.
3. **Anything destructive asks first** and says what is lost (delete lab, delete student, rebuild a whole class).

---

## 2. Core concepts

```
Blueprint ──(provision)──▶ Lab ─────────────(ACL)──────────▶ Student ──(member of)──▶ Cohort
  rhcsa9                   pool  bob-rhcsa9                    bob@pve                  rhcsa-2027-jan
  utility, workstation,    vnet  l0007                                                  (Proxmox group)
  servera, serverb         node  pve1        LabStudent on /pool/bob-rhcsa9
```

| Concept | Lives in | Notes |
|---|---|---|
| **Template** | Proxmox (`template=1` VM/CT) | Golden images the admin builds once in Proxmox: RHEL 9 server, RHEL 9 workstation, utility CT. The app lists them; it doesn't build them. |
| **Blueprint** | Postgres `blueprints` | A course layout: which templates, hostnames, IPs, sizes, extra disks, network mode. Versioned. |
| **Lab** | Proxmox pool + Postgres `labs` row | One blueprint instantiated for one student. Pool `<user>-<blueprint>`, its own VNet, on one node. |
| **Student** | Proxmox user in realm `pve` | Name, email, expiry and enabled flag are native Proxmox user fields. No students table. |
| **Cohort** | Proxmox group | e.g. `rhcsa-2027-jan`. Bulk actions target a cohort. |
| **Job** | Postgres `jobs` | Long-running, resumable admin work (provision a cohort, destroy a lab, rebuild a class). |

---

## 3. Networking design

### Goal

Every student's lab looks exactly like the exam: same hostnames, same IPs, same domain, no internet, and no way to reach another student's machines. Task sheets can then say "on servera (172.25.250.10)…" for everyone.

### Design: one isolated SDN VNet per lab

- One Proxmox SDN **Simple zone** called `examlab`, created once from the Admin readiness check.
- Each lab gets its own **VNet** with **no subnet and no gateway**. That makes it a pure layer-2 bridge: the Proxmox host has no IP on it and routes nothing in or out, so every lab can reuse `172.25.250.0/24` without conflict.
- VNet IDs are capped at 8 characters by Proxmox, so they are generated (`l0001`, `l0002`, …) and stored in `labs.vnet`.
- SDN changes only take effect after `PUT /cluster/sdn` (a network reload on every node). Jobs create all VNets first and apply **once** per job, not per lab.
- A lab's machines all live on **one node** (Simple-zone bridges are node-local). Placement picks a node that holds the templates and has the most free memory. Don't live-migrate one machine of a lab to another node; move the whole lab or none of it.
- Multi-node clusters where labs must span nodes: switch the zone type to **VXLAN**. Same VNet-per-lab model; only the zone changes. Not needed for a single host.

### Addressing (mirrors the Red Hat classroom layout)

| Host | IP | Role |
|---|---|---|
| `utility.lab.example.com` | 172.25.250.254 | DNS (dnsmasq), NTP (chrony), HTTP repo for BaseOS/AppStream |
| `workstation` | 172.25.250.9 | Student desk |
| `servera` | 172.25.250.10 | Exam target |
| `serverb` | 172.25.250.11 | Exam target |
| RHCE `control`, `node1..node5` | 172.25.250.20–25 | Ansible control + managed nodes |

### The utility machine (one per lab)

A small LXC (256 MB RAM) cloned from a utility template that already holds the BaseOS/AppStream repo on its own disk. As a **linked clone** the repo costs no extra disk per student, and it sits on the student's own VNet, so isolation holds. Avoid host bind mounts here: only `root@pam` can set them, and they complicate cloning.

### Network modes per blueprint

| Mode | What machines reach | When |
|---|---|---|
| `isolated` (default) | Only their own lab | Exam practice. Matches the real exam. |
| `nat` | Their lab, plus the internet through a second NIC on the utility CT attached to a NAT'd bridge | Practice that needs online repos or `podman pull`. Students still can't reach each other. |

### Pre-configured vs exam-style IPs

Each blueprint machine has an `ip`. When set, the app writes it with cloud-init (`ipconfig0`, `nameserver`, `searchdomain`) for VMs, or the native `net0 … ip=` for CTs. When `null`, the machine boots unconfigured, because "configure networking on serverb" is itself an RHCSA task. The `initial` snapshot is taken **after** this config is written, so **Rebuild** always returns to the same starting point.

### Admin reach into isolated labs

Not needed for v1: admins use the console like students. Later, for grading, run commands through the **QEMU guest agent** (`agent/exec`), which needs no network path. So enable `qemu-guest-agent` in the VM templates now.

---

## 4. Proxmox permissions

| Principal | Role | Path | Why |
|---|---|---|---|
| Student | `LabStudent` = `VM.Audit, VM.Console, VM.PowerMgmt, VM.Snapshot.Rollback` | `/pool/<lab pool>` | Unchanged. No `VM.Config.*`, so a student can't move a NIC onto another lab's VNet. |
| Admin | Anything with `Sys.Modify` on `/` (root, `Administrator`) | `/` | Unchanged admin gate. |
| Auto-stop token | `PVEVMUser` | `/vms` | Unchanged. |

### Who does the provisioning work: the admin's own ticket (recommended)

Admin jobs run **with the admin's own Proxmox ticket**, not a new all-powerful API token.

- The request that starts a job carries the admin's `PVEAuthCookie` and `CSRFPreventionToken`. The backend keeps them **in memory only** for that job and renews the ticket every 15 minutes (`POST /access/ticket` with the ticket as password, as the frontend already does).
- Pros: no root-equivalent secret stored in Postgres; Proxmox's own task log shows the real admin; Proxmox enforces CSRF on every write; nothing new to configure.
- Cost: if the backend restarts mid-job, the ticket is gone. The job becomes `waiting_for_admin` and the Jobs page shows **Resume**, which hands over a fresh ticket. Steps are idempotent (section 6), so resuming is safe.

Alternative, if jobs must never pause: a `provisioner@pve` token with `Administrator` on `/`, stored like the auto-stop token. Simpler, but a root-equivalent secret in plain text in the DB. Only worth it for unattended scheduled provisioning, which this plan doesn't need.

---

## 5. Data model (Postgres)

Created with `CREATE TABLE IF NOT EXISTS` inside `initDatabase()` (`backend/src/database/index.ts`), as `app_settings` is today, so existing volumes upgrade on boot. Mirror them in `backend/database/init.sql`.

```sql
CREATE TABLE IF NOT EXISTS blueprints (
  id          SERIAL PRIMARY KEY,
  slug        TEXT UNIQUE NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{1,23}$'),
  name        TEXT NOT NULL,
  spec        JSONB NOT NULL,          -- see section 7
  version     INTEGER NOT NULL DEFAULT 1,
  archived    BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS labs (
  id                SERIAL PRIMARY KEY,
  username          TEXT NOT NULL,                -- bob@pve
  blueprint_id      INTEGER NOT NULL REFERENCES blueprints(id),
  blueprint_version INTEGER NOT NULL,
  pool              TEXT UNIQUE NOT NULL,         -- bob-rhcsa9
  vnet              TEXT UNIQUE NOT NULL,         -- l0007
  node              TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('provisioning','ready','failed','destroying')),
  ends_at           TIMESTAMPTZ,                  -- optional end of assignment
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (username, blueprint_id)
);

CREATE TABLE IF NOT EXISTS jobs (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  kind        TEXT NOT NULL,      -- provision | destroy | reprovision | rebuild | power
  payload     JSONB NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('queued','running','waiting_for_admin','done','failed','cancelled')),
  steps       JSONB NOT NULL DEFAULT '[]',   -- [{label, status, upid?, error?}]
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS audit_log (
  id      BIGSERIAL PRIMARY KEY,
  at      TIMESTAMPTZ DEFAULT NOW(),
  actor   TEXT NOT NULL,
  action  TEXT NOT NULL,           -- student.create, lab.destroy, ...
  target  TEXT,
  detail  JSONB
);
```

No students, cohorts or VM tables: those are read live from Proxmox. Lab machines are found by pool and tagged `examlab;<blueprint slug>` so they're easy to spot in the Proxmox UI. `system_logs` and `user_sessions` in `init.sql` are unused and can be dropped in favour of `audit_log`.

---

## 6. Backend

### New pieces

| File | What |
|---|---|
| `services/proxmox.ts` (extend) | `asAdmin(ticket, csrf)` → axios client sending the admin's cookie + `CSRFPreventionToken`; `waitTask(node, upid)` polling `tasks/{upid}/status` until it has an `exitstatus`; `usernameFromTicket()`. |
| `services/jobs.ts` | Postgres-backed worker in the backend process, next to the scheduler. Claims jobs with `SELECT … FOR UPDATE SKIP LOCKED`, runs steps, writes progress to `jobs.steps`. Clone concurrency capped (default 3) to spare the storage. |
| `services/provision.ts` | The step functions below. |
| `routes/admin.ts` | All `/api/admin/*` routes behind `requireAdmin` (moved out of `routes/settings.ts` to share it). Every write adds an `audit_log` row. |

### Provision steps (each one "ensure", so re-running is safe)

1. Ensure the user exists (`POST /access/users`) and is in the cohort group.
2. Ensure pool `<user>-<slug>` (`POST /pools`).
3. Allocate a VNet id, `POST /cluster/sdn/vnets` in zone `examlab`. Once per job: `PUT /cluster/sdn`.
4. For each blueprint machine: skip if a guest with that name and tag is already in the pool; otherwise clone from the template (`POST /nodes/{node}/{qemu|lxc}/{template}/clone` with `pool=`, linked unless `clone: full`) and wait for the task.
5. Configure: `net0` → lab VNet, cores/memory, extra disks, tags, and the IP (cloud-init or CT `ip=`) when the blueprint sets one.
6. Snapshot every machine as `initial` (name from `app_settings.labSnapshot`), stopped, no RAM state.
7. ACL: `LabStudent` on `/pool/<pool>` for the user.
8. Set `labs.status = 'ready'`.

**Destroy** runs in reverse: stop → `DELETE …?purge=1&destroy-unreferenced-disks=1` per guest → delete pool → delete VNet → apply SDN → delete the `labs` row. The Proxmox user stays unless the admin also deletes the student.

**Re-provision** (blueprint changed, or a lab broken beyond Rebuild) = destroy + provision as one job.

### API

```
GET    /api/admin/readiness                 role, SDN zone, templates, storage: what's missing + "Fix" actions
GET    /api/admin/templates                 template VMs/CTs per node (for the blueprint editor)
GET    /api/admin/capacity?blueprint=&n=    RAM/disk needed vs free, per node

GET    /api/admin/students                  Proxmox users in realm pve + their groups + their labs
POST   /api/admin/students                  {users:[{username, first, last, email}], cohort, expire}
                                            → generated passwords, returned once
PATCH  /api/admin/students/:userid          enable/disable, expire, cohort, reset password
DELETE /api/admin/students/:userid          refused while the student still has labs

GET    /api/admin/cohorts                   Proxmox groups marked as cohorts
POST   /api/admin/cohorts
DELETE /api/admin/cohorts/:id

GET|POST|PUT|DELETE /api/admin/blueprints[/:id]   PUT bumps version; DELETE archives if labs use it

GET    /api/admin/labs                      labs + live machine status (cluster/resources)
POST   /api/admin/labs                      {blueprintId, users:[…] | cohort, endsAt?} → job
POST   /api/admin/labs/actions              {labIds | cohort, action: start|stop|rebuild|extend, minutes?} → job
DELETE /api/admin/labs/:id                  → job

GET    /api/admin/jobs[/:id]                progress, steps, errors
POST   /api/admin/jobs/:id/resume           hands over the caller's fresh ticket
POST   /api/admin/jobs/:id/cancel

GET    /api/admin/audit?limit=&actor=
```

### Validation at the trust boundary

- Usernames `^[a-z][a-z0-9._-]{1,31}$`; realm fixed to `pve`; reject `root` and anything containing `@`.
- Pool and blueprint slugs regex-checked (same style as `NODE_RE`, `SNAPSHOT_RE`).
- Blueprint spec validated on save: template VMIDs exist and are templates; IPs inside the CIDR and unique; hostnames unique; memory and disk within caps.
- Passwords generated server-side (`crypto.randomBytes`), returned once, never stored or logged. Newer Proxmox versions may ask for the admin's own password to change another user's password; the reset dialog asks for it when Proxmox does.

---

## 7. Blueprint format

Edited as a form in the UI, stored as JSON, importable/exportable as YAML so courses can live in git.

```yaml
slug: rhcsa9
name: RHCSA (EX200), RHEL 9
network:
  mode: isolated            # isolated | nat
  cidr: 172.25.250.0/24
  domain: lab.example.com
  dns: 172.25.250.254
machines:
  - name: utility
    template: 9100          # LXC template: dnsmasq, chrony, httpd + repo
    ip: 172.25.250.254
    memory: 256
  - name: workstation
    template: 9001
    ip: 172.25.250.9
    cores: 2
    memory: 4096
  - name: servera
    template: 9000
    ip: 172.25.250.10
    cores: 2
    memory: 2048
  - name: serverb
    template: 9000
    ip: null                # student configures networking (an exam task)
    cores: 2
    memory: 2048
    extra_disks: [5G, 5G]   # LVM, swap, Stratis/VDO tasks
clone: linked               # linked | full
autostop_minutes: 120
```

Ship two starters: `rhcsa9` (above) and `rhce9` (`utility`, `control`, `node1..node5`).

---

## 8. Admin UI

`/admin` becomes an area with tabs, reusing `Masthead`, `Button`, the existing design tokens and the confirm-dialog pattern from the lab page.

| Tab | Route | Content |
|---|---|---|
| **Overview** | `/admin` | Readiness checklist (pass/fail with Fix buttons), capacity per node, running labs, recent jobs and failures. |
| **Students** | `/admin/students` | Table: user, name, cohort, labs, enabled, expiry. Add one; **Import CSV** (`username,first,last,email`); bulk enable/disable/expire/move cohort; reset password. After creating: a credentials table with **Download CSV**, shown once. Cohort filter chips and create/delete live here too. |
| **Blueprints** | `/admin/blueprints` | List + editor (template pickers fed by `/templates`, IP fields, extra disks, network mode), YAML import/export, "labs on this version". |
| **Labs** | `/admin/labs` | Class grid: a row per student lab, a cell per machine (status dot + text), auto-stop deadline. Row actions: console, rebuild all, start/stop all, extend, re-provision, delete. Toolbar: **Assign blueprint** to students or a cohort, with a capacity check before submit. Bulk actions on a selection or a whole cohort. |
| **Jobs** | `/admin/jobs` | Live progress per job (step list, current Proxmox task), errors in plain words, Resume / Cancel. |
| **Audit** | `/admin/audit` | Who did what, when. Filter by actor and action. |
| **Settings** | `/admin/settings` | Today's Admin page, unchanged. |

### Exam-day flow (why Labs has bulk actions)

1. Labs → filter cohort `rhcsa-2027-jan` → select all.
2. **Rebuild** (every machine back to `initial`) → **Start** → **Set auto-stop** to exam length + 30 min. One job each, visible in Jobs.
3. Watch the grid; rescue a stuck student through the console button.
4. Afterwards: **Stop all**.

### Student-side change

`Exam.tsx` currently uses every visible machine. With more than one lab per student, add a lab picker (by pool) to exam mode so an RHCSA exam doesn't show RHCE nodes. The lab page already groups by pool.

---

## 9. Phases

Each phase ships on its own and leaves the app working.

### Phase 0: foundations (built 2026-12-17)
- `jobs` and `audit_log` tables. `blueprints` and `labs` are created in Phases 2 and 3 alongside the code that uses them.
- Jobs worker (`services/jobs.ts`, one job at a time, resumable named steps), `waitTask`, delegated admin ticket (`asAdmin`, `renewSession`), `audit_log` writes (settings changes, readiness fixes), shared `requireAdmin` (`middleware/admin.ts`). Jobs get their HTTP routes and page in Phase 3, with the first real job kind.
- Admin area shell with tabs; today's page moves to Settings.
- **Readiness** endpoint + Overview checklist with Fix actions: create the `LabStudent` role, create SDN zone `examlab`, detect templates and whether their storage supports linked clones, check `qemu-guest-agent` is enabled on VM templates.
- **Done when:** a fresh Proxmox host goes all-green from the UI, apart from building the templates, which stays manual and documented.

### Phase 1: students and cohorts (built 2026-12-17)
- List / create / CSV import / enable / disable / expire / reset password / delete; cohorts as Proxmox groups.
- As built: a cohort is a Proxmox group named `cohort-<name>`; a student is any `@pve` user in one. Imports are synchronous (up to 200 per request) because passwords are returned once and never stored, so they can't go through a job. Password reset asks for the admin's own password only if Proxmox demands `confirmation-password`.
- **Done when:** an admin imports 30 students from CSV into a cohort and downloads their credentials without touching the CLI.

### Phase 2: blueprints (built 2026-12-17)
- CRUD, form editor, YAML import/export, validation, two starter blueprints, capacity estimate.
- As built: import/export is JSON (`<slug>.blueprint.json`), not YAML, so no new dependency; YAML can be added later if wanted. Structural problems (bad CIDR, IP outside the subnet, duplicate hostnames or IPs) block saving; missing or unsuitable templates are only warnings, since templates are often built after the layout. The capacity estimate counts memory only (CPU is overcommitted, and disk is small with linked clones). Delete is a plain delete for now; the `archived` flag arrives in Phase 3, once labs can reference a blueprint. The starters use placeholder template VMIDs 9000/9001/9100.
- **Done when:** `rhcsa9` validates against real templates and the UI says how many labs fit on each node.

### Phase 3: provisioning, networking and assignment (built 2026-12-17)
- Provision / destroy / re-provision jobs with a VNet per lab, linked clones, IP config, `initial` snapshot and ACL.
- Assign a blueprint to selected students or a whole cohort; Jobs page with progress and Resume.
- As built (`services/labs.ts`, Labs and Jobs tabs):
  - Assigning reserves one `labs` row per student up front (pool `<user>-<slug>`, VNet `l<id>` from the lab id sequence) and then runs one job. Students who already have the blueprint are skipped.
  - Placement happens at assign time: the node must be online and hold every template, then the most memory left after labs already placed there. If templates are missing, assigning is refused.
  - Clones run one at a time. Only `net0` survives, moved onto the lab VNet; any other template NIC is deleted, because one left on the LAN would break isolation. IPs go through cloud-init (VMs) or `net0 ip=` (CTs).
  - Extra disks are added as `virtioN` (they show up as `/dev/vdX`), on the machine's own storage and format, so qcow2 on directory storage keeps snapshots working. Disks already there are counted, so a retry doesn't add them twice.
  - One bad lab doesn't stop the others. The job ends failed, and Retry re-runs only the steps that didn't finish.
  - Destroy and re-provision only delete guests tagged `examlab` inside the lab's pool. Anything else found in the pool stops the job, and nothing gets deleted.
  - `nat` mode gives the machine at the gateway IP a second NIC on `vmbr0` (hard-coded for now); that machine must forward and masquerade traffic itself.
  - Deleting a blueprint is refused while labs use it (a foreign key, no `archived` flag); deleting a student is refused while they have labs. `ends_at` stays in Phase 5. Applying SDN reloads networking on every node, and it runs only when something is pending.
  - Containers on storage without snapshots (e.g. `dir`) can't be provisioned, because they have no Rebuild point; the blueprint check warns about this.
  - Lookups inside a job wait until `cluster/resources` agrees with the pool's own member list. Proxmox's resource list lags a few seconds behind a fresh clone; the live test caught this.
- Live test on PVE 9.2.10 (2026-12-17), with a throwaway qcow2 template on `dir` storage, one student and a 2-machine blueprint:
  - Assign, then a backend restart mid-job, then Resume: finished steps were skipped and no duplicate VMs appeared.
  - Clones kept only `net0`, on the lab VNet; the template's second LAN NIC was removed. Cloud-init IP and DNS were set, the extra disk was added as qcow2 `virtio0`, both machines had the `initial` snapshot, and the ACL was on the pool. The VNet was applied with no subnet.
  - Re-provision picked up blueprint v2.
  - Delete refused while an untagged guest was in the pool, then Retry removed everything: no VMs, disks, pool or VNet left.
  - Not yet checked: a student signing in, and ping isolation between two booted labs (that needs real OS templates).
- **Done when:** assigning `rhcsa9` to a cohort of 30 finishes unattended; each student signs in and sees exactly their four machines; `servera` in one lab can't reach another lab, nor the internet in `isolated` mode; killing the backend mid-job and pressing Resume completes it without duplicate VMs.

### Phase 4: class operations (built 2026-12-17)
- Labs grid, bulk start/stop/rebuild/extend per selection or cohort, exam-day flow, exam-mode lab picker.
- As built:
  - Labs tab: cohort filter (select-all covers only the filtered rows), an auto-stop column (earliest pending stop per lab), and machine names that open that machine's console in a new window.
  - Bulk bar: **Rebuild**, **Start**, **Auto-stop**, **Stop**. The selection stays after each one, so the exam-day steps chain on the same labs. Cohorts are targeted through the filter plus select-all, so the API takes only `ids`.
  - Start, stop and rebuild are jobs (`start`, `stop`, `rebuild`), one step per lab, with a lab's machines handled in parallel. They skip machines already in the target state, so Retry is safe.
  - They don't claim labs: jobs run one at a time in order, so Rebuild then Start can be queued back to back. Labs that aren't `ready` are skipped and counted.
  - The Labs tab shows a live progress line for each running class job.
  - Stop is a hard stop, because a guest that ignores ACPI would stall the whole class.
  - Rebuild hard-stops each machine and rolls it back to the lab snapshot, leaving it off.
  - Auto-stop writes `autostop_schedules` rows directly (no job). It needs the auto-stop API token and replaces any earlier schedule on those machines.
  - Exam mode: a student who can see more than one pool picks a lab first, and the exam shows only that pool's machines. The pool is saved with the exam session.
- After a class job ends, the grid keeps polling every 3 s for 20 s. Proxmox's resource list trails a finished task by a few seconds, and the live test showed a single refresh at the end reading stale status.
- Live test on PVE (2026-12-17): a cohort of 2 students, each with a 2-machine lab cloned from a throwaway no-OS template, driven from the Labs tab.
  - Filter cohort → select all → **Rebuild**, then **Start** queued straight after it. Start waited for Rebuild to finish.
  - Rebuild stopped only the machine that was running, rolled back all four (a changed `cores` went back to 1), and left them off.
  - **Stop** powered everything off, and the grid caught up on its own.
  - **Auto-stop** was refused with "needs an API token", since the host has none. Setting schedules with a real token is not yet checked.
  - Failure paths: a machine missing its `initial` snapshot fails that lab's step with the machine named. A non-ready lab is skipped and counted, and a selection with only non-ready labs gets a 409.
  - Cleanup left no guests, disks, pools, VNets, users or groups behind.
  - Proxmox keeps a VM's `description` across a rollback, so don't use it as a marker when testing Rebuild.
- Also verified in the browser with mocked data: the exam-mode lab picker (student with two pools).
- **Done when:** the exam-day flow in section 8 runs for a whole cohort from one screen.

### Phase 5: lifecycle and hygiene (built 2026-12-17, not yet live-tested)
- Step-by-step handoff for this phase and the open checks from Phases 3–4: [NEXT-PLAN.md](NEXT-PLAN.md).
- `ends_at` per assignment: on expiry stop the lab, then destroy after a grace period (runs as a paused job an admin confirms, keeping the no-stored-admin-token rule).
- Student account expiry uses Proxmox's native `expire` field; no extra code.
- Idle-lab report (not started in N days) with one-click reclaim. Audit page.
- As built:
  - **End dates.** `labs.ends_at` (added on boot by `initDatabase()`; `init.sql` never had the lab tables, so there is nothing to mirror there). Assign takes an optional "Ends on" date and the bulk bar has **End date…** (set or clear, applied at once, audited as `lab.end`). A date means the end of that day, local time. The API refuses past dates and dates more than 2 years out.
  - **Expiry, stop.** On every scheduler tick, `expiredLabs()` (pure, unit-tested on both boundaries) picks ready labs whose end has passed. Their running, `examlab`-tagged machines get a graceful shutdown through the auto-stop token, at most once per 5 minutes per machine, so a student restarting an ended lab gets shut down again. The token now needs **VM.Audit** as well as VM.PowerMgmt on `/vms`, so it can see the machines. The Settings help text says so. Without a token nothing stops, and the Overview's token check turns red with the count of ended labs.
  - **Expiry, delete.** After `END_GRACE_DAYS` (7; `LAB_END_GRACE_DAYS` overrides it for testing), `proposeJob()` inserts a `destroy` job already in `waiting_for_admin`, created by "Exam Lab (end dates)", with `payload.proposed`, and claims the labs. The Jobs page explains what will be lost and labels the button **Delete labs** (danger). Pressing it is the confirmation and hands over the admin's ticket. A delete job created after the grace ran out is never proposed again for that lab if it was cancelled or failed; moving the end date later re-arms it. Labs busy with another job wait. Each proposal is audited as `job.propose`.
  - **Idle labs.** `GET /api/admin/labs/idle?days=14` reads Proxmox's task log (`nodes/{node}/tasks?vmid=…&typefilter=qmstart|vzstart&limit=1`, 10 calls at a time) and returns ready labs whose newest start is older than N days, or that were never started. The Labs tab has a **Show: Idle for 14+ days** filter that adds "last started N days ago" / "never started" under each status. Select all then Delete or Re-provision does the reclaiming. A class-wide Start counts as a start, and starts that have rotated out of the task log read as "never".
  - **Audit.** `GET /api/admin/audit?limit=&actor=&action=` (limit 1–500, filters checked against a short-name regex, action matched as a prefix). Admin → **Audit** tab: when, who, a plain-English action with the raw name under it, target, and a one-line summary of the details (full JSON on hover). It has filter chips for students, labs, blueprints, cohorts, jobs and settings.
  - `init.sql` no longer creates the unused `system_logs` and `user_sessions` tables, the cleanup function, or the startup log row. Existing volumes keep those tables; nothing drops them.
- Verified: both typechecks, the production build and 21 backend tests. **Not yet live-tested on PVE:** expiry shutdown (needs the user's token), the proposed delete job, and the idle report against real task history.
- **Themes (same day).** All colours, radii and shadows are now CSS tokens switched by `html[data-theme]`, set before first paint from localStorage (or `?theme=`). The palette button in the masthead and on the sign-in page switches themes.
  - **SkyNet** (the default): Cyberdyne Systems / SAC-NORAD dark titanium & obsidian throughout, T-800 optical crimson actions & active rails, machined 3/4 px corners, Cyberdyne triad optical emblem, and a faint Cartesian coordinate grid behind every page.
  - **Aesthetic:** soft light pastels with violet actions and plum chrome.
  - **Classic:** the original look. See [DESIGN.md](../DESIGN.md).

### Phase 6: multi-node Proxmox federation and elastic autoscaling (built 2026-12-20)
- **Standalone multi-node registry (`proxmox_nodes`).** Admins register multiple independent standalone Proxmox VE servers under **Admin → Nodes** (`/admin/nodes`) without Corosync quorum coupling. Existing single-host `app_settings` installations seed a `primary` node automatically on boot. The Primary node stays the always-on source of truth for `@pve` student accounts, `cohort-*` groups, and login tickets; worker nodes store an AES-256-GCM encrypted `ExamLabController` API token (`utils/crypto.ts`, `services/nodes.ts`).
- **Cross-node student API and console proxy.** `/api/labs/mine`, `/api/labs/machines/:nodeSlug/:type/:vmid/{power,rebuild}`, `/api/autostop/*`, and `/api/console/:nodeSlug/:type/:vmid` (`services/studentAccess.ts`, `services/consoleProxy.ts`) verify the caller's Primary-node `PVEAuthCookie`, enforce lab ownership in Postgres, key schedules by `(node_slug, vmid)` to prevent VMID collisions across standalone servers, and proxy both HTTP (`vncproxy`/`termproxy`) and raw TLS WebSockets (`vncwebsocket`) with a strict single-VM path allowlist.
- **On-demand lab placement, priority bin-packing, and idle reclamation.** Assigning a blueprint defaults to `status = 'assigned'` (0 VMs / 0 RAM). When a student clicks **Launch Lab** (`POST /api/labs/launch/:labId`), `selectNodesForLabs()` packs onto the Primary node first and then lower-`priority` worker nodes (matching local templates by VMID or `template_name`), serializing SDN reloads per node (`withNodeSdnLock`). Non-pinned labs whose VMs stay stopped for `reclaimAfterMinutes` (default 30 min) are automatically torn down back to `assigned` (`syncStoppedAndReclaimIdleLabs`), while **Pre-warm** and **Pin** bulk actions under **Admin → Labs** support exam-day pre-provisioning and persistent multi-day labs.
- **Pluggable power drivers and hysteresis autoscaler (`services/powerDrivers.ts`, `services/autoscaler.ts`).** Supports Wake-on-LAN (102-byte UDP magic packet), DMTF Redfish BMC HTTPS, IPMI v2.0 LANPlus (`ipmitool`), and HTTP Webhooks. Scale-up un-drains draining nodes first or wakes the next standby node when labs enter `waiting_for_node` or fleet RAM crosses `scaleUpRamPct` (default 75%), failing over after `bootTimeoutSeconds`. Scale-down cordons and powers off non-primary workers via `POST /nodes/:node/status` (`command=shutdown`) only when remaining nodes stay below `scaleDownRamPct` (default 50%), cooldowns (`idleShutdownMinutes`, `minUptimeMinutes`) have elapsed, and 0 running VMs (including non-Exam-Lab guests) or Proxmox tasks exist on the host.
- Verified: backend & frontend typechecks, production builds, and 40 unit tests across 8 test suites.

### Phase 7: interface rework and exam history (built 2026-12-24)
- **Admin navigation.** The tab row became a grouped sidebar (a menu on small screens), with counts for jobs and enquiries waiting on an admin. Overview opens with "Needs attention": failed or ended labs, failed or paused jobs, students nearly out of points, enquiries, setup gaps.
- **Exams (`exam_attempts`, `services/exams.ts`).** `GET/POST /api/labs/exams` and `PATCH /api/labs/exams/:id` cover the caller's own attempts; `GET /api/admin/exams` feeds **Admin → Exams** and the Overview. The countdown still runs in the browser and never stops or locks a machine. If the server can't be reached, the exam runs anyway and says it wasn't saved. Deleting a student deletes their attempts.
- **Task tracker.** `lib/exam-tasks.ts` finds the tasks in a question paper from its numbered headings, or from its most used heading level. Fewer than two means no tracker.
- **Bulk actions reach labs only.** On the Lab page an admin sees every guest on the servers. Start all, Shut down all and Auto-stop used to act on all of them; they now act on one lab at a time, exam setup never offers guests outside a lab, and starting such a guest no longer sets an auto-stop timer.
- **Loading.** Admin, Exam, Console and Updates load on first use, so students don't download the admin area.
- Verified against a mock Proxmox only: types, lint, unit tests, production build, and browser walks in all four themes from 360 px to 1440 px. Not yet run against the real server.

### Phase 8: institute side: course page, enquiries, classes, attendance, certificates (built 2026-12-24)
- **Why.** The school (Skynet Linux Training Institute, Nashik: RHCSA, RHCE, OpenShift, Ansible, AWS, DevOps, Python; online and classroom batches; a Red Hat exam centre) needed what happens around the lab: visitors asking about courses, a batch timetable, attendance, and certificates someone can check.
- **Schema (in `initDatabase()`).** `courses` gains `summary`, `syllabus`, `modes`, `listed`, `show_fee`. New tables `enquiries`, `class_sessions` (one row per class, keyed by cohort), `attendance` (`PRIMARY KEY (session_id, userid)`, cascades with the class), `certificates` (unique `code`; revoked, never deleted). `app_settings.value.institute` holds the name, tagline, phone, address and signatory.
- **Code.** `services/academy.ts` (validators, `sessionDates()` for weekday/weekly series in India time, `attendanceSummary()`, `myCourse()`), `routes/public.ts` (`/api/public/courses`, `POST /api/public/enquiries` with its own rate limit and a honeypot, `/api/public/certificates/:code`), `routes/academy.ts` (`/api/admin/academy/*` behind `requireAdmin`, every write audited; `/api/me/course` for the signed-in student's own rows only). Frontend: `pages/Courses.tsx`, `Verify.tsx`, `MyCourse.tsx`, `AdminEnquiries.tsx`, `AdminClasses.tsx`, `AdminCertificates.tsx`, `lib/academy.ts`; the Courses editor and Settings gained their fields.
- **Choices.** A batch is a cohort, so there is no second student list. Admins who aren't owners can run enquiries, classes and certificates (no money there); a student sees their own fees on their course page. Unmarked classes don't count towards attendance; late counts as attended. Certificates print the name on the Proxmox account.
- `// ponytail:` India time is fixed (as in `fees.today()`); enquiries list the newest 1,000; the student's past-class list shows the latest 200.
- Verified: backend types, 9 new unit/DB tests (`academy.test.ts`) plus the fee tests, frontend types, lint, production build, API smoke test, and the public pages in a browser against a dev backend. The admin pages and the student page have not been walked against a real Proxmox sign-in yet.

### Phase 9: doubts, syllabus tracker, module surveys, WhatsApp class alerts, placements, Red Hat exam centre, corporate batches, and auto-graded exams (built 2026-12-25)
- **Schema (`initDatabase()`).** Added `class_sessions.reminded_at`, `attendance.alerted_at`, `batch_courses`, `syllabus_progress`, `doubts`, `doubt_messages`, `feedback_surveys`, `feedback_responses`, `student_profiles`, `placement_jobs`, `placement_applications`, `exam_slots`, `exam_bookings`, `corporate_clients`, plus `notes.checks` and `exam_attempts.{note_id, rebuilt, agent_ok, grade_state, grade}` from `GRADING-PLAN.md`. `app_settings.value.classAlerts` holds automatic WhatsApp reminder and absence check-in settings.
- **Institute backend (`services/institute.ts`, `routes/academy.ts`, `routes/public.ts`).**
  - *Syllabus tracker:* `parseSyllabusItems()` turns a course's Markdown headings and bullets into deterministic checklist items; instructors link a batch to a course and tick covered topics.
  - *Doubts:* students submit Markdown doubts attached to their lab pool or visible note (also straight from the document reader); instructors reply or press *Draft with AI* (using `services/ai.ts` without ever exposing `notes.checks`).
  - *Module feedback:* per-batch check-in surveys (1–5 rating, pace: slow/right/fast, comments).
  - *WhatsApp class alerts:* `sendDueClassReminders()` on the minute scheduler tick and `sendAbsenceAlertsForSession()` when saving the attendance register queue messages into `wa_broadcasts` / `wa_messages`, respecting `opted_out` and deduplicating via `reminded_at` / `alerted_at`.
  - *Placements:* student career profiles (`open_to_work`, skills, resume/GitHub/LinkedIn links), cohort-filtered job/internship postings, and transparent application stages.
  - *Red Hat exam centre:* kiosk slots (`EX200`, `EX294`, `EX280`, etc.) with `FOR UPDATE` seat-capacity locking, candidate Red Hat IDs, seat confirmation and official score/pass recording.
  - *Corporate batches:* client companies linked to cohorts with a rotatable read-only HR training report at `/corporate/:code` (no fees, passwords or internal notes exposed).
- **Auto-graded exams (`services/grading.ts`, `GRADING-PLAN.md`).** Parses `## <task> <machine> <points> <label>` check scripts (verified against all 27 checks / 300 points of `docs/papers/rhcsa-practice-1.checks`), builds heredoc-safe per-machine scripts with `EL_IP_<machine>` variables, runs only against `examlab`-tagged QEMU VMs inside the attempt's own pool after reboot via `agent/exec`, distinguishes broken `/etc/fstab` from missing guest agent via start-of-exam `agent_ok`, keeps `VM.GuestAgent.Unrestricted` out of `CONTROLLER_PRIVS` (reporting a separate `grading` check in `readiness.ts`), and exposes check-by-check scores + *Grade again*.
- **UI & verification.** Added `AdminDoubts.tsx`, `AdminPlacements.tsx`, `AdminCorporate.tsx`, `CorporateReport.tsx`, expanded `AdminClasses.tsx`, `AdminExams.tsx`, `AdminNotes.tsx`, `AdminOverview.tsx`, `Admin.tsx`, `MyCourse.tsx`, `Exam.tsx`, `exam-debrief.tsx`, `notes.tsx`, and `command-palette.tsx`; fixed `select.field` caret wrapping in `styles/index.css`. Verified: 108/108 backend tests, 10/10 frontend tests, 0 TypeScript errors, 0 ESLint warnings, Vite production build, and live browser checks.

### Phase 10: people, 6 staff roles, HttpOnly sessions, 8 role-based workspaces, and notification hub (built 2026-12-26)
- **Why (`docs/IMPROVEMENT-PLAN.md` Phase 1).** Decoupled institute people and staff permissions from Proxmox cluster administration (`Sys.Modify` on `/`), closed README roadmap item 8 (`HttpOnly` sessions + strict CSP + CSRF), and unified all student/staff notifications behind one hub with a pluggable WhatsApp driver.
- **Migrations (`002_notifications.sql`, `003_people_roles_sessions.sql`).** Added `notifications` (partial unique `dedupe_key`), `batches`, `people` (`has_pve_account` distinguishing walk-in admissions from provisioned lab accounts), `staff_users` (`scrypt` passwords, optional RFC 6238 TOTP, `roles TEXT[]`), `app_sessions` (SHA-256 hashed opaque cookie token, encrypted server-held `pve_ticket_enc` / `pve_csrf_enc` auto-renewed every 15 min, per-session `csrf_token`), and `staff_password_resets` (rate-limited 6-digit WhatsApp OTP).
- **Sessions, CSRF, CSP & roles (`services/auth.ts`, `services/people.ts`, `middleware/admin.ts`, `routes/auth.ts`).**
  - Browser sign-in (`POST /api/auth/login`) sets `el_session` (`HttpOnly; SameSite=Strict; Path=/`) and never sets `PVEAuthCookie` in the browser; all mutating `/api/*` requests enforce `X-CSRF-Token`, and SPA/API responses carry a strict `script-src 'self'` Content-Security-Policy (skipping `/api/console` so Proxmox's rewritten console iframe runs normally).
  - Six staff roles (`owner`, `counsellor`, `trainer`, `accountant`, `placement`, `lab_admin`) guard every admin route; cluster/VM/node/blueprint/job mutations additionally require `requirePveAdmin`. Roster reads (`listRosterStudents`, `listRosterCohorts`) sync with Proxmox when a ticket/token is available and fall back to `people`/`batches` for app-only staff, supporting walk-in student admissions (`POST /api/admin/students/walk-in`) before a lab exists.
  - Self-service password change (`POST /api/auth/password`) works for both Proxmox students/admins and app staff; staff forgot-password sends a 6-digit WhatsApp code (`POST /api/auth/forgot-password` / `/reset-password`).
- **Notification hub & WhatsApp drivers (`services/notify.ts`, `services/openwa.ts`, `services/whatsapp.ts`).** 11 typed events with per-event In-app / WhatsApp switches, deduplication, student opt-out enforcement, new triggers (`doubt.reply`, `placement.stage`, `exam.graded`, 25%/10% `points.low`), student bell view (`/api/me/notifications`), and a pluggable `WhatsAppDriver` (`openwa` default + encrypted Meta Cloud API `v20.0` driver).
- **UI & verification.** Regrouped `ADMIN_NAV` into 8 role-filtered workspaces (`Today`, `Admissions`, `Students`, `Teaching`, `Careers`, `Money`, `Lab infrastructure`, `System`), added `AdminStaff.tsx` (`/admin/staff`), walk-in admissions on `AdminStudents.tsx`, role-gated `AdminOverview.tsx` (now surfacing overdue fees and >36h backup warnings), WhatsApp forgot-password on `Login.tsx`, and Change Password in `Masthead.tsx`. Verified: backend & frontend typechecks, lint, unit + DB + HTTP route-guard tests, and production build.

### Phase 11: front door, unified leads CRM, demo bookings, certificate QR & SEO (built 2026-12-26)
- **Why (`docs/IMPROVEMENT-PLAN.md` Phase 2).** Turned the public visitor surface into a full SEO-friendly admissions funnel with `/courses/:slug`, upcoming batches with seat caps, free demo slot bookings, corporate B2B proposal capture, verified certificate QR codes, DPDP privacy disclosures, and a unified Leads CRM merging web enquiries, WhatsApp Desk leads, and corporate leads.
- **Migration (`004_front_door_leads.sql`).** Extended `courses` (`slug` with collision-safe backfill, `faq`, `trainer_name`, `brochure_url`), `batches` (`course_id`, `starts_on`, `ends_on`, `timing`, `mode`, `capacity`, `trainer`, `listed`), and `enquiries` (`lead_type`, `source`, `utm_*`, `referrer_code`, `company`, `headcount`, `assigned_to`, `lost_reason`, `converted_userid`, `desk_chat_id`, `consent_at`, `consent_version`, `archived_at`, `first_responded_at`, `escalated_at`). Added `lead_events`, `demo_slots`, `demo_bookings`, `public_trainers`, `public_testimonials`, and corporate portal `expires_at` / `views_count` / `last_viewed_at`.
- **Unified leads, demos & corporate O6 fixes (`services/leads.ts`, `services/desk.ts`, `services/institute.ts`, `routes/public.ts`).**
  - Desk inbound chats and AI-extracted leads sync automatically into `enquiries` (`source = 'whatsapp'`) with `lead_events` history; repeat <10m web submissions preserve prior messages in `lead_events`; deleting an enquiry soft-archives (`archived_at`) instead of erasing funnel history; marking `'lost'` requires a reason; 15-minute unattended new leads during working hours escalate to staff; and one-click **Admit** (`POST /api/admin/academy/enquiries/:id/admit`) creates the student (`people`) + optional `enrolments` row.
  - Public routes use CGNAT-safe `(IP + phone)` + IP-burst rate limiting and a 16 KB body cap, expose `/api/public/home`, `/api/public/courses/:slug`, `/api/public/demos/:id/book` (`FOR UPDATE` seat lock + 1-hr WhatsApp reminders), `/api/public/corporate-enquiries`, `/sitemap.xml`, and `/robots.txt`.
  - Corporate HR reports (`/corporate/:code`) strip Proxmox `username`, scope `labHours` and `exam_attempts` to cohort session dates, enforce `expires_at`, track view counts, and send `X-Robots-Tag: noindex, nofollow`. `nginx.conf.template` supports optional `PUBLIC_DOMAIN_NAME` path isolation so a dedicated marketing hostname never exposes Proxmox or admin APIs.
- **Public UI, QR certificates & Admissions CRM (`Courses.tsx`, `CourseDetail.tsx`, `CorporateTraining.tsx`, `Privacy.tsx`, `Verify.tsx`, `lib/qr.ts`, `lib/seo.ts`, `AdminEnquiries.tsx`).** Added `EducationalOrganization` and `Course` + `FAQPage` JSON-LD, UTM session capture, DPDP consent & `/privacy` notice, zero-dependency ISO 18004 SVG QR codes on printed/verified certificates (tested against CoreImage QR decoding), and 4-tab Admissions management (**Leads**, **Demo slots**, **Batches**, **Public site**). Verified: 140/140 backend tests, 22/22 frontend tests, 0 TypeScript/ESLint errors, Vite production build, and Docker Compose config check.

### Phase 12: student success — Today home, learning path, exam readiness engine, mini-drills, mobile console keys & alumni access (built 2026-12-26)
- **Why (`docs/IMPROVEMENT-PLAN.md` Phase 3 & Quick Win #7).** Turned the signed-in student journey into a guided daily study system with an objective-level exam readiness engine, parameterized practice variants, 10–20 min mini-drills, mobile terminal controls, automatic expiry warnings, RHLS-style renewal point resets, and lifetime alumni access.
- **Migration (`005_student_success.sql`).** Added `class_sessions.recording_url`, `course_lessons`, `student_lesson_progress`, `notes.(is_drill, drill_minutes, objective_tag)`, `exam_attempts.params`, `point_daily_usage` (by IST date and lab pool), `people.(password_hash, is_alumni)`, `student_password_resets`, and `doubt_messages.attachment_data`.
- **Learning path, readiness, OTP & alumni backend (`services/learning.ts`, `services/grading.ts`, `services/points.ts`, `services/auth.ts`).**
  - `parseChecks` supports `[objective]` header tags and `# @param NAME v1|v2` variants (exporting `EL_PARAM_<NAME>` to the guest-agent check runner and substituting `{{NAME}}` in papers); tagged all 27 checks of `docs/papers/rhcsa-practice-1.checks` with EX200 objectives and added `docs/papers/rhcsa-selinux-drill.{md,checks}`. Passing an exam objective auto-completes matching `course_lessons` (`source = 'exam'`).
  - `/api/me/today` aggregates next class, recent recordings, pending homework lessons, per-objective mastery & weak areas, practice streak days, answered doubts, and next fee instalment.
  - `runPointsMeterTick` tracks per-lab daily usage (`point_daily_usage`); `renewStudentPoints` resets unused points on term renewal (matching Red Hat RHLS); `runAccessExpiryWarningsTick` dispatches 7-day and 1-day `access.expiring` notifications; and unified WhatsApp OTP password reset + `people.password_hash` fallback gives alumni ongoing access to certificates, placements, notes, and updates after Proxmox lab expiry.
- **Student, console & trainer UI (`Dashboard.tsx`, `MyCourse.tsx`, `Exam.tsx`, `Console.tsx`, `lib/console-keys.ts`, `points-history.tsx`, `AdminClasses.tsx`, `AdminNotes.tsx`, `AdminDoubts.tsx`, `AdminStudents.tsx`).** Added **Today at Skynet** & **Skynet Alumni Hub**, unbiased module surveys (`rating` starts unselected), class recording links, downscaled screenshot paste/upload + lightbox on doubts, printable A4 resume preview, Exam Centre readiness score & Red Hat ID prefill, mobile special-key strip (`Ctrl`/`Alt` latch, `Esc`, `Tab`, `Ctrl+C`, arrows, `Ctrl+Alt+Del`) + VNC/xterm *"Type text"* helper + mobile Notes drawer while running, daily lab usage ledger tab, and plain-language provisioning copy. Verified: 146/146 backend tests, 30/30 frontend tests, 0 TypeScript/ESLint errors, and Vite production build.

### Phase 13: money, GST/FY invoices, Razorpay & UPI QR payments, refunds/write-offs, reports/Tally export, certificate gates & daily owner digest (built 2026-12-26)
- **Why (`docs/IMPROVEMENT-PLAN.md` Phase 4 & O3/O8).** Completed the institute financial & unit-economics stack with gap-free Financial-Year invoice/credit-note sequences, toggleable GST tax invoices, Razorpay Payment Links + HMAC webhook auto-receipts, zero-fee static UPI QR + student UTR verification, audited refunds/write-offs/scholarships/coupons, configurable certificate gates with audited owner override, CSV & Tally Prime XML exports, node cost unit economics, and the 9 PM IST daily Owner WhatsApp digest.
- **Migration (`006_money_invoices_reports.sql`).** Added `invoice_counters`, `payments` FY/GST/gateway columns (`invoice_no` backfilled deterministically per Indian FY), `enrolments.(coupon_code, discount_reason)`, `fee_coupons`, `fee_adjustments` (`refund` with `credit_note_no`, `write_off`, `scholarship`), `payment_orders` (`razorpay` & `upi_qr`), and `proxmox_nodes.(monthly_cost_inr, watts, kwh_rate_inr)`.
- **Billing, online payments, gates, reports & digest backend (`services/billing.ts`, `services/fees.ts`, `routes/fees.ts`, `routes/academy.ts`, `routes/public.ts`).**
  - Gap-free `allocateInvoiceNo` (`SKY/26-27/0001` & `SKY/CN/26-27/0001`) and paise-exact GST split (`CGST`+`SGST` or `IGST`) inside `pay()`'s `FOR UPDATE` lock; fixed O3 so marking an enrolment `'left'` records an explicit `write_off` adjustment and `fee.write_off` audit row.
  - Razorpay Payment Links (`POST .../payment-link`) + raw-body HMAC-SHA256 `POST /api/public/webhooks/razorpay` idempotent auto-receipts, alongside direct UPI QR (`upi://pay`) + 12-char UTR claim submission (`POST /api/me/enrolments/:id/upi-claim`) and 1-click staff approval (`POST /api/admin/fees/orders/:id/approve`).
  - Configurable certificate eligibility checks (`requireFeesCleared`, `minAttendancePct`, `minExamScorePct`) with audited Owner override (`certificate.gate_override`), 12-month collections/forecast/ageing/unit-economics reports, formula-safe UTF-8 BOM CSV & Tally Prime XML exports, and 9 PM IST daily Owner WhatsApp digest (`runOwnerDigestTick`).
- **Money, Invoice PDF & Student Self-Service UI (`components/invoice-sheet.tsx`, `AdminFees.tsx`, `MyCourse.tsx`, `AdminCertificates.tsx`, `AdminNodes.tsx`, `AdminEnquiries.tsx`).** Added print-ready A4 `<InvoiceModal />` & `<CreditNoteModal />`, 4-tab Money workspace (**Enrolments**, **Online & UPI**, **Reports & exports**, **Coupons & billing**), student Razorpay & scannable UPI QR + UTR payment modals, certificate gate checks + override UI, and Proxmox node cost inputs. Verified: 157/157 backend tests, 31/31 frontend tests, 0 TypeScript/ESLint errors, and Vite production build.

### Phase 14: growth, referrals, campaigns, corporate B2B quotes, mock interviews, Hindi/Marathi i18n, offline PWA, DPDP & scale hardening (built 2026-12-26)
- **Why (`docs/IMPROVEMENT-PLAN.md` Phase 5 & §6.3/§6.4/§7).** Completed the final phase of the Skynet Improvement Plan: organic student/alumni referral growth, Google review automation, segmented WhatsApp campaigns, corporate B2B proposals & contract tracking, mock interviews & interview Q&A bank, objective badges & opt-in batch leaderboards, English/Hindi/Marathi public i18n, installable PWA + offline course notes, DPDP subject data export & anonymisation, AI Desk safety hardening + persistent quotas, coalesced Proxmox polling cache, and advisory leader locks + loop heartbeats.
- **Migration (`007_growth_scale_pwa.sql`).** Added `people.(referral_code, leaderboard_opt_in)`, `referrals`, extended `corporate_clients` contract/PO/GSTIN/invoiced/paid fields, `corporate_proposals` (`SKY-Q-YYYY-NNN`), `interview_slots` & `interview_bookings`, and `desk_quota_usage`.
- **Growth, B2B, DPDP, AI Safety & Scale Backend (`services/growth.ts`, `services/desk.ts`, `services/nodeCache.ts`, `services/leader.ts`, `routes/health.ts`).**
  - Automatic referral linking on `addEnquiry` and `admitLead` + 1-click reward payouts (cash/UPI or scholarship credit on the referrer's active enrolment); deduped Google review requests on certificate issuance and official Red Hat pass; and 5-segment WhatsApp campaign preview & send respecting opt-outs.
  - `autoSendSafetyProblem` blocks unverified job/pass/refund guarantees and destructive study-mode shell commands (`rm -rf /`, `mkfs`, `dd of=/dev`, etc.); daily LLM draft quotas persist in `desk_quota_usage`; and `/api/admin/messaging/desk/auto-sent` surfaces recent AI-sent replies for review.
  - `cachedClusterResources` coalesces concurrent `cluster/resources` calls per node for 5s (invalidated immediately on VM power/rebuild/launch), `withLeaderLock` prevents duplicate loop runs across replicas, and `/health/detailed` reports RSS memory, outbox queue, active gradings, and all 6 loop heartbeats.
  - DPDP JSON subject data export (`/api/me/data-export` & `/api/admin/students/:userid/data-export`) and audited personal-data anonymisation (`POST /api/admin/students/:userid/anonymize` preserving statutory 8-year tax invoice totals).
- **Multilingual, Offline PWA, Growth & Career UI (`lib/i18n.ts`, `lib/offline-notes.ts`, `public/manifest.webmanifest`, `public/sw.js`, `AdminGrowth.tsx`, `AdminCorporate.tsx`, `AdminPlacements.tsx`, `AdminDesk.tsx`, `MyCourse.tsx`).** Added `EN | हिंदी | मराठी` switcher across public pages, installable PWA + ~2 MB LRU offline Course Notes sync & reader fallback, `/admin/growth`, A4 printable B2B Training Proposals, 1:1 Mock Interview booking + 4-track Q&A bank, Achievements & opt-in Batch Leaderboard, and DPDP export/anonymise controls. Verified: 165/165 backend tests, 38/38 frontend tests, 0 TypeScript/ESLint errors, and Vite production build.

### Later (not in this plan)
- Server-side exam sessions with power lock (README roadmap 5).
- An instructor tier narrower than full admin (ACL on one cohort's pools only).
- LDAP/AD realm sync for students.

---

## 10. Testing

- **Unit (backend):** blueprint validation; VNet id allocation (never reuses a live id, stays ≤ 8 chars); username and slug regexes; the step runner resuming after a failure at each step, against a fake Proxmox client.
- **Integration:** one run against a real or nested Proxmox VE: provision `rhcsa9` for 2 students, check isolation with `agent/exec ping`, rebuild, destroy, confirm no orphan disks, VNets or pools.
- **E2E (Playwright, README roadmap 10):** admin imports students → assigns a blueprint → a student signs in and sees only their lab.

---

## 11. Decisions to confirm

Defaults are what this plan assumes.

| Question | Default |
|---|---|
| Single Proxmox node or cluster? | Single node, SDN Simple zone. VXLAN zone for a cluster. |
| Who runs provisioning? | The admin's own ticket, held in memory, resumable. |
| Linked or full clones? | Linked (seconds per machine, near-zero disk). `full` per blueprint if needed. |
| Internet in labs? | No (`isolated`). `nat` per blueprint. |
| Same IPs for every student? | Yes, 172.25.250.0/24 everywhere; isolation comes from one VNet per lab. |
| Where are students stored? | Proxmox only, realm `pve`. No app-side user table. |
| Labs per student? | One per blueprint (`UNIQUE (username, blueprint_id)`); several blueprints per student allowed. |

### One-time work that stays in Proxmox
- Build the templates: RHEL 9 server, RHEL 9 workstation (GUI optional), and the utility LXC with dnsmasq, chrony, httpd and the BaseOS/AppStream repo copied from the RHEL ISO. Enable cloud-init and `qemu-guest-agent` on the VM templates. Keep them on storage that supports linked clones (LVM-thin, ZFS, Ceph RBD, or qcow2 on a directory).
- RHEL subscriptions or developer licences for those images.
