# Display Options (EXF-472)

A per-user appearance dialog, opened from the Plan menu ("Display Options"): **Theme** (Default = light, Dark,
Match System), **Progress Bars** (On, Off) and **Balance Style** (Default, Differentiate Without Color). A choice
previews at once; **Apply** (or Enter) keeps it, **Cancel**, ✕ and Escape restore the saved values.

## Source and ACs

Ticket EXF-472. Its six criteria and the specs that prove them (`e2e/display-options.spec.ts`, one test per AC):

| AC | Test |
| -- | -- |
| 1 three sections, current values (Dark / On / Default) | "AC1 …" |
| 2 Default turns the app light at once, Cancel brings Dark back | "AC2 …" (also ✕ and Escape) |
| 3 Apply or Enter persists across a reload and on another browser | "AC3 …" (two tests: persistence, first paint) |
| 4 ←/→ cycle the theme cards | "AC4 …" |
| 5 Progress Bars Off removes the bars after Apply | "AC5 …" (also Cancel, and the toolbar toggle) |
| 6 Match System follows the OS colour scheme | "AC6 …" (`page.emulateMedia({ colorScheme })`) |

Also: "Balance style" (the four pill states), "Dark tokens unchanged", and "light contrast" (Plan in both
styles, a register, two dialogs).

## API and storage

- `GET /api/v1/settings` → `{ data: { theme, progress_bars, balance_style } }`; `PATCH /api/v1/settings` takes a
  partial, strict body (an unknown key, a wrong enum or a wrong type is a 422) and returns the full, updated
  object. User level, not per plan.
- Table `user_settings` (migration `20261126120000_user_settings.sql`, additive): `actor` (primary key, the
  identity actor `user:<email>` / `service:<name>`), `theme`, `progress_bars`, `balance_style`, `updated_at`.
  No row means the defaults: dark / on / default.
- Each non-empty PATCH is one `db.batch([upsert, change_log])`; the log row has `budget_id` NULL,
  `entity_type = 'user_settings'`, `entity_id = <actor>`, `create` for the first write and `update` after.
  An empty body writes nothing. D1 calls: GET 1, PATCH 1 read + 1 batch (`apps/worker/test/settings.test.ts`).
- Settings writes are not on the plan undo stack.

## MCP parity decision

**An exclusion, with no tools.** Both operations are `excluded` in `apps/worker/test/mcp-coverage/settings.ts`
("interface state"). Reasons: the ticket says MCP is not needed; the settings only change how this browser draws
the app (the same class as `ui-state` and the report settings, both excluded the same way); an agent has no use
for a theme. The pinned tool counts stay at 121 and the two count tests are untouched. `settings.test.ts` asserts
that no `get_settings` / `update_settings` tool exists and that both lines are exclusions, so adding tools later
means changing that test on purpose.

## Theme mechanics

- `<html>` carries exactly one of `theme-dark` / `theme-light`; with no class the page is dark (the `:root`
  tokens), so a missing class can never break Dark. `<body>` mirrors `theme-dark` when dark. `<html>` carries
  `balance-no-color` for Differentiate Without Color.
- `default` → light, `dark` → dark, `match_system` → `matchMedia('(prefers-color-scheme: dark)')`, with a live
  `change` listener while Match System is in effect (saved or previewed). `resolveTheme` in
  `apps/web/src/settings/theme.ts`.
- First paint: an inline script in `apps/web/index.html` reads localStorage `theme` (`default|dark|match_system`;
  missing or anything else is dark) and sets the class before any CSS paints. The app writes `theme` when the
  settings load and after a successful Apply. `theme.test.ts` runs the real script against `resolveTheme`.
- `DisplaySync` (mounted once in `main.tsx`) applies the effective settings. Until the saved settings arrive, and
  if they never do, the first-paint class stays (a placeholder or a failed load is not a choice).
- Preview: `settings/displayStore.ts` holds an unsaved `preview` over the saved settings; Apply saves then clears
  it, Cancel clears it. The Plan toolbar's Progress Bars toggle is the same setting and saves at once. The old
  `budget.progressBars` localStorage key is dropped, not migrated.
- Keyboard: ←/→ move the Theme card (wrapping) and preview it; Enter applies unless focus is on a button; Escape
  cancels. A failed Apply keeps the dialog and the preview and shows "Couldn't save display options.".
- `--colorScheme` (dark / light) replaces the literal `color-scheme: dark` in global.css, plan-grid.css and
  manage-payees.css.

## Tokens

Every colour literal of the editable stylesheets moved into `shell/tokens.css` with the dark value unchanged
(`no-raw-colours.test.ts` keeps it that way for every stylesheet except `register/**`, `plan/panel/**` and the two
token files). Variables that were declared inside a page or report scope on main (for example `.reflect`,
`.plan-page`) are now on `:root` with the same value. Proof that Dark is identical: the computed custom
properties of `:root` and the computed background, colour and border of the body, sidebar, group and category
rows, the four pill tones, the menu, a dialog and its backdrop were read on main and on this branch
(`/workspace/thread/evidence/dark-main.json`, `dark-branch.json`, `dark-diff.txt`: no differences), and
"Dark tokens unchanged" pins about twenty of them in the e2e.

## The light palette

`shell/theme-light.css`, selector `:root.theme-light` (specificity 0,2,0, so it wins over every `:root` block
whatever the order of the bundle). `theme-light.test.ts` fails when a colour token has no light value. The system:

| Role | Dark | Light |
| -- | -- | -- |
| ground (`--backgroundPrimary`), cards (`--surfaceCard`) | #0c0d22 / #15172d | #ffffff / #ffffff |
| panes (`--surfacePane`), group rows (`--backgroundSecondary`, `-Elevated`) | #0c0d22 / #15172d / #292b3d | #f8f6f2 / #f8f6f2 / #f8f6f2 |
| sidebar (`--sidebarBackground`) | #121330 | #1c1f58 (navy), white labels |
| lines (`--separatorStandard`, `--inputBorder`) | translucent white / #8b8da3 | #dbd7cc |
| text (`--labelPrimary`) | #fff | #14152b |
| secondary / tertiary text | #c4c5cf / #9b9caa | #43455c / #5b5d74 |
| accent (`--actionPrimary`) | #7583ff | #5560f0 (links `--labelAction` #3640c7) |
| primary button fill / hover | #545bfe / #7583ff | #545bfe / #464cd1, white label (`--buttonPrimaryLabel`) |
| secondary button fill / label | rgba(84,91,254,.14) / — | rgba(84,91,254,.09) / #475afa |
| positive (`--statusPositive`) | #77ba21 | #3d6b0c, white label (it is also a text colour) |
| negative fill / text | #bf2e3b / #ee5867 | #e8707b, dark label / #b3202f |
| cautious pill | #f6c91d | #f6c91d, dark label |

The primary button is a saturated fill with a white label. Other fills that carry a label (callouts, pills) are light
or mid tones with a dark label. Tooltips stay dark in both. New tokens: `--buttonPrimaryLabel` (dark value
`var(--labelPrimary)`, so dark is unchanged; light #ffffff), `--labelOnColor`, `--labelPositive`, `--labelError`, `--helpIcon`, `--separatorFaint`, `--countPill*`,
`--shadowTooltipLarge`, `--statusMarkHover`, `--pillCautiousOutline`, `--pillCautiousText`, `--colorScheme` and the
theme-independent `--preview*` (the Display Options drawings).

### Source reference

The light values come from the source's own light theme (compared on 2026-12-03): its computed custom
properties on `html` and `body` (the clone's token names are the source's), and the computed colours of equivalent
elements on four screens at 1440×900: the Plan, an account register, Manage Payees and Display Options. Light was
read without saving anything: the dark class was removed from `<body>` in one tab, nothing else changed. Changed to
the source's value: `--backgroundSecondary` and `-Elevated` #f8f6f2, `--separatorStandard` and `--inputBorder`
#dbd7cc, `--inputBackground` #ffffff, `--borderSubtle` rgba(0,0,0,.1), `--overlay` rgba(0,0,0,.1), `--shadowMenu`
0 16px 64px rgba(0,0,0,.2), `--buttonPrimaryBackground` #545bfe, `--buttonPrimaryBackgroundActive` #464cd1, the
secondary button fill (.09, hover .13) and label #475afa. Left on purpose: text colours (`--labelSecondary`,
`--labelTertiary`, … keep their contrast-checked EXF-472 values), status and callout colours,
`--backgroundTertiary` (the source's dialogs and menus are white, which Tertiary already is here), `--actionPrimary`
(an accent and link colour here; the source's hover fill is `--buttonPrimaryBackgroundActive`, which the component sheets use).

### Primary button tokens

`theme-light.css` holds token values only: one `:root.theme-light` block, checked by
`scripts/test/theme-light-tokens-only.test.ts` (one block, no `@` rule, custom properties only). Every colour that
the light theme changes is a token the component sheets use.

Rules that paint `--buttonPrimaryBackground` write their label as `--buttonPrimaryLabel` (dark: `var(--labelPrimary)`,
#fff; light #ffffff) and their hover fill as `--buttonPrimaryBackgroundActive` (dark #7583ff; light #464cd1). Three
tokens carry dark values equal to the old rules:

- `--monthSelectedHover` (dark `var(--actionPrimaryActive)`, #a3acff; light #464cd1): the selected month in the plan
  month picker on hover, which was the pale accent in dark;
- `--buttonPrimaryBackgroundHover` (dark `var(--buttonPrimaryBackground)`, so no visible change; light #464cd1): the
  hover fill of primary buttons that had no hover rule (reconcile popover, diff footer and bar, entry Save, grid
  popover buttons, target Assign, Reflect `.reflect-btn.primary`). A new hover rule must not outrank an existing one:
  buttons that already had a hover rule (month note OK, target Save, dialog footers and the shortcuts footer)
  use `--buttonPrimaryBackgroundActive` through that rule;
- the hover rules that used `--actionPrimary` as a fill now use `--buttonPrimaryBackgroundActive` (dark #7583ff both).

`--actionPrimary` stays where it is an accent (outlines, links, resizers, drop gaps) or a fill with no text (checked
boxes and radios). Disabled: a dialog's and `.primary.large`'s `:disabled` rules keep `--buttonDisabledBackground` and
`-Label`; the opacity-only disabled buttons keep the white label and fade, in both themes (pinned in
`e2e/display-options.spec.ts`).

### Surface tokens

The source draws the page header, the grid toolbar and every card on white and its panes on the warm off-white.

| Token | Dark | Light | Used by |
| -- | -- | -- | -- |
| `--surfacePane` | `var(--backgroundPrimary)` #0c0d22 | #f8f6f2 | `.plan-inspector`, `.mp-main`, `.reflect`, `.loan-page`, `.plans-list` |
| `--surfaceCard` | `var(--backgroundSecondary)` #15172d | #ffffff | `.panel-card`, `.mp-card`, `.do-card`, `.page-header`, `.grid-toolbar`, `.acct-head`, `.report-tabs`, `.sb-card`, `.st-card`, `.aom-card`, `.nw-card`, the Spending Breakdown ring strokes and list fade, the net-worth marker, loan tiles/cards/sections/simulator summary, plans list cards |

`--backgroundSecondary` stays warm in light and is the secondary fill: group rows, the Reconcile diff card, the info
boxes and drop zones inside a white dialog, the Income v Expense group rows, key caps' rows. The Display Options card
hover stays `--menuHover` in both themes.

### Sidebar

The source's light sidebar is dark navy (measured on the source: `rgb(28,31,88)` = #1c1f58, hover `rgb(41,44,108)`,
selected `rgb(56,60,163)`, white labels, Add Account fill rgba(255,255,255,.15), negative balances as red text
`rgb(191,46,59)` on a white pill). The clone matches it with these tokens, whose dark values are what each rule used
before: `--sidebarBackground`, `--sidebarHover`, `--sidebarActive`, `--sidebarLabel` (dark `--labelPrimary`; light
#fff), `--sidebarLabelMuted` (white 75%), `--sidebarLabelSecondary` (white 85%), `--sidebarLabelNegative` (the warning
mark on navy; light #ffb3ba, not on the source, which draws the mark white), `--sidebarPillLabelNegative` and
`--sidebarPillBackground` (light #bf2e3b on #fff; dark the old red on nothing), `--sidebarBorder`,
`--sidebarButtonBackground` and `-Hover`, `--sidebarMarkHover`, `--sidebarAccent` (the focus ring of the link-status mark and the drag drop outline; dark `--actionPrimary`, light #fff: indigo on navy is 3.1:1, on the selected row 1.9:1). The sidebar's own rules use them and set
`color: var(--sidebarLabel)` on their containers; no token is re-declared on a subtree, so the Edit Account dialog,
menus and tooltips opened from the sidebar keep the global tokens. Contrast, measured: white on navy 15.15:1, on the
selected row 8.96:1, on hover 12.57:1, the muted line 7.77:1 or better, the negative pill 5.72:1, the warning mark
5.30:1 or better (`sidebar-contrast.md`; `e2e/display-options.spec.ts`, "light sidebar").

### Not compared against the source

Screens with no source equivalent in the logged-in account: loans (no loan account), custom views, plan import. They
follow the system rule (warm pane, white card). Warm greys for text (the optional step) were not adopted: the
clone's contrast-checked values stay.

### Variables of units closed to this Build, overridden from theme-light.css

- `register/register.css` (:root, lines 1–35): `--register-actionbar-bg`, `-actionbar-hover`, `-actionbar-shadow`,
  `-banner-bg`, `-entry-row`, `-flag-{blue,green,orange,purple,red,yellow}` and their `-pill`, `-icon-disabled`,
  `-icon-muted`, `-input-placeholder`, `-keycap-bg`, `-label-action`, `-menu-bg`, `-menu-disabled`, `-menu-hover`,
  `-needs-category`, `-needs-category-label`, `-primary-active`, `-row-selected`, `-scheduled-header-bg`,
  `-scheduled-label`.
- `plan/panel/plan-panel.css` (:root, 2–13 and 328–332): `--rowSelected`, `--panelTooltipLabel`,
  `--panelTooltipShadow`, `--calloutNegativeSubtleBackground*`, `--calloutWarning*`, `--calloutNegativeAccent`,
  `--budgetBar*`.
- `plan/panel/target.css` (:root, 3–11): `--statusCautious`, `--categoryBalanceCautiousLabel`,
  `--calloutCautiousBackground`, `--calloutPositiveBackground`, `--switchOffTrack`, `--segmentedTrack`,
  `--calloutBadgeBackground`, `--popupBackground`.

## Leftover literals

None left: the five literals of `plan/panel/**` and `register/**` are tokens now (`--colorScheme`, `--borderSubtle`,
`--iconFillSecondary`, `--shadowSubmenu`, `--keyCapDisabledBackground`).

## Shared e2e helpers that assume dark colours

None were edited. Specs that pin dark colours (`plan-menu`, `shell-compare`, `plan-grid`, …) run as the shared
`e2e@localhost` user, who has no saved settings, so they get Dark.

## Existing specs edited

- `e2e/plan-grid.spec.ts`, `e2e/card-payments.spec.ts`: one line each, `test.use({ storageState: … })` with a user
  of their own. They toggle Progress Bars, which is now a per-user setting shared by every spec of the
  `e2e@localhost` user. No assertion changed.
- `e2e/plan-menu.spec.ts` ("6 EXF-470"): "Display Options" joins the enabled list, as the entries of earlier
  builds did. It was asserted disabled until this entry was registered. (Outside the contract's May touch list.)

## Balance Style: Differentiate Without Color

The four Available pill states differ by more than colour (`plan-grid.css`, `.balance-no-color .available-pill`):

| State | Fill | Outline |
| -- | -- | -- |
| positive | solid | 1px, same colour as the fill |
| cautious | none | 2px dashed |
| negative | none | 3px solid |
| zero | none | 1px solid |

Colours and the minus sign stay. The pill keeps its outer size (22px high; the padding gives up the border), so
the grid does not move. The rule is scoped by an ancestor class, so it also covers the inspector's pills; `.plain`
(set by the dialog on the Default card) keeps the default look inside it. The e2e compares (filled, border style,
border width) tuples: all four differ, so the states are told apart in greyscale.
