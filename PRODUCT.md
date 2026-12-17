# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Students preparing for RHCSA (EX200) and RHCE (EX294).** Each has their own Proxmox VE account and a resource pool holding their lab machines (for example `servera`, `serverb`, `workstation`). They sit at a desk for hours, mostly inside VM consoles, and need to start, reset, rebuild and reach those machines without learning Proxmox.
- **Instructors / lab admins** (root or a broad role). They see every pool and use the same screens to check on or rescue a student's lab. Provisioning still happens in Proxmox itself.

## Product Purpose

Recreate the lab experience Red Hat Learning gives its students, on hardware the school or learner owns: a lab page in the spirit of Red Hat Online Learning (machine list, per-machine power actions, a lab auto-stop timer) and an exam mode that mirrors the exam desk (a countdown, one console at a time, switching between machines). Success: a student practises a full timed exam without touching the Proxmox UI, and a forgotten lab shuts itself down.

## Positioning

A thin, student-safe front end over Proxmox VE that copies the shape of the Red Hat lab and exam environment. Proxmox remains the source of truth for permissions, consoles and snapshots; this app adds the student workflow, the auto-stop scheduler and exam mode.

## Operating Context

- Students reach the app over HTTPS through nginx, which also proxies the Proxmox API and the noVNC / xterm.js console.
- Each student pool has an `initial` snapshot per machine (configurable via `LAB_SNAPSHOT`); **Rebuild** rolls back to it.
- **Reset** is a hard power-cycle (Proxmox `status/reset`); **Rebuild** is a snapshot rollback. They are separate, confirmed actions.
- Auto-stop runs server-side with a Proxmox API token so labs stop even when no browser is open.

## Capabilities and Constraints

- Visibility is whatever Proxmox ACLs allow (`/cluster/resources`); the app never widens it. Auto-stop requests are checked against the caller's own ticket (`VM.PowerMgmt`).
- Proxmox tickets last 2 h; the UI renews every 15 min so multi-hour exams don't drop.
- The exam timer is client-side practice only; it never stops or locks machines.
- Undecided: automated grading of exam tasks, instructor provisioning UI, per-student isolated networks.

## Brand Commitments

- Product name in the UI: **Exam Lab** (`APP_NAME` in `frontend/src/lib/utils.ts`).
- Uses Red Hat's open-source typefaces (Red Hat Text / Mono, SIL OFL). No Red Hat logos or trademarks; this is an independent practice tool.

## Product Principles

1. Students should never need the Proxmox UI to run a lab.
2. Anything that loses work (Power off, Reset, Rebuild, Shut down all) asks first and says what will be lost.
3. Mirror the real exam's shape, not its branding.
4. Proxmox is the source of truth; the app adds no permission model of its own.

## Accessibility & Inclusion

Keyboard-operable throughout (tabs support arrow keys, dialogs trap focus), visible focus rings, status never conveyed by colour alone, and `prefers-reduced-motion` respected.
