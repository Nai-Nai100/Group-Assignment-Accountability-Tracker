# Accessibility audit: WCAG 2.1 AA, light and dark themes (Issue #32, RC-09)

Scope: every screen in the client (prototype frames A1-A11, B1-B9, C1-C2, D1-D7), in the light theme, the dark theme
from the theme toggle, and the dark theme from the system setting. The checks below are automated and repeatable; the
two checks a program can't do (a real keyboard walkthrough and a screen-reader run) are listed at the end for the owner.

## Results

| Acceptance criterion / check | Result | Evidence |
|---|---|---|
| Both themes meet AA contrast: 4.5:1 for normal text, 3:1 for large text and for borders and focus rings | **Pass** | `node scripts/check-contrast.js` reads the theme tokens from `client/src/index.css` and checks every colour pair the stylesheet draws, in both themes. Lowest text pairs: light `--muted` on `--bg` 5.03:1, dark `--muted` on `--surface` 6.15:1. Lowest borders: light `--input-border` on `--bg` 3.24:1, dark on `--surface` 3.26:1. It also checks that the system-dark and toggle-dark blocks define the same colours. |
| The inline add-item labels that failed at 4.44:1 in the prototype (A7/A8, SDD 6.3) | **Pass** | In the app they are `.add-strip label`: `--text` on `--bar`, 12.90:1 light and 12.83:1 dark. The prototype's failing colour isn't used. |
| All form controls are labelled | **Pass** | `client/src/a11yAudit.js` runs after **every** client test (231 with the tests of the check itself), on whatever the test left on screen: loaded, empty, error and after-action states of every screen. Every input, select, textarea, button and link must have an accessible name. |
| Labels and descriptions point at the right element | **Pass** | Same check: every `aria-labelledby`, `aria-describedby`, `aria-controls` and `label for` points at an id that exists, and no id is used twice. A collapsed button may control a panel that isn't rendered yet (`aria-expanded="false"`), as ARIA and axe allow. |
| Status by symbol and text, not colour alone | **Pass** | Same check: a symbol hidden from screen readers (`aria-hidden`) must have visible text beside it, unless it is the icon of a named button. Task states use `ProgressChip` (symbol + "Not started" / "In progress" / "Complete"); objective, document and allocation states use symbol + text too. No state is shown by colour alone in the CSS. |
| Allocation reason and task status readable by assistive technology (A9, B6, B7, B9) | **Pass (automated); screen-reader run pending the owner** | The reason is plain text after a visible label on A9 (`Reason:`), B6 and B7 (`Allocation reason:`). On B9 it is a cell under a `scope="col"` header "Allocation reason", in a table with a caption and row headers. Status is the `ProgressChip` text. Each screen's tests read these by role and text. |
| Primary flows keyboard operable | **Pass (automated); walkthrough pending the owner** | Every click handler in the app is on a native `button` or `a href` (none on `div`, `span` or similar), so everything clickable is reachable and works with Enter or Space. No positive `tabindex` (checked on every screen state). The focus ring (`*:focus-visible`, 2px `--focus`) is never removed and meets 3:1 in both themes. Wide tables are in a focusable, named scroll box. Unavailable buttons use `aria-disabled`, so they stay focusable and say why. Zoom isn't blocked. |
| Automated checker on every primary screen in both themes, no AA violations | **Pass, with the two checks above instead of axe** | axe-core would be a new dev dependency, which needs a human decision (CLAUDE.md). The contrast script covers both themes from the tokens; the screen check covers names, references, ids, tab order and status text on every tested screen state. jsdom has no layout, so contrast is checked from the CSS, not from the page. |

## Findings and fixes

No WCAG 2.1 AA failure was found in the app, so no app code changed.

- **Brand colour on the page background (not a failure).** `--brand` on `--bg` is 4.30:1 in the light theme, below 4.5:1. The app never draws it there: `--brand` is used only for the 11px eyebrow in the top bar (`--bar`, 5.06:1 light, 8.88:1 dark). The contrast script says so next to the pair; if `--brand` is ever used on the page background, that colour has to change.
- **Unavailable buttons are 70% opacity.** WCAG 1.4.3 doesn't apply to inactive controls. They are still focusable and named, and the reason they're unavailable is given in text.

## Checking that the checks can fail

Each change below was made to app code, the tests were run, and the change was reverted straight away (`git status` clean after each).

| Planted defect | Caught by |
|---|---|
| A light text colour (`--muted: #8a9097`, light theme) | `check-contrast.js`: 3 failures, 2.36:1 to 2.95:1 |
| The toggle-dark and system-dark blocks given different `--text` | `check-contrast.js`: "the system-dark block and the toggle's dark block differ" |
| The "Full name" label on the join screen unlinked from its input | `Join.test.jsx`: 3 tests, "no accessible name" |
| The "New project" hint id misspelled in `aria-describedby` | `Projects.test.jsx`: 5 tests, "points at missing #new-project-hnt" |
| `tabIndex={2}` on the project card headings | `Projects.test.jsx`: 5 tests, "positive tabindex" |
| The status text removed from `ProgressChip`, leaving only the symbol | `MyTasks.test.jsx`, `TeamProgress.test.jsx`: 12 tests, "hidden symbol with no visible text beside it" |

## How to repeat

```sh
node scripts/check-contrast.js        # from the repo root; exits 1 on any failure
cd client && npx vitest run           # every test ends with the screen check
```

The screen check runs from `client/src/setupTests.js`. `client/vite.config.js` sets `sequence.hooks: 'list'` so it runs
before each test file's `cleanup()`, while the screen is still there.

## For the owner: checks that need a person

1. **Keyboard-only walkthrough of Flows A, B and C**, in both themes, in a real browser. With the mouse put away, use
   Tab, Shift+Tab, Enter, Space and Escape to: sign up and create a project, invite, upload documents and extract
   objectives, review objectives, add milestones and skills, propose, reassign and accept the allocation (Flow A); join,
   set skills, open My tasks and a task, complete it with evidence, open Team progress (Flow B); open and close the
   notifications panel and follow a reminder (Flow C). Check that focus is always visible, never lost or trapped, and
   moves to the new heading after each screen change.
2. **Screen-reader check on A9, B6, B7 and B9** (NVDA with Firefox or Chrome on Windows, or VoiceOver on macOS). On each,
   check that the task status is read as text ("In progress", not "black circle"), the allocation reason is read with
   its label, and on B9 the reason cell is announced with its "Allocation reason" column header.
3. **Optional: axe.** If you'd like axe-core run as well, it would be a new dev dependency for the client tests. Say so
   and it can be added in its own Issue.
