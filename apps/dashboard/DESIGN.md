---
name: SheepTrack Dashboard
description: Neo-Basque Tech — sober, dense, and privacy-respecting product analytics
colors:
  primary: "#004d40"
  primary-dark: "hsl(162 65% 42%)"
  primary-tint: "hsl(162 40% 92%)"
  neutral-bg: "hsl(210 20% 98%)"
  neutral-bg-dark: "hsl(200 18% 16%)"
  neutral-surface: "#ffffff"
  neutral-surface-dark: "hsl(200 18% 20%)"
  neutral-text: "hsl(200 18% 20%)"
  neutral-text-muted: "hsl(200 12% 38%)"
  accent-danger: "#fc4f47"
typography:
  display:
    fontFamily: "'Inter Variable', Inter, system-ui, sans-serif"
    fontSize: "2.125rem"
    fontWeight: 650
    lineHeight: 1.1
    letterSpacing: "-0.022em"
  headline:
    fontFamily: "'Inter Variable', Inter, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 650
    lineHeight: 1.15
    letterSpacing: "-0.018em"
  title:
    fontFamily: "'Inter Variable', Inter, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.005em"
  body:
    fontFamily: "'Inter Variable', Inter, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', monospace"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.45
    letterSpacing: "0.005em"
rounded:
  control: "8px"
  card: "12px"
  sheet: "20px"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "1rem"
  lg: "1.5rem"
  xl: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
    padding: "0 1rem"
  button-secondary:
    backgroundColor: "{colors.neutral-surface}"
    textColor: "{colors.neutral-text}"
    rounded: "{rounded.control}"
    padding: "0 1rem"
---

# Design System

## Overview

**Creative North Star: "Neo-Basque Tech"**

SheepTrack Dashboard embodies an architectural, sober, and deterministic work environment. It draws its soul from the Pyrenean mist (*Brume d'Iraty*), solid slate rock (*Ardoise Roche*), and mountain summit pine greens (*Vert Sommet*). It balances extreme technical rigor and data density with airy legibility and calm transitions.

**Key Characteristics:**
- **Deterministic precision**: Exact tabular numbers, zero decorative charts, and predictable interactive states.
- **Translucent structure with dense readability**: Translucent frosted chrome (navigation rail and toolbar) with strictly opaque, high-contrast surfaces for analytical data and tables.
- **Intentional calm**: All motion is physical, spring-based, and dampened (stiffness 300, damping 30). Transitions collapse immediately into gentle 120ms fades under motion reduction.

**The Functional Clarity Rule.** Interface aesthetics must never compete with user data. Decorative borders, shadows, and gradients recede so that metrics, error logs, and session timelines emerge as the focal point.

---

## Colors

The palette is engineered around strict mathematical sRGB contrast ratios (WCAG 2.1 AA/AAA) across both light and dark color schemes via native `light-dark()`.

### Primary
- **Vert Sommet** (`--primary: light-dark(#004d40, hsl(162 65% 42%))`): The brand anchor. Represents mountain peaks and tracks. Used for primary call-to-actions, active navigation highlights, and the brand icon.
- **Vert Sommet Text** (`--primary-text: light-dark(#004d40, hsl(162 60% 55%))`): Accessible text variant ensuring >= 7.5:1 contrast on light and dark backgrounds.
- **Primary Tint** (`--primary-tint: light-dark(hsl(162 40% 92%), hsl(162 30% 25%))`): Subtle background for active states, selected rows, and combobox highlights.

### Accent & Status
- **Rouge Piment** (`--danger: light-dark(#fc4f47, hsl(3 92% 64%))`): Espelette chili red. Reserved strictly for destructive actions, error badges, rage clicks, and security alerts. Never used within brand marks.
- **Success** (`--success: light-dark(hsl(150 70% 22%), hsl(150 55% 55%))`): Verified consents, completed funnels, healthy service status.
- **Warning** (`--warning: light-dark(hsl(32 95% 28%), hsl(38 95% 62%))`): Expirations, near-quota warnings.
- **Info** (`--info: light-dark(hsl(212 75% 38%), hsl(212 90% 72%))`): Non-critical notices and informational tooltips.

### Surfaces & Neutrals
- **Canvas** (`--bg: light-dark(hsl(210 20% 98%), hsl(200 18% 16%))`): Brume d'Iraty (clean cool white-gray) in light mode; Ardoise Roche in dark mode.
- **Surface** (`--surface: light-dark(hsl(0 0% 100%), hsl(200 18% 20%))`): Raised white cards and modals.
- **Surface Hover** (`--surface-2: light-dark(hsl(210 20% 95%), hsl(200 18% 24%))`): Interactive hover states and table row highlights.
- **Border** (`--border: light-dark(hsl(200 15% 90%), hsl(200 14% 28%))`): Subtle hairlines for card divisions and table rows.
- **Border Strong** (`--border-strong: hsl(200 10% 52%)`): 3:1+ high-contrast control boundaries.

**The Contrast Floor Rule.** Small text and essential UI controls must never fall below WCAG 2.1 AA contrast requirements. Chart series on cards maintain >= 4.0:1 contrast against surface backgrounds.

---

## Typography

Typographic scale is set in **Inter Variable** for user interfaces and **JetBrains Mono Variable** for code, API tokens, session IDs, and tabular numbers.

- **Display 34** (`--fs-34: 2.125rem`, leading 1.1, tracking -0.022em): Major modal or hero announcements.
- **Headline 28** (`--fs-28: 1.75rem`, leading 1.15, tracking -0.018em, weight 650): Page headers (`h1`).
- **Section 22** (`--fs-22: 1.375rem`, leading 1.25, tracking -0.012em, weight 620): Major section dividers (`h2`).
- **Card Title 17** (`--fs-17: 1.0625rem`, leading 1.4, tracking -0.005em, weight 600): Uniform card and widget titles (`h3`, `.card h2`).
- **Body 15** (`--fs-15: 0.9375rem`, leading 1.5, weight 400): Standard interface text, forms, and table cells.
- **Caption 13** (`--fs-13: 0.8125rem`, leading 1.45, tracking 0.005em, weight 520): Field labels, table headers, metadata badges.
- **Micro 12** (`--fs-12: 0.75rem`, leading 1.4, tracking 0.01em): Axis ticks, timestamps, shortcut badges.

**The Tabular Data Rule.** All numeric data, event counts, time offsets, and monetary metrics must apply `font-variant-numeric: tabular-nums` (`.num`) to ensure strict vertical column alignment.

---

## Layout

- **Base Rhythm**: 4px grid base with 8px increments (`--sp-1` to `--sp-8`).
- **Shell Structure**: Fixed 248px left sidebar (`--sidebar-w`) with 56px sticky top toolbar (`--toolbar-h`).
- **Page Container**: Max-width of 1120px centered with auto margins, adapting to 100% width on viewports < 720px.
- **Container Queries**: Cards and KPI strips adapt according to their container width (`@container`), automatically scaling from 2 to 6 columns.
- **Responsive Breakpoints**:
  - `> 900px`: Persistent translucent navigation rail and dual-column inspection layouts.
  - `<= 900px`: Off-canvas slide-out navigation rail with backdrop scrim.
  - `<= 720px`: Bottom-docked sheets, single-column KPI stacks, full-width data toolbars.

**The Off-Canvas Guard Rule.** Projected toolbar controls preserve their natural hit widths and scroll horizontally on narrow viewports rather than overlapping or truncating.

---

## Elevation & Depth

Layering relies primarily on tonal surfaces and translucent frosted glass rather than heavy dropped shadows.

- **Elev-0 (Flat)**: Base canvas page (`--bg`).
- **Elev-1 (Card)**: Raised surface cards (`box-shadow: 0 1px 2px var(--sh-a), 0 1px 1px var(--sh-b)`).
- **Elev-2 (Floating)**: Modals, sheets, command palette, and popovers (`box-shadow: 0 12px 32px var(--sh-c), 0 2px 6px var(--sh-a)`).
- **Material Translucency**: `backdrop-filter: blur(20px) saturate(160%)` on navigation bars, toolbars, and sheets, instantly falling back to solid opaque backgrounds when `prefers-reduced-transparency` or high-contrast mode is active.

---

## Shapes

- **Concentric Radii**:
  - Controls & Buttons: `8px` (`--r-control`).
  - Cards & Panels: `12px` (`--r-card`).
  - Modals & Sheets: `20px` (`--r-sheet`).
- **Target Sizes**:
  - Mouse / Pointer: minimum 32px (`--hit: 32px`).
  - Touch / Coarse Pointer: minimum 44px (`--hit: 44px`).
- **Squircles**: Supported browsers utilize `corner-shape: squircle` with a 1.4x card radius multiplier for ultra-smooth organic curves.

---

## Components

- **Buttons (`st-button`)**: Primary, Secondary, Ghost, Danger. Instant 100ms active feedback (`scale(0.98)`).
- **Icon Buttons (`st-icon-button`)**: Mandatory `label` with tooltip and `aria-label`, guaranteed minimum touch footprint >= `--hit`.
- **Data Tables (`st-table`)**: Frameless and airy, cascading entrance for first 8 rows (20ms apart), keyboard-accessible row navigation with `Enter` and `Space`, built-in CSV export.
- **Modal Sheets (`st-sheet`)**: Built upon native HTML5 `<dialog>` elements for bulletproof keyboard focus trapping and Esc dismissal.
- **Spring Toggles (`st-toggle`)**: Interruptible physical spring knob powered by Web Animations API linear splines.
- **Command Palette (`st-command-palette`)**: Global `Ctrl/Cmd + K` search dialog with fuzzy matching and ARIA combobox pattern.

---

## Do's and Don'ts

### Do's
- **Do** preserve the double diagonal hoof mark as the sole brand emblem; let the product's interface remain quiet and functional.
- **Do** format all dates, timestamps, durations, and numbers with localized helper utilities (`i18n.date()`, `i18n.number()`, `fmtDuration()`).
- **Do** use `light-dark()` tokens for all interface styling; verify dark mode appearances immediately.
- **Do** respect motion and transparency user settings via CSS variables (`[data-motion]`, `[data-transparency]`).

### Don'ts
- **Don't** add drop shadows, 3D skeuomorphism, gradients, or glass effects to data text and chart surfaces.
- **Don't** use Rouge Piment (`#fc4f47`) for general branding or decorative accents; it belongs strictly to errors, warnings, and destructive actions.
- **Don't** split the brand name into "Sheep Track" or modify the typography of the wordmark.
- **Don't** disable focus rings without providing high-contrast `:focus-visible` replacements.
