# Auto-graded exams: design

Written 2026-12-24. **Nothing here is built.** It covers one paper, [RHCSA practice exam 1](papers/rhcsa-practice-1.md), and its [27 checks](papers/rhcsa-practice-1.checks).

## 1. What the student gets

1. Exam setup offers **Rebuild the machines first** (on by default) for a paper that can be graded.
2. They sit the exam as today. When they end it, or time runs out, the debrief says "Restarting your machines and checking your work".
3. The result shows a score out of 300, pass or not (210), and each task with its checks: passed or failed. It never shows the check commands.
4. Past exams and Admin → Exams show the score instead of the student's own marks.

A paper without checks works exactly as it does now.

## 2. How it works

```
exam ends ─▶ attempt is queued ─▶ restart node1 + node2 ─▶ wait for the guest agent
          ─▶ one script per machine through the agent ─▶ save pass/fail per check ─▶ score
```

**Reaching the machines.** Use the QEMU guest agent through Proxmox (`agent/exec`, then `agent/exec-status`). Labs are on isolated networks, so the backend can't use SSH, and students change passwords, which rules out the serial console.

**When it runs.** The backend picks up an attempt when all of these hold:

- it has ended, by the button or by its deadline (this covers a closed laptop)
- its paper has checks, and it hasn't been graded
- it ended less than 30 minutes ago
- it is that student's newest attempt on that lab

The last rule matters: starting a new exam closes the old one, and grading the old one then would restart machines under the new exam. For the same reason, a new exam on a lab that is being graded is refused until grading finishes.

**Steps for one attempt**

1. Start any stopped lab machine. Restart the rest with `status/reboot`, and use `status/reset` if that takes over 2 minutes.
2. Call `agent/ping` until it answers, for up to 5 minutes. Then wait 20 seconds for services.
3. Send each machine one script on stdin to `/bin/bash -s`. Proxmox limits stdin to 64 KiB; this paper needs about 8 KiB for `node1`.
4. Poll `exec-status` until it exits, for up to 10 minutes.
5. Save the results. Leave the machines running so the student can look at what went wrong.

**The script.** The backend builds it from the checks. Each check runs as root in its own `bash` with a 30-second limit, no stdin and its output discarded. It prints `<nonce> <check number> <0 or 1>` per check and `<nonce> END` last. A missing `END` means the script was cut short, so the machine counts as not graded, never as failed.

**Whose fault is a silent machine?** The agent is pinged at the start of the exam and the answer is saved on the attempt.

| At the start | After the restart | Result |
|---|---|---|
| Answered | Answers | Graded |
| Answered | Silent | Zero for that machine: "node2 didn't start again. Check `/etc/fstab` first." |
| Silent | Silent | "Not graded": a template problem, shown to the admin |

**Load.** Grade 5 labs at a time, so a class of 30 finishing together queues. Before grading starts, move that lab's auto-stop to at least 60 minutes ahead, because exam mode only leaves 30 minutes. Measure the real queue in the pilot before changing either number.

**Not the job runner.** `jobs.ts` runs one job at a time and needs an admin's ticket. Grading uses the node's controller token and keeps its state on the attempt row. After a backend restart, a half-finished grading starts again; the checks only read, so repeating them is safe.

## 3. What gets stored

| Table | Column | Use |
|---|---|---|
| `notes` | `checks TEXT` | Admin only. `GET /api/labs/notes` and `/notes/:id` must never return it. |
| `exam_attempts` | `note_id INTEGER REFERENCES notes ON DELETE SET NULL` | Today only the paper's *title* is saved, and it comes from the browser. |
| | `rebuilt BOOLEAN` | Shown as "not from a clean lab" when false. |
| | `agent_ok JSONB` | The ping at the start, per machine. |
| | `grade_state TEXT` | `queued`, `running`, `done`, `error`, or null for no grading |
| | `grade JSONB` | Task, machine, points, label and result per check, copied so later edits don't change old scores. |

On start, the backend confirms the paper is shared with that student's lab instead of trusting the browser.

**API changes**

- `POST /api/labs/exams` takes `noteId` and `rebuild`.
- The attempt lists return the score and results.
- `PUT /api/admin/notes/:id` takes `checks`, and answers 400 with the line number if they don't parse. The paper editor gets a second text box.
- `POST /api/admin/exams/:id/grade` grades again, for an admin only.

**Checks file format**

```
## <task> <machine> <points> <label the student sees>
bash, run as root after the restart; exit 0 = pass
```

`EL_IP_<machine>` holds each machine's address, because every student has a different subnet.

## 4. Preparing the templates

The RHEL family ships with the agent's `exec` switched off, and SELinux confines the agent. Both are changed once in the RHEL template, then labs are created again. The exact commands are in [GRADING-PROOF.md](GRADING-PROOF.md), part A.

`getenforce` still says `Enforcing`: only the agent's own domain is relaxed. Do this only in lab templates.

The `utility` machine must serve `/BaseOS` and `/AppStream` over HTTP and answer NTP. The temporary Rocky templates don't, so tasks 1, 5 and 10 (and 14, where `tuned` isn't installed) can't be solved on them.

## 5. The permission to decide on

Running commands in a guest needs `VM.GuestAgent.Unrestricted` on Proxmox VE 9, or `VM.Monitor` on version 8. The controller token has its role on `/`, so adding the privilege there also gives it **root inside every VM on that host whose agent allows `exec`**, including your roughly 40 real services.

**Recommended:** add the privilege to `ExamLabController`, then give each non-lab VM a deeper, read-only rule. In Proxmox, a role on a deeper path replaces the inherited one:

```bash
pveum acl modify /vms/<id> --users examlab@pve --roles PVEAuditor
```

Use `PVEAuditor` and not `NoAccess`: the autoscaler must still see those VMs, or it could judge a server empty and shut it down. A new service VM needs the same line.

In code, only touch a guest that is tagged `examlab` **and** sits in the pool of the attempt's own lab. Keep the privilege out of `CONTROLLER_PRIVS`, because adding it there would reject every token already in use. Report it as a separate line under setup checks instead: "Exams can't be graded on this server yet".

## 6. Known limits

- **A student is root and could fake a result.** They could replace `bash`, for example. That is acceptable for practice. Don't base a certificate on it without someone watching the exam.
- **The current exam is on RHEL 10; our EX200 starter is RHEL 9.** The paper uses objectives common to both. RHEL 10's Flatpak and systemd timer objectives aren't covered.
- **Not in paper 1:** root password recovery, autofs/NFS and fixing a broken service. They need `utility` to export a share, or a setup script that breaks the machine first.
- **300 points with 210 to pass** copies the commonly reported scoring. Partial credit per check is our choice.

## 7. Tested so far

The checks ran in a throwaway, offline Ubuntu container, with stand-ins for the RHEL tools it lacks (`dnf`, `vgs`, `lvs`, `findmnt`, `swapon`, `chronyc`, `tuned-adm`, `crontab`, `systemctl`, `getenforce`, `ssh`):

| State | Result |
|---|---|
| Nothing done | 0 of 27 pass |
| Everything done | 27 of 27 pass |
| Common mistakes | 26 of 27 fail; the one that passed was meant to |

This caught a real mistake in the time-source check, now fixed. It shows the logic is right, not that the real RHEL commands behave the same. **Nothing has run on RHEL or through Proxmox.**

## 8. Build order

Steps 1 and 2 are done by hand with [GRADING-PROOF.md](GRADING-PROOF.md).

Each step is useful alone, and step 1 can stop the project cheaply.

1. **Prove the agent works.** Prepare one template, and run a script through `agent/exec` on one throwaway lab. Confirm it can read `/etc/shadow` and run `lvs`, `firewall-cmd` and `runuser` with SELinux enforcing.
2. **Prove the checks.** On that lab, a clean machine must score 0. Solve the paper by hand, restart, and it must score 300.
3. **Backend:** columns, checks parser, script builder, grading loop. One test file covers the parser, the script's output including a missing `END`, and the rule for which attempts are graded.
4. **Student screens:** rebuild at the start, the result, past scores.
5. **Admin screens:** the checks box, scores in Exams, Grade again, the setup check.
6. **Pilot** with 3 to 5 students. Compare every score with your own marking before the whole class uses it.

For every later paper, repeat step 2. A check that passes on a clean machine gives away free points.

## 9. Sources

- [Proxmox VE API](https://pve.proxmox.com/pve-docs/api-viewer/): `agent/exec` limits and privileges (version 9)
- [Proxmox VE user management](https://pve.proxmox.com/wiki/User_Management): deeper permissions replace inherited ones
- [Proxmox patch series](https://lore.proxmox.com/all/c47cc125-a8d1-4458-9f28-c9bd99742c8e@proxmox.com/): `VM.Monitor` replaced in version 9
- [Red Hat bug 1885341](https://bugzilla.redhat.com/show_bug.cgi?id=1885341) and [2093355](https://bugzilla.redhat.com/show_bug.cgi?id=2093355): agent `exec` off by default, and SELinux confinement
- [Red Hat EX200](https://www.redhat.com/en/services/training/ex200-red-hat-certified-system-administrator-rhcsa-exam): current objectives, RHEL 10
