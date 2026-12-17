---
name: SheepTrack Dashboard
description: Fusion - calm black and white, one teal accent, Liquid Glass on the chrome only, confident headlines over dense and readable data
colors:
  bg: "#FFFFFF"
  bg-dark: "#000000"
  surface: "#F5F5F7"
  surface-dark: "#111112"
  surface-2: "#EBEBEF"
  surface-2-dark: "#1C1C1E"
  control-bg: "#FFFFFF"
  control-bg-dark: "#1C1C1E"
  text: "#000000"
  text-dark: "#FFFFFF"
  text-2: "#5A5A5F"
  text-2-dark: "#98989D"
  border-strong: "#86868B"
  border-strong-dark: "#6E6E73"
  primary: "#007C80"
  primary-dark: "#3ED6D0"
  primary-hover: "#006A6E"
  primary-hover-dark: "#6BE2DD"
  primary-press: "#005A5D"
  primary-press-dark: "#2FB8B3"
  primary-text: "#006A6E"
  primary-text-dark: "#3ED6D0"
  on-primary: "#FFFFFF"
  on-primary-dark: "#000000"
  primary-tint: "rgb(0 124 128 / 0.1)"
  primary-tint-dark: "rgb(62 214 208 / 0.12)"
  danger: "#D70015"
  danger-dark: "#FF453A"
  danger-text: "#C4001A"
  danger-text-dark: "#FF5B52"
  warning: "#9A5400"
  warning-dark: "#FF9F0A"
  glass: "rgb(250 250 252 / 0.72)"
  glass-dark: "rgb(30 30 34 / 0.62)"
  glass-text-2: "#48484A"
  glass-text-2-dark: "#D1D1D6"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Inter Variable', Inter, system-ui, 'Segoe UI', sans-serif"
    fontSize: "2.125rem"
    fontWeight: 700
    lineHeight: 1.08
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Inter Variable', Inter, system-ui, 'Segoe UI', sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: 1.12
    letterSpacing: "-0.026em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Inter Variable', Inter, system-ui, 'Segoe UI', sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 650
    lineHeight: 1.35
    letterSpacing: "-0.015em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Inter Variable', Inter, system-ui, 'Segoe UI', sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "-0.006em"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Inter Variable', Inter, system-ui, 'Segoe UI', sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.45
    letterSpacing: "0em"
  mono:
    fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, monospace"
    fontSize: "0.8125rem"
rounded:
  control: "10px"
  row: "16px"
  card: "22px"
  sheet: "28px"
  pill: "999px"
spacing:
  sp-1: "0.25rem"
  sp-2: "0.5rem"
  sp-3: "0.75rem"
  sp-4: "1rem"
  sp-5: "1.5rem"
  sp-6: "2rem"
  sp-7: "3rem"
  sp-8: "4rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.pill}"
    padding: "0 1rem"
    height: "32px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-primary-active:
    backgroundColor: "{colors.primary-press}"
  button-secondary:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    padding: "0 1rem"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "#FFFFFF"
    rounded: "{rounded.pill}"
  chip:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    padding: "0 1rem"
    height: "36px"
  chip-pressed:
    backgroundColor: "{colors.primary-tint}"
    textColor: "{colors.primary-text}"
  field:
    backgroundColor: "{colors.control-bg}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "0 0.75rem"
    height: "32px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "1rem 1.5rem"
  toolbar-capsule:
    backgroundColor: "{colors.glass}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    height: "44px"
  nav-item-active:
    backgroundColor: "{colors.primary-tint}"
    textColor: "{colors.text}"
    rounded: "{rounded.row}"
    height: "38px"
---

# Design System: SheepTrack Dashboard

The contract for every screen of the dashboard, written from the shipped code. Tokens live in `src/styles/tokens.css` (colour, material, type, space, shape) and `src/styles/motion.css`; global element styles in `src/styles.scss`; components in `src/app/ui/` and the shell in `src/app/shell/`. The frontmatter lists light values under the plain key and dark values under `-dark`. Read this file and `PRODUCT.md` before UI work. When an older mockup and the code differ, this file follows the code.

## Overview

**Creative North Star: "Fusion"**

The structure of a keynote (one idea per screen, a big confident headline, the data straight under it) with the calm of Apple's own apps (black and white, one accent, translucent chrome). The dark theme is true black and true white; nothing is tinted.

**Key Characteristics:**
- **Calm.** Neutrals are pure greys. Depth comes from stepping surfaces (bg, surface, surface-2), not from borders or shadows.
- **One accent.** Teal marks what is selected, active or actionable. One teal element leads each view: the pressed KPI tile, the chart line, the primary button.
- **Red means a real problem.** Danger is for errors, alerts and destructive actions only.
- **Glass on the chrome only.** Data text (tables, KPI values, chart labels) always sits on an opaque surface.
- **One light field at most.** A soft teal radial glow, behind the top of a screen, never behind data text.

### Marketing site

The marketing site (separate repo `sheeptrack-site`, `src/styles.css`) uses the same palette and type: the same black, white, grey surfaces, teal accent trio, red, glass values, light secondary ink `#5A5A5F` and the same font stack, with Inter self-hosted through `next/font`. Its token names differ (`--ink`, `--accent`, `--glass`), it opens in dark by default, and a few values are tuned for its own surfaces (dark accent tint 16 % instead of 12 %, light control edge `#7C7C80` instead of `#86868B`). Change a shared colour in both repos.

## Colors

All colours are `light-dark()` pairs. `color-scheme` follows the system unless the user forces `[data-theme='light'|'dark']` in Preferences.

### Primary
- **Keynote Teal** (`primary`): accent fills: primary buttons, switches, the brand mark, chart series 1, the project square in the toolbar. Hover and press step darker in light, lighter in dark.
- **Teal Ink** (`primary-text`): the accent as text: links, active nav icon, pressed tile label, focus ring (`--focus`).
- **Teal Wash** (`primary-tint`): selected tile, active nav item, pressed chip, selected palette row.

### Neutral
- **Canvas** (`bg`): page background.
- **Grouped Grey** (`surface`): cards, KPI tiles, panels. In light it is a grey step below the white page (Apple's grouped style).
- **Inset Grey** (`surface-2`): chips, segmented track, code and notice blocks, skeletons, secondary buttons.
- **Field White** (`control-bg`): text fields, so they stand out inside grey cards.
- **Ink / Secondary Ink** (`text`, `text-2`): body and secondary text. `--border` (black 10 % / white 12 %) is a decorative hairline; `border-strong` is the control edge; `--hover` (black 4.5 % / white 6 %) is laid over any surface.

### Status and data
- **Alert Red** (`danger`, `danger-text`, `--danger-tint` red 7 % / 14 %): error fills and icons, red text, the alert banner and error rows.
- **Amber** (`warning`): real alerts only (payment due, test mode, a blocked flag, a suspended organization).
- `--success` aliases the accent and `--info` aliases `text-2`: no second green, no blue.
- `--series-1..6`: teal, blue, purple, orange, pink, yellow (ochre in light), in that order; series 1 is always the accent. `--series-prev` (`#86868B` / `#6E6E73`) is the dashed previous-period line.
- `--glow` (teal 22 % / 26 %): the one light field.

### Contrast

Measured WCAG 2.x ratios, light / dark. The full list, including tints and glass composited over the light field, is the comment at the top of `tokens.css`; recompute it when a value changes.

| Pair | Light | Dark | Needs |
|---|---|---|---|
| text on bg, surface, surface-2 | 21, 19.3, 17.7 | 21, 18.9, 17.0 | 4.5 |
| text-2 on bg, surface, surface-2 | 6.9, 6.3, 5.8 | 7.3, 6.6, 5.9 | 4.5 |
| primary-text on bg, surface, surface-2 | 6.4, 5.9, 5.4 | 11.7, 10.6, 9.5 | 4.5 |
| on-primary on primary | 5.0 | 11.7 | 4.5 |
| on-danger on danger | 5.4 | 6.2 | 4.5 |
| danger-text on surface-2 | 5.3 | 5.6 | 4.5 |
| warning on surface-2 | 4.8 | 8.3 | 4.5 |
| glass-text-2 at the light field's peak | 8.5 | 9.9 | 4.5 |
| border-strong on bg, surface-2 | 3.6, 3.05 | 4.1, 3.4 | 3 |
| primary as text on surface-2 | 4.2 | 9.5 | fails in light: use primary-text |

The mockup's light secondary ink `#6E6E73` measured 4.27 on surface-2, so the build uses `#5A5A5F`.

**The One Accent Rule.** Every view uses the one teal; no page has a colour of its own. A few components read a local `--accent` (Sankey, funnel bars, retention cells) that falls back to `--primary`.

**The Real Problem Rule.** Red is never decoration or a production label. The alert banner is the only red surface on a screen.

## Typography

**Display and body:** the Apple system face (`-apple-system`, `BlinkMacSystemFont`, SF Pro), then the self-hosted **Inter Variable**. **Mono:** self-hosted JetBrains Mono, then `ui-monospace`, for code, keys and ids.

**Character:** big type tightens, small type opens up. Every size token has its own tracking and leading (`--track-*`, `--lh-*`); always use them together.

### Hierarchy
- **Display** (700, 34px, -0.03em, 1.08): rare; empty-state hero, sign-in.
- **Headline** (700, 28px, -0.026em, 1.12): the page `h1`, balanced wrap.
- **Section** (650, 22px, -0.02em, 1.2): `h2`, sheet titles.
- **Title** (650, 17px, -0.015em, 1.35): card and chart titles (`h3`, `.card h2`), the palette search.
- **Body** (400-500, 14px, -0.006em, 1.45): the default, table cells, nav. 15px (-0.009em) for emphasised body.
- **Label** (500-600, 13px, 0, 1.45): field labels, chips, table headers, captions.
- **Caption** (500-600, 12px, +0.01em, 1.4): axis ticks, timestamps, nav group titles, badges.
- **KPI value** (650, 26px, -0.025em, 1.1, tabular).

**The Tabular Rule.** Every number uses `.num` (`tabular-nums`).

**The No CDN Rule.** Fonts are self-hosted. This is a GDPR product.

## Layout

- **Rhythm**: 4px base, 8px steps (`--sp-1` 4px to `--sp-8` 64px).
- **Shell**: a floating glass sidebar (256px, 12px from the window edge, full height) and the main column with a 64px row of glass toolbar capsules (project and period on the left; search, help, theme and account on the right). The page title and the one alert banner sit under it.
- **Navigation**: the overview, then two titled groups ("Analyser" and "Piloter" in French, through i18n), settings and the demo-data note at the foot. Records with several views keep tabs above the page (`st-view-tabs`).
- **Page**: max width 1120px, centred, padding 32px / 24px; cards in an auto-fill grid (260px minimum).
- **Breakpoints**: above 900px the sidebar is persistent. At 900px and below it becomes an off-canvas drawer, and a floating glass bottom bar (Overview, Analytics, Replays, Errors, More) appears. At 720px and below sheets dock to the bottom, page padding drops to 16px and KPI tiles go to two columns. Under 480px form action bars share the width.
- **Targets**: 32px minimum with a mouse (`--hit`), 44px on touch.

## Elevation & Depth

Tonal first: bg, then surface cards, then surface-2 insets. Cards have no border and no shadow; a hairline appears only under `prefers-contrast: more`.

### Shadow Vocabulary
- **Raised** (`--elev-1`: `0 1px 2px` + `0 1px 1px`, black 8 % / 4 %): small floating pieces such as the segmented thumb. Zero in dark.
- **Floating** (`--elev-2`: `0 12px 36px` black 12 % (light) / 50 % (dark) + `0 1px 2px`): sidebar, sheets, popovers, toasts, palette, chart tooltip, bottom bar.
- **Glass outline**: `inset 0 0 0 1px var(--border), inset 0 1px 0 var(--glass-edge)`, the hairline plus the thin bright top edge.

### Liquid Glass
`--glass-bg` with `backdrop-filter: blur(24px) saturate(180%)`. Used by the sidebar, toolbar capsules, the bottom bar and the chart tooltip. Text-heavy floating panels (sheets, command palette, account and filter popovers, toasts) use the denser `--sheet-bg` (white 88 % / `#1C1C1E` 92 %) with the same blur. Secondary text on glass uses `--glass-text-2`. The off-canvas drawer is opaque (`--glass-bg-solid`).

**The Chrome Only Rule.** Glass, glow and gradients never sit behind tables, KPI values or chart labels.

**The One Light Field Rule.** At most one `radial-gradient(closest-side, var(--glow), transparent)` per screen. It ships on the launch and sign-in screens only.

**The Opaque Fallback Rule.** Under `prefers-reduced-transparency`, `[data-transparency='reduce']`, no `backdrop-filter` support, or `prefers-contrast: more`, glass becomes `--glass-bg-solid`, sheets become `--surface`, and blur is off. `prefers-contrast: more` also raises hairlines to `--border-strong` and removes the glow.

## Shapes

Concentric radii: control 10px (fields, code blocks, menu items), row 16px (nav items, brand row, chart tooltip, bottom-bar items; the palette row is 14px), card 22px (cards, tiles, toasts, popovers), sheet 28px (sheets, palette, sidebar, bottom bar), pill (buttons, chips, badges, toolbar capsules, segmented controls, the alert banner). `corner-shape: squircle` where supported (cards use 1.4 x the radius).

## Components

### Buttons (`st-button`)
- **Shape:** pill, 32px minimum (44px on touch), 14px weight 600; `sm` is 13px.
- **Primary:** `primary` with `on-primary`; hover `primary-hover`, press `primary-press`.
- **Secondary (default):** `surface-2` pill, no outline. On a surface-2 block use ghost or primary.
- **Ghost:** text only, `--hover` behind it on hover. **Danger:** `danger` with `on-danger`, lighter on hover.
- **Press:** `scale(0.98)`. Under more contrast, secondary and ghost get a `border-strong` edge.

### Chips and badges
- **Chip** (`.chip`, `st-select [chip]`, `st-date-range [chip]`): surface-2 pill, 36px, 13px weight 600. Pressed or expanded switches to the teal wash with teal ink.
- **Badge** (`st-badge`): 22px pill, 12px weight 600. Neutral (`text-2` on surface-2) by default; `primary` in the wash; `success` is neutral with a 6px teal dot; `danger` red wash; `warning` amber text.

### Cards and KPI tiles
- **Card:** surface, 22px radius, 16px / 24px padding, no border, no shadow. Card head: title left, actions right, at least `--hit` tall.
- **KPI tile** (`st-stat`): label 13px `text-2`, value in the KPI style, delta 12px. Tiles with a curve are toggle buttons (`aria-pressed`): the pressed tile takes the wash and its label turns teal ink. Deltas are written out (`+8% vs prev. period`), never colour alone.

### Inputs / Fields
- **Style:** `.f`, `st-input`, `st-select`: control-bg, 1px `border-strong`, 10px radius, 32px minimum.
- **Focus:** 2px `--focus` outline (1px offset on fields).

### Navigation
- **Sidebar** (`st-sidebar`): glass pane, 28px radius. Group titles 12px weight 600 in `glass-text-2`. Items 38px (44px on touch), 16px radius, 14px weight 500, icon in `glass-text-2`. Hover `--hover`; active gets the wash, weight 650 and a teal-ink icon.
- **Toolbar capsules** (`.cap`, `st-toolbar`): 44px glass pills, 14px weight 600, hover to `--glass-bg-solid`, press `scale(0.97)`. The project capsule shows a 24px teal square with the initial; search shows its `Ctrl K` key.
- **Bottom bar** (900px and below): floating glass capsule, labels 12px, active item gets a wash pill.

### Overlays
- **Sheets** (`st-sheet`) and **command palette**: native `<dialog>`, `--sheet-bg` glass, 28px radius, `--elev-2`, `--scrim` behind; sheets max 520px wide and dock to the bottom under 720px.
- **Toasts:** `--sheet-bg`, 22px radius, `--elev-2`; error toasts take a `danger` edge.

### Data
- **Charts:** current period is a 2.5px accent line with a soft fill fading out; previous period a 1.5px dashed `--series-prev` line. Gridlines `--border`, axis labels 12px `text-2`. The hover tooltip is a small glass card (16px radius).
- **Tables** (`st-table`): frameless in a surface panel. Header 12px `text-2`; sorted header in `text`, weight 600. Rows 40px (56-64px for two lines), hover `--hover` with rounded ends. Numbers right-aligned. Keyboard row navigation, CSV export, row actions on hover and focus (always on touch).
- **Segmented control:** pill track, 3px inset thumb (white with `--elev-1` in light, surface-2 in dark), sliding with `--dur-slide`.
- **Alert banner:** a pill on `--danger-tint`, icon and key figure in `danger-text`, cause in `text-2`.
- **Detail pages:** back link in teal ink, the record name as `h1`, actions on the title line, a meta line in `text-2`.

### Motion
- Durations: instant 100ms (press, hover), fast 150ms, standard 250ms (route change, banner, toast), slow 400ms (sheets, first chart draw), signature 900ms (logo draw at launch), flash 1200ms (a new live row). Easing `cubic-bezier(0.22, 1, 0.36, 1)`, no overshoot. Springs: stiffness 300, damping 30.
- Only transform and opacity animate (colour on hover is fine). A new route fades in with an 8px rise; filters and period changes never animate the page.
- **Reduced motion** (`prefers-reduced-motion` or `[data-motion='reduce']`): no displacement, fades become 120ms, the skeleton shimmer stops, sliding indicators jump, drawers and docked sheets fade.

### Accessibility
- WCAG 2.1 AA in both themes (see Contrast).
- Visible focus everywhere: 2px `--focus` outline, 2px offset (inset in the sidebar).
- User settings beat the system: `[data-theme]`, `[data-motion]`, `[data-transparency]`, set before first paint by `index.html`.
- `prefers-contrast: more`: opaque chrome, control-strength hairlines, outlined cards, badges, capsules and segmented controls, no glow.
- All UI text goes through i18n (`fr.json` and `en.json`, same keys).

## Do's and Don'ts

### Do:
- **Do** use the tokens; if a role is missing, add it to `tokens.css` and here.
- **Do** keep one accent element leading each view, and keep red for real problems.
- **Do** use `primary-text`, never `primary`, for teal text.
- **Do** put secondary text on glass in `glass-text-2`.
- **Do** format dates, numbers and durations with the i18n helpers (`i18n.date()`, `i18n.recent()`, `i18n.number()`, `fmtDuration()`).

### Don't:
- **Don't** put glass, glow or gradients behind tables, KPI values or chart labels.
- **Don't** tint the neutrals or use grey text below AA.
- **Don't** add borders or shadows to cards to separate them; use surface steps and space.
- **Don't** load fonts or assets from third-party CDNs.
- **Don't** remove a focus ring without an equally visible `:focus-visible` replacement.
