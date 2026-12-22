# @sheeptrack/web

Browser SDK for SheepTrack. Core under 11.5 KB gzip (see `SIZES.md`); the consent banner (`consent.js`), session replay (`replay.js`) and error fingerprinting (`fingerprint.js`) load on demand.

## Snippet

```html
<script src="https://YOUR-HOST/sdk/sheeptrack.js" data-key="pk_xxx" data-host="https://YOUR-HOST" async></script>
<script>window.SheepTrack?.track('signup_clicked')</script>
```
Serve `sheeptrack.js`, `replay.js`, `consent.js`, `fingerprint.js`, `hints.js` and `strict.js` from the same folder. Without `data-key`, call `SheepTrack.init('pk_xxx', { host })` yourself.

## npm

```ts
import { init, track, identify, reset, optIn, optOut, consent, flags, replay } from '@sheeptrack/web';

init('pk_xxx', { host: 'https://YOUR-HOST', environment: 'prod', release: '1.4.2' });
track('plan_selected', { plan: 'pro' });
identify('user-42', { plan: 'pro' });          // needs the "personalization" consent
flags.isEnabled('new-checkout'); flags.getVariant('pricing'); flags.onChange(() => render());
consent.open();                                // "Manage my cookies" link
consent.get();                                 // { analytics: true, ... } or null before any choice
consent.onChange((c) => c?.marketing && loadPixel()); // also window event 'pt:consent'
```
Mark clickable elements with `data-pt-event="name"`. Mask text with `data-pt-mask`, block an element from replay with `data-pt-block`. Third-party scripts: `<script type="text/plain" data-pt-category="marketing" src="...">` run only after the matching consent.

Without consent nothing is written to storage (no cookie, localStorage or sessionStorage); the anonymous id lives in memory.

Exempt measurement (a project setting): until the visitor accepts `analytics`, only page views, clicks and scroll depth are sent, without campaign parameters, with the referrer cut to its site, and flags give their default. `track()` events are dropped in that mode (`debug: true` says so once). `optOut()` refuses this measurement too, with or without a banner.

Consent banner: once a choice exists, a floating "Manage my cookies" button lets visitors withdraw at any time. Put `data-pt-consent-open` on your own footer link to replace it (`<a href="#" data-pt-consent-open>Manage my cookies</a>`). The banner takes the page font and colours; set `--pt-primary`, `--pt-primary-text`, `--pt-bg`, `--pt-text`, `--pt-border`, `--pt-font`, `--pt-radius` on `:root` to match the brand exactly (dashboard colours win). The floating button, `data-pt-consent-open`, `--pt-*`, `consent.get` and `consent.onChange` need 0.2.0 or later.

Full reference (every option, method, event, limit and framework recipe): [sdk-web.md](https://github.com/SheepHost/sheeptrack/blob/main/docs/sdk-web.md). HTTP format for your own client: [ingestion-protocol.md](https://github.com/SheepHost/sheeptrack/blob/main/docs/ingestion-protocol.md).

## Astro

```astro
---
// src/layouts/Base.astro
---
<script>
  import { init } from '@sheeptrack/web';
  init(import.meta.env.PUBLIC_ST_KEY, { host: import.meta.env.PUBLIC_ST_HOST });
</script>
```
Astro's `<ClientRouter />` navigations go through the History API, so pageviews are tracked.

## Angular

```ts
// main.ts: init in the browser only (SSR-safe: init is a no-op without window)
import { init } from '@sheeptrack/web';
init('pk_xxx', { host: 'https://YOUR-HOST' });
bootstrapApplication(AppComponent, appConfig);
```

## React

```tsx
// src/main.tsx
import { init, track } from '@sheeptrack/web';
init(import.meta.env.VITE_ST_KEY, { host: import.meta.env.VITE_ST_HOST });
// in a component: <button onClick={() => track('cta_click')}>
// or declaratively: <button data-pt-event="cta_click">
```

## Debug

`init(key, { host, debug: true })` (or `data-debug` on the script tag) logs, once each, what keeps events from arriving and the fix: missing key or host, key refused (401), origin refused (403, with the server's reason and the `/i/v1/doctor` link), no consent banner published, custom events dropped by the strict exempt measurement. The messages are in `hints.js`, loaded only in debug mode.

## Setup command

`npx @sheeptrack/cli setup --dry-run` detects your framework and shows the changes; `--yes` applies them (see `sheeptrack setup --help`).

## Commands

`pnpm test` (Vitest), `pnpm build`, `pnpm size` (writes `SIZES.md`, fails above 11.5 KB gzip for the core).
