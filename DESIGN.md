---
name: Exam Lab
description: RHCSA and RHCE practice lab and timed exam desk over Proxmox VE
colors:
  canvas: "oklch(0.142 0.008 250)"
  surface: "oklch(0.182 0.01 250)"
  surface-2: "oklch(0.228 0.012 250)"
  line: "oklch(0.32 0.014 250)"
  field-line: "oklch(0.5 0.015 250)"
  ink: "oklch(0.955 0.006 250)"
  ink-2: "oklch(0.75 0.014 250)"
  accent: "oklch(0.545 0.205 27)"
  accent-hover: "oklch(0.495 0.19 27)"
  accent-soft: "oklch(0.25 0.07 27)"
  accent-ink: "oklch(0.73 0.15 27)"
  on-accent: "oklch(0.985 0.004 27)"
  ok: "oklch(0.76 0.16 155)"
  warn: "oklch(0.8 0.15 75)"
  warn-ink: "oklch(0.83 0.14 75)"
  warn-soft: "oklch(0.26 0.055 72)"
  danger: "oklch(0.72 0.16 20)"
  danger-fill: "oklch(0.5 0.185 18)"
  danger-hover: "oklch(0.45 0.17 18)"
  danger-soft: "oklch(0.245 0.065 20)"
  on-danger: "oklch(0.985 0.004 20)"
  idle: "oklch(0.56 0.015 250)"
  night: "oklch(0.118 0.007 250)"
  night-2: "oklch(0.162 0.009 250)"
  night-3: "oklch(0.215 0.012 250)"
  night-line: "oklch(0.3 0.014 250)"
  night-ink: "oklch(0.96 0.006 250)"
  night-ink-2: "oklch(0.755 0.014 250)"
  night-accent: "oklch(0.66 0.205 27)"
typography:
  display:
    fontFamily: "Red Hat Display, Red Hat Text, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 750
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Red Hat Text, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
  mono:
    fontFamily: "Red Hat Mono, ui-monospace, monospace"
    fontSize: "0.8125rem"
    fontWeight: 500
    fontFeature: "tnum"
rounded:
  md: "0.1875rem"
  lg: "0.25rem"
  control: "0.1875rem"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "1rem"
  lg: "1.5rem"
  xl: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.control}"
    height: "2.25rem"
    padding: "0 1rem"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "2.25rem"
    padding: "0 1rem"
  button-danger:
    backgroundColor: "{colors.danger-fill}"
    textColor: "{colors.on-danger}"
    rounded: "{rounded.control}"
    height: "2.25rem"
    padding: "0 1rem"
---

# Design System: Exam Lab

## Overview

**Creative North Star: "Cyberdyne Defense Desk"**

Exam Lab is an **Operate** surface: students sit for 3–4 hours on the Lab page and in timed Exam Mode beside pure-black noVNC and xterm.js VM consoles, while instructors manage cohorts, nodes, blueprints, and live exams from dense operational tables. The default **SkyNet** visual system draws directly from *The Terminator*'s Cyberdyne Systems / SAC-NORAD automated defense console lineage: cold ballistic obsidian and anodized titanium surfaces, T-800 infrared optical crimson for primary actions and active telemetry, machined 3–4 px corners, and a faint Cartesian coordinate lattice behind the canvas.

The visual world lends four things only: typography, palette, density, and one signature move. Layout, navigation, and controls remain standard, immediately legible web primitives — never a novelty terminal costume, glassmorphism, or decorative gradient text. Every colour, radius, shadow, and backdrop is a CSS custom property on `html[data-theme]` in `frontend/src/styles/index.css`, applied synchronously before first paint in `frontend/index.html` alongside `color-scheme` so native browser inputs and scrollbars never flash.

**Key Characteristics:**
- **Zero-Glare Console Adjacency:** Dark obsidian-titanium surfaces in SkyNet sit beside `#000000` VM viewports for multi-hour sessions without bright border glare.
- **Optical Crimson Precision:** Primary actions, active tab rails, and focus indicators use Cyberdyne optical crimson, while inline links use a gamut-safe lighter crimson ink (`--accent-ink`) for ≥ 7:1 readability on dark surfaces.
- **Contrast-Separated Destructive Semantics:** Destructive text/icons (`--danger`) and destructive solid button fills (`--danger-fill` + `--on-danger`) are decoupled so both inline error alerts and confirmation buttons exceed 5:1 WCAG AA contrast in dark and light themes.
- **Switchable Multi-Theme Token Architecture:** Four complete token sets (**SkyNet**, **Cyberpunk**, **Aesthetic**, **Classic**) swap via `html[data-theme]` (`localStorage['examlab-theme']` or `?theme=<id>`) with zero component hard-coding.

## Themes

| Theme | Ground | Actions | Chrome accent | Shape | Headings | Signature |
|---|---|---|---|---|---|---|
| **SkyNet** (default) | Ballistic obsidian & anodized titanium, dark throughout | T-800 optical crimson, crisp white text | Optical infrared crimson | Machined 3/4 px radii | Red Hat Display 750, `-0.02em` | Cyberdyne geometric triad optical core mark, crimson masthead trace, and a faint 32 px SAC-NORAD Cartesian coordinate lattice |
| **Cyberpunk** | Black-teal night city, dark throughout | Acid yellow, near-black text | Cyan (also inline links) | Cut bottom-right corner (`corner-shape: bevel`; plain 2 px radii where unsupported) | Red Hat Display 800, `0` | One-pixel cyan/magenta split on `h1`, yellow masthead line, faint scanlines and 45° light shafts; magenta danger, orange warnings, no glows |
| **Aesthetic** | Blush-lilac, light | Violet | Soft pink on plum chrome | Pill buttons, 10/16 px radii | Red Hat Display 750, `-0.025em` | Two soft corner colour washes and a violet-to-pink chip behind the terminal mark |
| **Classic** | Cool neutral, light | Ink blue | Blue on near-black chrome | 6/8 px radii | Red Hat Text 600, `-0.015em` | Clean Red Hat Learning lab sheet |

### Adding a theme

1. Add a `[data-theme='<id>']` block in `frontend/src/styles/index.css` defining every surface, ink, accent, state, night-chrome, shape, shadow, and backdrop token, plus `color-scheme`. Verify body/alert contrast ≥ 4.5:1 and `--field-line` control borders ≥ 3:1.
2. Add the theme metadata and three-colour swatch to `THEMES` in `frontend/src/lib/theme.ts` (and add it to `isDark` there if dark).
3. Add the theme ID to the pre-paint allowlist regex in `frontend/index.html` (and to the dark regex below it if dark).

## Colors

Cold tungsten-tinted obsidian neutrals paired with T-800 optical crimson actions and high-visibility phosphor telemetry states (all sRGB in-gamut OKLCH).

### Primary
- **Optical Crimson** (`--accent`): Primary CTAs (`Sign in`, `Console`, `Launch lab`, `Start exam`, `Save`), active selection badges, and focus rings.
- **Tempered Crimson** (`--accent-hover`): Pressed and hover state for primary buttons (≥ 6.4:1 with `--on-accent`).
- **Infrared Wash** (`--accent-soft`): Selected table rows, active filter chips, and input focus halos.
- **Optical Link Ink** (`--accent-ink`): Inline links and active counts on dark surfaces (≥ 7.3:1 against `--surface`).

### Neutral
- **Ballistic Obsidian** (`--canvas`): Root viewport canvas behind panels.
- **Anodized Titanium** (`--surface`): Cards, tables, modals, and form fields.
- **Machined Gunmetal** (`--surface-2`): Table headers, code blocks, and subtle hover wells.
- **Etched Steel & Control Steel** (`--line`, `--field-line`): Structural dividers (`--line`) and ≥ 3.1:1 WCAG 1.4.11 form/secondary button borders (`--field-line`).
- **Phosphor White & Tempered Alloy** (`--ink`, `--ink-2`): Primary copy (~16.7:1) and secondary metadata (~8.2:1).
- **Command Bunker Chrome** (`--night`, `--night-2`, `--night-3`, `--night-line`): Masthead, Exam Mode shell, and Console window header, always enforcing `color-scheme: dark`.

### Semantic States
- **Telemetry Emerald** (`--ok`): Running machines, online nodes, and completed steps.
- **NORAD Tactical Amber** (`--warn`, `--warn-ink`, `--warn-soft`): Transitional states (`Waking…`, `Provisioning…`, `Draining`) and low-points warnings.
- **Hazard Oxide** (`--danger`, `--danger-fill`, `--danger-soft`, `--on-danger`): Failed states, destructive confirmations, and 0-point shutdowns.

**The Signal-Only Accent Rule.** Optical crimson (`--accent` / `--night-accent`) marks only primary actions, active navigation, current selection, and keyboard focus — never decorative backgrounds or inactive chrome.

**The Dual-Token Danger Rule.** Use `text-danger` on `bg-surface` or `bg-danger-soft` for alerts and inline errors, and `bg-danger-fill text-on-danger` for destructive confirmation buttons so dark-mode contrast never drops below 5:1.

## Typography

**Display, Body & Data Fonts:** Self-hosted variable `Red Hat Display` (headings and wordmark), `Red Hat Text` (UI controls and prose), and `Red Hat Mono` (IPs, VMIDs, timers, points, and CLI snippets, all under SIL OFL).

### Hierarchy
- **Page Headline (`h1`)** (`750` in SkyNet/Aesthetic, `800` in Cyberpunk, `600` in Classic, `1.5rem` / `24px`, `-0.02em` tracking (`0` in Cyberpunk), `text-wrap: balance`): Screen title.
- **Section Title (`h2`)** (`600`, `1rem–1.125rem`, `1.35` line-height): Card, roster, and modal headings.
- **UI Body** (`400`, `0.9375rem` / `15px`, `1.5` line-height, `65ch` max prose measure): Descriptions, instructions, and table cells.
- **Table Column Header** (`500`, `0.75rem` / `12px`, uppercase, `0.05em` tracking, `--ink-2`): Scannable column labels.
- **Monospace Data (`.data`)** (`400–500`, `0.75rem–0.875rem`, `font-variant-numeric: tabular-nums`): IPv4/CIDR blocks, hostnames, VMIDs, countdown clocks, and point balances so live counters never jitter horizontally.

## Layout

- **App container:** Masthead, Lab, Updates and Admin share `max-w-7xl` (`80rem`), centered with `16px` mobile / `24px` desktop padding (`px-4 sm:px-6`).
- **Lab page:** machines first, in one panel per lab (course name, network, papers and that lab's own Start all / Shut down all), beside a `20rem` sticky column for the exam, points, auto-stop and updates. Under `lg` that column drops below the machines, unless something in it can't wait (points nearly gone, auto-stop within 15 minutes, an exam running).
- **Admin workspace:** an `11.5rem` sticky sidebar grouped by task (Class, Build, Messages, System) under the night masthead (`48px` / `h-12`); below `lg` it becomes one full-width menu button. The page's `h1` is the section name. `24px` (`space-y-6`) between panels. Pages and quick jump read the same list, `frontend/src/lib/admin-nav.ts`.
- **Exam Setup:** Focused `max-w-2xl` briefing column inside `.night` chrome; **Exam Running & Console:** Full dynamic viewport (`h-dvh flex-col`) dedicating maximum pixels to the black VM viewport (`flex-1 bg-black`).

## Elevation & Depth

Panels sit on tonal layering plus restrained structural shadows (`--shadow-panel`, `--shadow-pop`). In SkyNet, panels and popovers carry an `inset 0 1px 0 oklch(1 0 0 / 0.04)` top-edge metallic bevel paired with deep ambient drop shadows, and every modal/dialog carries an explicit `1px` `--line` or `--night-line` border so dark surfaces separate crisply from `--scrim`.

## Shapes

- **SkyNet:** Machined precision corners — `3px` (`--r-md`, `--r-control`) on buttons, inputs, filter chips, and tab indicators; `4px` (`--r-lg`) on panels and dialogs.
- **Cyberpunk:** One cut corner, bottom right: `7px` inputs, `8px` controls, `16px` panels; the other corners stay `2px`.
- **Classic:** Standard software radii — `6px` controls and `8px` panels.
- **Aesthetic:** Soft rounded — `9999px` pill controls, `10px` inputs, and `16px` panels.
- Status dots (`StatusDot`) and linear capacity meters remain circular/rounded across all themes so shape reinforces semantic role.

## Components

- **Buttons (`Button`):** Six variants (`primary`, `secondary`, `ghost`, `danger`, `night`, `night-ghost`, `night-active`) and four heights (`sm` `32px`, `md` `36px`, `lg` `44px`, `icon` `32×32px`), expanding to `40px` minimum touch targets on coarse pointers in the Console toolbar and providing subtle `0.98` tactile press feedback when `prefers-reduced-motion` is `no-preference`.
- **Form Fields (`.field`) & 6-Slot Single-Input OTP:** `1px` `--field-line` border on `--surface`, transitioning in `150ms` to `--accent` border with a `3px` `--accent-soft` focus ring. Password fields include an inline visibility toggle, and two-factor codes use a single `autocomplete="one-time-code"` input overlaid on six machined visual digit slots.
- **Sliding Tab Rails (`.tab-rail`) & Segmented Controls (`SegmentedControl`):** Navigation bars (Masthead, Exam machine tabs) glide their active underline via CSS Anchor Positioning (`anchor-name` / `position-anchor` with static fallback) and fade overflowing horizontal scroll edges via scroll-driven masks (`.scroll-fade-x`). Mutually exclusive option sets use `SegmentedControl` with a smooth sliding selection pill.
- **Rolling Tabular Telemetry (`RollingDigits`):** Monospace counters (live student points, Auto-stop stepper duration, and Exam countdown clock) animate only the character columns that change (`160ms` vertical slot roll) while preserving atomic screen-reader announcements and `tabular-nums` alignment.
- **Level bars (`Meter`):** `6px` tracks for memory, CPU, points and progress, always beside the number they draw. Neutral (`ink-2`) by default, `warn` above 85% and `danger` above 95% (`loadTone`). Never the accent: that colour means "act here" or "selected".
- **Task tracker:** in a running exam, each numbered heading of the question paper gets **Done** and **Review** toggles, and a strip of numbered chips above the paper shows progress and jumps to a task. State is an icon as well as a colour. The marks are the student's own, never called a grade.
- **Feedback (`components/ui/feedback.tsx`):** `Loading`, `Alert`, `Section` and `Modal`. When a refresh fails but data is already on screen, keep the data and say how old it is; only a failed first load replaces the page.
- **Filter Chips:** Use `rounded-control` so SkyNet renders crisp tactical tags while Aesthetic renders pills; active state combines `border-accent` and `bg-accent-soft`.
- **CopyBadge (`CopyBadge`) & Non-Blocking Toasts (`ToastViewport`):** Monospace one-click IP/CIDR pill in Lab rows, Exam Mode machine toolbars, and Console headers with LAN-HTTP clipboard fallback, animated `Check` confirmation, and non-blocking bottom-right toast + ARIA live-region announcement.
- **Destructive Confirmations (`ConfirmDialog` & `HoldToConfirmButton`):** Pairing a leading `AlertTriangle` badge, plain-language explanation of what data will be lost, and either a `danger` button or a `900ms` press-and-hold (`HoldToConfirmButton`, operable by pointer or keyboard `Space`/`Enter`) for irreversible operations (`Rebuild` from snapshot, `Delete` labs).
- **Quick Actions Command Palette (`CommandPalette`):** `⌘K` / `Ctrl+K` modal palette for jumping between machines, switching active Exam Mode consoles (`Alt+1–9`), opening VM consoles, copying machine IPs, navigating Admin sections, and switching themes. Admins can also find any student or lab by name; those appear only once something is typed. `?` lists every shortcut.
- **Modals (`Modal`):** Radix Dialog with `--scrim` fade, `200ms` cubic-bezier rise (`scale(0.97)`), `border-line` framing, focus trap, and a dedicated top-right `Close` button; dropdown menus (`Menu.Content`) scale from `0.96` anchored to `--radix-dropdown-menu-content-transform-origin`.
- **Brand Emblem (`BrandMark`):** Renders the Cyberdyne geometric triad & T-800 optical reticle aperture in SkyNet and the terminal prompt icon in every other theme.

## Do's and Don'ts

### Do:
- **Do** use semantic CSS tokens (`bg-surface`, `border-field-line`, `text-accent-ink`, `rounded-control`) for every component so every theme works without per-component overrides.
- **Do** pair every status colour with a word or icon (`Running`, `Waking…`, `Failed`, `AlertTriangle`) so status is never conveyed by colour alone.
- **Do** route every destructive action (`Power off`, `Reset`, `Rebuild`, `Shut down all`, `Delete`) through `ConfirmDialog` stating plainly what will be lost.
- **Do** apply `.data` (`Red Hat Mono` + `tabular-nums`) to every IP, VMID, countdown, byte counter, and point balance. Durations and dates inside a sentence stay in the text face.
- **Do** offer actions on many machines only for labs. An admin's list also holds the server's other guests.
- **Do** keep transitions between `150ms` and `250ms` on state changes only, honoring `prefers-reduced-motion: reduce`.

### Don't:
- **Don't** hard-code hex/Tailwind palette colours or `rounded-full` on interactive buttons and filter chips (reserve `rounded-full` for status dots and thin meter tracks).
- **Don't** use gradient text, backdrop-blur glassmorphism, or decorative glowing neon box-shadows.
- **Don't** render dark subtrees (`.night`) without `color-scheme: dark` and explicit `accent-color` / `caret-color` resets, so native inputs never leak light-mode browser controls onto dark chrome.
