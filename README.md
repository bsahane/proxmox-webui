# Exam Lab: RHCSA / RHCE practice labs on Proxmox VE

A student-facing web app that recreates the lab and exam environment Red Hat Learning provides, running on your own Proxmox VE host.

- **Lab page** (modelled on the Red Hat Online Learning "Lab Environment" page): each student sees only their own machines, with Start / Shut down, Reboot, Reset (power-cycle), Power off, **Rebuild** (roll back to the `initial` snapshot), a console button, and a lab-wide **auto-stop** timer (15 minutes at a time).
- **Exam mode**: a timed practice exam. Pick a time limit (2:00–4:00 presets or any length), and one screen gives you the countdown, a tab per machine, and that machine's console and power controls. Consoles stay connected while you switch tabs. The question paper sits beside the console with a Done and Review mark on every task, and each attempt is saved so students can compare runs and instructors can see who is sitting one.
- **Console window**: Proxmox's own noVNC (VMs) or xterm.js (containers), proxied same-origin, with power controls in the title bar.

Students never see or need the Proxmox UI. Proxmox stays the source of truth for permissions, consoles and snapshots. See [PRODUCT.md](PRODUCT.md) for the product brief.

---

## How it works

```
Browser ──HTTPS──▶ nginx ─┬─ /                     ─▶ frontend (React SPA, static)
                          ├─ /api/autostop/*       ─▶ backend  (Express + node-cron) ─▶ PostgreSQL
                          ├─ /api/settings/*       ─▶ backend  (Admin page, first-run setup)
                          ├─ /api2/* /novnc/* …    ─▶ Proxmox VE API      (student's own ticket)
                          └─ /__console__?…        ─▶ Proxmox console page (noVNC / xterm.js)

nginx asks the backend (auth_request) which Proxmox host to use on every Proxmox request,
so changing it on the Admin page takes effect at once, with no restart.
backend scheduler ── every minute ──▶ Proxmox API (auto-stop token) ── shutdown when a timer expires
```

| Piece | Where | What it does |
|---|---|---|
| Frontend | `frontend/src` | React + Vite + Tailwind. Pages: `Login` (plus first-run setup), `Dashboard` (lab page), `Exam`, `Console`, `Admin`. Shared machine controls in `components/machine.tsx`, data hooks in `lib/lab.ts`, Proxmox client in `services/proxmox-api.ts`. |
| Backend | `backend/src` | `/api/autostop` routes (schedule, list, cancel), `/api/settings` (admin settings) and the scheduler. Every request is authorised by asking Proxmox whether the caller's ticket has `VM.PowerMgmt` / `VM.Audit` on that VM. |
| Database | `backend/database/init.sql` | `autostop_schedules` (one *pending* row per VM, history kept 7 days) and `app_settings` (one row: host, port, token, snapshot; created on boot). |
| nginx | `nginx/nginx.conf.template` | TLS, reverse proxy, WebSocket upgrade for consoles. |
| Certificates | `certbot/`, `mkcert/` | `selfsigned`, `mkcert` or `letsencrypt` via `CERT_METHOD`. |

**Sign-in:** the browser posts to Proxmox `/access/ticket` (two-factor TOTP supported) and stores the ticket as the `PVEAuthCookie` cookie on this origin. The console iframe and the auto-stop backend both authenticate with it. Tickets are renewed every 15 minutes, so exams longer than Proxmox's 2-hour ticket lifetime don't drop.

**Auto-stop:** starting a machine sets a 2-hour timer unless the lab already has one, in which case it joins the lab's deadline. Starting exam mode pushes the timer to the exam length plus 30 minutes. When it expires, the backend sends a graceful shutdown that becomes a hard stop after 2 minutes.

---

## Prepare Proxmox (once per class)

Run these on a Proxmox node. Swap in your own names, IDs and template.

```bash
# 1. Role for students: see, console, power and roll back their own machines
pveum role add LabStudent --privs "VM.Audit,VM.Console,VM.PowerMgmt,VM.Snapshot.Rollback"

# 2. One pool + one user per student
pveum pool add student1 --comment "Student 1 lab"
pveum user add student1@pve --password 'choose-a-password'
pveum acl modify /pool/student1 --users student1@pve --roles LabStudent

# 3. Clone the lab machines into the pool from your RHEL templates
qm clone 9000 1101 --name servera     --pool student1 --full
qm clone 9000 1102 --name serverb     --pool student1 --full
qm clone 9001 1103 --name workstation --pool student1 --full

# 4. The clean state that "Rebuild" returns to (name is set on the Admin page; default "initial")
for id in 1101 1102 1103; do qm snapshot $id initial; done

# 5. API token for the auto-stop scheduler
pveum user add autostop@pve
pveum acl modify /vms --users autostop@pve --roles PVEVMUser
pveum user token add autostop@pve scheduler --privsep 0
#   → paste "autostop@pve!scheduler=<secret>" on the Admin page (Auto-stop API token)
```

Students sign in with the **Proxmox VE** realm (`student1` plus their password). Accounts with root or a broad role see every pool, grouped by pool on the lab page.

---

## Deploy

Requirements: Docker 20.10+ with Compose v2, and network access from this host to Proxmox on port 8006.

```bash
cp .env.example .env      # set POSTGRES_PASSWORD, CERT_METHOD, DOMAIN_NAME
./deploy.sh               # builds images, creates the certificate, starts everything, runs health checks
```

Then open `https://<DOMAIN_NAME>`. On first launch the sign-in page asks for the Proxmox server
(for example `192.168.1.208`, port `8006`) and a Proxmox administrator login such as `root@pam`. The backend signs in
to that server and checks the account has `Sys.Modify` on `/` before saving anything.

### Admin page

Any Proxmox user with `Sys.Modify` on `/` (root, or `Administrator` on `/`) sees an **Admin** tab with:

- **Proxmox server**: switch host or port. You must sign in as an admin on the *new* server, so a typo can't lock everyone out. Everyone signs in again afterwards.
- **Auto-stop API token**: checked against Proxmox before it's saved; the secret is never sent back to the browser.
- **Rebuild snapshot**: the snapshot name **Rebuild** rolls back to.

Settings live in PostgreSQL and win over the env values below, which are only starting values.
If the Proxmox server moves and nobody can sign in, clear the saved host and set it again on the sign-in page:
`./db-shell.sh` → `UPDATE app_settings SET value = value - 'host';` → `./restart.sh`.

| Variable | Required | Meaning |
|---|---|---|
| `PROXMOX_HOST` / `PROXMOX_PORT` | no / `8006` | Starting Proxmox host; empty means "set it on the sign-in page" |
| `PROXMOX_API_TOKEN` | no | Starting auto-stop token (`user@realm!tokenid=secret`); empty switches auto-stop off |
| `LAB_SNAPSHOT` | `initial` | Starting snapshot name for **Rebuild** |
| `POSTGRES_PASSWORD` | yes | Database password |
| `CERT_METHOD` | `selfsigned` | `selfsigned`, `mkcert` (trusted on your machine) or `letsencrypt` (public domain only) |
| `DOMAIN_NAME`, `ADDITIONAL_DOMAINS`, `LETSENCRYPT_EMAIL` | | Certificate names |
| `OPENWA_API_KEY` / `OPENWA_URL` | no | Starting key and address of the WhatsApp gateway; an empty key keeps WhatsApp off |
| `APP_PORT` / `APP_HTTP_PORT` | `443` / `80` | Published ports |

### Updates and WhatsApp

- **Updates** (`/admin/updates`): publish announcements and articles in Markdown to everyone, to cohorts or to single students. Students see them under the bell.
- **WhatsApp** (`/admin/whatsapp`, admins only): send messages to students from one or more linked numbers through [OpenWA](https://github.com/rmyndharis/OpenWA), a gateway you host yourself.

To switch WhatsApp on:

1. Set `OPENWA_API_KEY` in `.env` (32 or more characters, for example from `openssl rand -hex 32`).
2. Run `docker compose --profile whatsapp up -d`. This downloads the OpenWA image and restarts the backend with the key.
3. Open **Admin → WhatsApp**, choose **Add number** and scan the QR code. Repeat for each number.
4. Add students' numbers under **Admin → Students**, one by one or as the fifth CSV column. Students can also add their own under Updates, and stop messages there.

OpenWA is an unofficial WhatsApp client, and WhatsApp can restrict or ban numbers that use one. Use a spare number, and message only students who agreed to it. Each number needs a browser inside the container, so raise `OPENWA_MEM_LIMIT` (default `2g`) if you link several.

Each number has its own switches on that page: **Switched on** (off = this app neither sends from it nor reads it; it stays linked), **Collect chats on the Desk**, **Draft replies with AI**, and **Send AI replies automatically**.

**Desk** (`/admin/desk`, admins only) collects one-to-one chats from the numbers you put on it and drafts a reply to each enquiry with AI. Nothing is sent until an admin presses Send, unless you turn on automatic sending for that number (below). To use it, tick **Collect chats on the Desk** for a number kept for enquiries, write your class details (drafts use only those), and set up an AI provider: Anthropic, OpenAI, Google Gemini, OpenRouter, or any OpenAI-compatible server such as Ollama. Each provider keeps its own key and default model; one is in use at a time. You can also pick a different model for each type of question (fees and dates, course advice, complaints and special requests, current students); sorting questions costs one extra short request per draft. Anthropic is called at its own address unless you enter another one for a proxy or gateway that offers the Claude API; a new address needs its key entered again. Keep in mind:

- **Send AI replies automatically** is off by default. When on, a reply goes out by itself only if the AI finds nothing to check, every number and link in it appears in your class details, and the question is under an hour old and newer than the switch. Everything else waits on the Desk with the reason. Once anyone answers a chat by hand (from the Desk, the phone, or a WhatsApp message sent from this app), the AI only drafts there until an admin presses **Let AI answer again**. One person gets at most 10 automatic replies in 24 hours. They show as "Sent by AI" and appear in the audit log. The AI can still misread a question, so check these chats now and then.
- **Course help for students** (off by default) lets the AI answer a saved student's questions about the course subject, within the courses and rules you write. Choose whether it only drafts them or also sends them, on numbers that send automatically. Answers that mention fees, seats or promises are held to your class details, and unknown links always wait for you. The answers come from the AI's own knowledge and can be wrong. The desk doesn't know when a student is sitting an exam here, so turn it off during one.
- Drafts are billed to that key, up to 200 a day and 20 per chat.
- The conversation and your class details are sent to the provider you pick. Claude Opus 5.6 needs an account with 30-day data retention.
- Chats are erased from this app after 90 quiet days.

### Certificates

- **`selfsigned`** (default): works anywhere; browsers warn once, then you continue past it.
- **`mkcert`**: no warnings on machines that trust your local CA. Install mkcert on the host (`brew install mkcert`, then `mkcert -install`) and set `CERT_METHOD=mkcert`. To skip installing mkcert, run `docker compose --profile setup run --rm mkcert-setup`. It creates a CA in a container and exports it to `ca-export/mkcert-ca.pem` so you can import it into each student machine's trust store.
- **`letsencrypt`**: publicly trusted. It needs a public DNS name pointing at this host with port 80 reachable, and doesn't work for `localhost` or private IPs.

After changing the method, run `./deploy.sh` again.

Day-to-day: `./start.sh`, `./stop.sh`, `./restart.sh`, `./status.sh`, `./logs.sh [service]`, `./rebuild.sh`, `./db-shell.sh`.

---

## Develop locally

```bash
# frontend: Vite proxies /api2, /__console__ and /api the same way nginx does
cd frontend && npm install
PROXMOX_URL=https://your-proxmox:8006 BACKEND_URL=http://localhost:3000 npm run dev   # → http://localhost:5173

# backend (needs PostgreSQL)
cd backend && npm install
POSTGRES_PASSWORD=… npm run dev    # host, token and snapshot are set in the app
```

Checks: `npm run type-check`, `npm run lint` and `npm run build` in `frontend/`; `npx tsc --noEmit` in `backend/`.

---

## Security notes

- The app adds no permissions of its own. Students see and act on exactly what their Proxmox ACLs allow.
- Settings changes require `Sys.Modify` on `/`, checked against Proxmox with the caller's ticket. Before the first setup, anyone who can reach the app can run setup, but only with an admin login on the server they name. Set `PROXMOX_HOST` in `.env` if the app is reachable by others before you finish setup.
- The auto-stop token is stored in PostgreSQL in plain text, as it was in `.env`.
- Auto-stop endpoints check `VM.PowerMgmt` (write) or `VM.Audit` (read) against Proxmox for the caller's ticket. Node names are validated before they reach a URL.
- The OpenWA key stays on the server and is stored encrypted. OpenWA publishes no port. Changes to students' numbers are in the audit log, without the number itself.
- No CORS: everything is same-origin through nginx. Rate limiting is per client IP (`trust proxy` is set for nginx).
- The Proxmox ticket lives in `localStorage` and a JS-readable cookie, as the Proxmox UI itself does. See the roadmap item on HttpOnly sessions.
- nginx talks to Proxmox with `proxy_ssl_verify off` (Proxmox ships a self-signed certificate). Pin the Proxmox CA if it sits on an untrusted network.

---

## Roadmap: suggested improvements

Ordered by how much closer each one gets you to the real Red Hat environment. Items 1–3 and 6 are planned in detail in [docs/ADMIN-PLAN.md](docs/ADMIN-PLAN.md). Student access (expiry warnings, activity, course paths, instructor role) is planned in [docs/ACCESS-PLAN.md](docs/ACCESS-PLAN.md), based on how Red Hat's labs handle it.

1. **Instructor provisioning screen.** Create a student (user, pool, ACL), clone a lab blueprint, take the `initial` snapshots, and reset or delete a whole class, all from the UI instead of the CLI steps above.
2. **Lab blueprints that mirror the classroom layout.** A YAML file per course describing machines (`servera`, `serverb`, `workstation`, plus a `classroom`/utility server that hosts BaseOS/AppStream repos, DNS and NTP), so labs match what RHCSA/RHCE tasks expect.
3. **Isolated, offline networks per student.** A Proxmox SDN VNet per pool, with no internet and only the content server reachable, like the real exam. This also stops students reaching each other's machines.
4. **Graded practice exams.** Task sheets per objective, and an Ansible or SSH grader that runs when the timer ends and reports pass/fail per task.
5. **Server-side exam sessions.** Keep the timer in the backend, optionally rebuild every machine from `initial` when an exam starts, and lock power actions when time is up.
6. **Auto-destroy (like ROL).** *Done (Phase 5):* labs take an end date (machines stop, deletion offered after a grace week) and an "Idle for 14+ days" filter finds labs to reclaim.
7. **Console extras.** Send Ctrl+Alt+Del, a keyboard-layout picker, and a "type this text" helper for long commands.
8. **HttpOnly sessions.** Have the backend proxy `/access/ticket` and keep the ticket in an HttpOnly, SameSite=Strict cookie.
9. **Audit log.** *Admin actions done (Phase 5, Admin → Audit).* Still open: student power actions and rebuilds, which go straight to Proxmox (its task log has them).
10. **Tests.** Unit tests for the auto-stop permission check, and a Playwright run of sign-in → start → console → exam against a mocked Proxmox API.
