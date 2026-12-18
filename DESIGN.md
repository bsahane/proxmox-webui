# Design

Exam Lab is an **Operate** surface: students spend hours on the Lab page and in exam mode beside black VM consoles, and admins run a class from dense tables. The look supplies type, colour, density and one signature move. Layout, navigation and controls stay standard web components.

## Themes

Everything visual is a token in `frontend/src/styles/index.css`. A theme only swaps tokens on `html[data-theme]`; components never hard-code a colour. The choice is stored in `localStorage['examlab-theme']` and applied before first paint by the inline script in `frontend/index.html`. `?theme=<id>` also selects a theme. Users switch from the palette button in the masthead or on the sign-in page (`frontend/src/components/theme-menu.tsx`, `frontend/src/lib/theme.ts`).

| Theme | Ground | Actions | Chrome accent | Shape | Headings | Signature |
|---|---|---|---|---|---|---|
| **SkyNet** (default) | violet-black, dark throughout | electric cyan, dark text on it | hot pink | pill buttons, 12/20 px radii | Red Hat Display 800, tight | the "net": a faint node lattice behind every page, and a cyan-to-pink chip behind the mark |
| **Aesthetic** | blush-lilac, light | violet | soft pink on plum chrome | pill buttons, 10/16 px radii | Red Hat Display 750 | two soft colour washes in the corners, and a violet-to-pink chip behind the mark |
| **Classic** | cool neutral, light | ink blue | blue on near-black chrome | 6/8 px radii | Red Hat Text 600 | the original lab page |

SkyNet is dark everywhere because of where it's used: hours next to black consoles in rooms that are often dim. Aesthetic and Classic keep a light day surface with night chrome (masthead, exam mode, console).

## Tokens

- **Day surfaces:** `canvas`, `surface`, `surface-2`, `line`, `ink`, `ink-2`, `accent`, `accent-hover`, `accent-soft`, `on-accent`.
- **States** (never colour alone, always with a word or icon): `ok`, `warn`, `warn-ink`, `warn-soft`, `danger`, `danger-hover`, `danger-soft`, `idle`.
- **Night chrome:** `night`, `night-2`, `night-3`, `night-line`, `night-ink`, `night-ink-2`, `night-accent`, `night-danger`, `night-danger-soft`, `night-danger-ink`.
- **Overlay:** `scrim`.
- **Shape and depth:** `--r-md`, `--r-lg`, `--r-control` (Tailwind `rounded-md`, `rounded-lg`, `rounded-control`), `--shadow-panel`, `--shadow-pop`.
- **Type:** Red Hat Text for UI and body, Red Hat Mono for data (`.data`: tabular numerals), Red Hat Display for `h1`/`h2` and the wordmark (`--font-display`, `--heading-weight`, `--heading-tracking`). All are self-hosted under SIL OFL.
- **Backdrop:** `--backdrop`, `--backdrop-size`, `--brand-chip`, `--brand-ink`.

## Adding a theme

1. Add a `[data-theme='<id>']` block in `index.css` that sets every token above. Check contrast: body text at least 4.5:1, state text on its `*-soft` background too.
2. Add it to `THEMES` in `frontend/src/lib/theme.ts`, including its swatch.
3. Add the id to the regex in `index.html`.

## Rules

- Accent is for primary actions, current selection and focus, never decoration.
- Destructive actions use `danger` and a `ConfirmDialog` that says what is lost.
- Motion: 150–250 ms, state changes only; `prefers-reduced-motion` turns it off.
- No gradient text and no glass. The brand chip is the only gradient on a control surface.
