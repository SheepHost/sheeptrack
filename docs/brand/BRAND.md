# SheepTrack logo

<img src="logo.svg" alt="SheepTrack" width="280" height="64">

## Concept

The mark is a track: two cloven-hoof prints following each other diagonally, the trail a sheep leaves on the ground, literally a "sheep track".
Each print has two narrow claws pointing forward; it is the repetition in stride that says "print" at first glance, where a single symmetrical print read as lungs or a leaf.
A passage followed step by step, which is what the product does with a session. No drawn sheep, no curve, no folkloric motif.

## Files

| File | Use |
| --- | --- |
| `logo-mark.svg` | Mark alone, color, adapts to the light or dark theme (`prefers-color-scheme`). |
| `logo.svg` | Mark + horizontal wordmark, color, adaptive. README header. |
| `logo-mono.svg` | Mark + wordmark in `currentColor`: a single color, for print, stamps, photo backgrounds. |
| `apps/dashboard/public/favicon.svg` | Favicon (mark alone, adaptive). |
| `apps/dashboard/public/favicon-32.png`, `apple-touch-icon.png` | PNG fallback: white mark on a teal `#007c80` tile (5.0:1). |
| `apps/dashboard/src/app/ui/logo.ts` | `<st-logo>` component: same geometry, `--primary-text` color. |

## Grid

A 64 × 64 unit square. Each claw is built from three elements:

- a straight, vertical inner edge of 24 units;
- a heel: a half-circle of radius 5 (half the width w = 10);
- an outer edge: an arc of radius R = (w² + h²) / 2w = 33.8, tangent to the heel and reaching the tip (h = 24, from the tip to the center of the heel).

A print = two claws 4 units apart (parallel inner edges), the left claw set back by 2 units.
The two prints are identical:

| | Rear print | Front print |
| --- | --- | --- |
| Axis (middle of the gap) | x = 19 | x = 45 |
| Outer edges | x = 7 and 31 | x = 33 and 57 |
| Tips (left / right) | y = 30 / 28 | y = 7 / 5 |
| Bottom of the heels | y = 59 / 57 | y = 36 / 34 |

One step = +26 in x, −23 in y. The optical box (7 → 57, 5 → 59) is centered on 32, 32. Four paths, four segments each.
`build.py` (same folder) regenerates all the files from these paths: `python3 docs/brand/build.py`
(it needs fontTools + brotli, `rsvg-convert` and `pnpm install` for the Inter font).

## Wordmark

"SheepTrack" in Inter (the typeface the product self-hosts), weight 600, tracking −0.01 em, as a single word.
In the app it stays live text (sharp at every size, read by screen readers), set in the interface font: the Apple system font where available, Inter elsewhere;
in the SVG files it is converted to outlines from Inter Variable so it displays without the font.
Cap height = 26 units (half the mark's height), centered on the mark's axis; mark-to-text gap: 14 units.

## Clear space and minimum sizes

- Clear space around the logo: at least the width of one print (24 units).
- Mark alone: 16 px minimum (favicon); at 16 px the gap between claws is 1 px, and the two prints still read as two steps.
- Horizontal logo: 96 px wide minimum.

## Colors

| Role | Light | Dark |
| --- | --- | --- |
| Mark | Teal `#007c80` (`--primary`), 5.0:1 on white | Teal `#3ed6d0` (dark `--primary`), 11.7:1 on black |
| Wordmark | Black `#000000` (`--text`) | White `#ffffff` (dark `--text`) |
| Monochrome | `currentColor` | `currentColor` |

The palette is black and white with one teal accent (see `apps/dashboard/DESIGN.md`). Red (`#d70015` / `#ff453a`) is kept for errors and alerts in the interface; it never appears in the logo.
In the dashboard, the mark takes `var(--primary-text)` (`#006a6e` light, `#3ed6d0` dark) and therefore follows the chosen theme.

## Animation

At launch (`shell/launch-screen.ts`), the rear print and then the front print land (fade + slight vertical movement), over `--dur-signature` (900 ms).
With reduced motion, only a 120 ms fade remains, with no movement.

## Accessibility

- `<st-logo>` is decorative (`aria-hidden`): it is always accompanied by the text "SheepTrack".
- The SVG files carry `role="img"` and a `<title>`; in HTML, give it `alt="SheepTrack"`.

## Don'ts

- No gradient, shadow, outline, reflection, or 3D or glass effect.
- Do not distort, skew or flip the mark, do not keep a single print (alone and symmetrical, it reads as an organ or a leaf), do not add a third.
- Do not change the wordmark's weight, typeface or case, or split "Sheep" and "Track".
- Do not place the color mark on a background that lacks contrast: use the monochrome version.
- Do not add a sheep, a lauburu, a sparkle or a graphic around the mark.
