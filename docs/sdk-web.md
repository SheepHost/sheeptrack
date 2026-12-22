# Web SDK reference (`@sheeptrack/web`)

Complete reference of the browser SDK, taken from `packages/sdk-web/src`. For a first install, start with the [README](../packages/sdk-web/README.md) or the dashboard guide "Install the web SDK". Related references: [ingestion protocol](ingestion-protocol.md) (the HTTP format behind the SDK) and [Android SDK](sdk-android.md).

A test (`packages/sdk-web/test/docs.test.ts`) fails when a public export, an init option, a reserved event or a `data-pt-*` attribute of the code is missing from this page. Keep the headings and table rows below in the same shape when you edit it.

## Contents

- [Loading the SDK](#loading-the-sdk)
- [Init options](#init-options)
- [Methods](#methods)
- [Consent](#consent)
- [HTML attributes](#html-attributes)
- [Reserved events](#reserved-events)
- [Event properties](#event-properties)
- [Caps and limits](#caps-and-limits)
- [Offline and page close](#offline-and-page-close)
- [Session replay](#session-replay)
- [No-code tools](#no-code-tools)
- [Framework recipes](#framework-recipes)
- [Troubleshooting](#troubleshooting)

## Loading the SDK

Script tag. The file defines `window.SheepTrack` (the same functions as the npm exports) and initializes itself when `data-key` is present:

```html
<script src="https://YOUR-HOST/sdk/sheeptrack.js" data-key="pk_xxx" data-host="https://YOUR-HOST" data-env="prod" async></script>
```

| Attribute | Meaning |
|---|---|
| `data-key` | Project public key (`pk_...`). Without it the script does nothing: call `SheepTrack.init` yourself. |
| `data-host` | Instance address. Default: the origin of the script's `src`. If neither gives a host, the script stays inert. |
| `data-env` | `prod` or `dev`. Any other value is ignored (the project's default environment applies). |
| `data-debug` | Present (any value, even empty): same as `debug: true`. |

npm package: `npm install @sheeptrack/web`, then `import { init, track } from '@sheeptrack/web'`. The package is ESM only and has no side effect on import. The consent banner (`consent.js`), the replay recorder (`replay.js`) and the error fingerprint code (`fingerprint.js`, loaded on the first error; without it errors are sent with no fingerprint and the server computes one) the setup error hints (`hints.js`) and the strict exempt measurement (`strict.js`) are separate chunks loaded on demand; with the script tag, serve the six files from the same folder (the instance does so under `/sdk/`).

Exported types: `InitOptions`, `ConsentCategory` (`'necessary' | 'analytics' | 'replay' | 'personalization' | 'marketing'`) and `ConsentChoices` (`Partial<Record<ConsentCategory, boolean>>`).

## Init options

`init(publicKey, options)`. Only `host` is required.

| Option | Type | Default | Effect |
|---|---|---|---|
| `host` | `string` | none (required) | Instance address, for example `https://analytics.example.com`. One trailing `/` is removed. An empty or blank host makes `init` do nothing. |
| `environment` | `'prod' \| 'dev'` | the project's "Default environment" setting | Environment sent with each event. Omitted: the server applies the project default, which is not necessarily `prod`. |
| `release` | `string` | none | Your app version. Sent as `app_version` on every event and as `release` on each `$error` (used to match uploaded source maps). |
| `autocapture` | `boolean` | `true` | `false` turns off click capture (`$autocapture`, `data-pt-event`, and with it the frustration events) and `$scroll_depth`. |
| `pageviews` | `boolean` | `true` | `false` turns off `$pageview` and the History API hooks (`pushState`, `replaceState`, `popstate`). |
| `errors` | `boolean` | `true` | `false` turns off `$error` (window `error` and `unhandledrejection`). |
| `network` | `boolean` | `true` | `false` turns off `$network` (patches `fetch` and `XMLHttpRequest`). |
| `vitals` | `boolean` | `true` | `false` turns off `$web_vitals`. |
| `frustration` | `boolean` | `true` | `false` turns off `$rageclick`, `$deadclick` and `$errorclick`. It needs `autocapture`: with `autocapture: false` there is no click capture at all. |
| `console` | `('log' \| 'info' \| 'warn' \| 'error' \| 'debug')[] \| false` | the project's setting, else `['warn', 'error']` | Console levels sent as `$console`. `false` turns it off. When you do not set it, nothing is captured until the fresh project configuration has loaded, so that a project that turned console capture off sends nothing. |
| `sensitiveParams` | `string[]` | `[]` | Extra URL query parameter names to strip from every recorded URL, on top of the built-in list and the project's "ignore URL params". Names are compared in lower case. |
| `batchInterval` | `number` (ms) | `5000` | Delay before a queued event is sent. |
| `batchSize` | `number` | `20` | Queue length that triggers an immediate send. It is a trigger, not a cap: one request carries up to 100 events. |
| `flagsPollMs` | `number` (ms) | `30000` | How often feature flag definitions are refreshed (only while the tab is visible). |
| `debug` | `boolean` | `false` | Logs to the console, once each, what keeps events from arriving and the fix: missing key or host, key refused (401), origin refused (403), no consent banner published, custom events dropped by the strict exempt measurement. The messages are loaded only in debug mode. On the script tag: `data-debug`. |

Options are read once: a second call to `init` is ignored, with its options. Nothing validates the numeric options; pass sensible values.

Built-in sensitive URL parameters (removed from every `url`, `referrer`, `$network` URL, and from URLs inside error and console text): `token`, `access_token`, `id_token`, `refresh_token`, `password`, `pwd`, `secret`, `key`, `api_key`, `apikey`, `auth`, `authorization`, `code`, `session`, `sid`, `email`, `mail`, `signature`, `sig`, `otp`, `jwt`, `bearer`, `refresh`, `client_secret`, `phone`, `q`, `search`, and every `X-Amz-*` and `X-Goog-*` parameter. URL credentials (`user:pass@`) are removed, and a hash is kept only when it is a plain route (`#/path`).

## Methods

Every method is safe to call at any time: whatever happens inside, the call returns and never throws into your code. A method that cannot do its work returns `undefined` (or the neutral value stated below).

### `init(publicKey, options)`

```ts
init(publicKey: string, options: InitOptions): void
```

Starts the SDK: loads the project configuration, installs the listeners and hooks, sends the first `$pageview`. Call it once, in the browser, as early as possible. It does nothing when: there is no `window` (server-side rendering), `publicKey` is empty or not a string, `options.host` is missing or blank, or it already ran. `track` and `identify` called before a successful `init` are ignored.

```ts
import { init } from '@sheeptrack/web';
init('pk_xxx', { host: 'https://analytics.example.com', release: '2.3.1' });
```

### `track(event, props?)`

```ts
track(event: string, props?: Record<string, unknown>): void
```

Sends a custom event. `event` must be a non-empty string (the server refuses names over 200 characters and drops the event). `props` is copied through JSON at call time: a value that cannot be serialized (circular object, `BigInt`) drops the whole event instead of blocking the queue. Standard properties (`url`, `referrer`, ...) are added; yours win on a name clash. Names starting with `$` are reserved: see [Reserved events](#reserved-events).

Custom events are **not sent** in the strict exempt measurement (a project with exempt measurement on, and a visitor who has not accepted `analytics`): see [Strict exempt measurement](#strict-exempt-measurement). They are dropped, not held, and `debug: true` says so once in the console.

```ts
track('plan_selected', { plan: 'pro', seats: 5 });
```

### `identify(userId, traits?)`

```ts
identify(userId: string, traits?: Record<string, unknown>): void
```

Links the visitor to your own user id and sends a `$identify` event (with `anonymous_id`, the id being merged, and `traits`). It needs the `personalization` consent **and** the persistent measurement (`analytics` consent). Until both are given, the call is kept as pending (only the latest one) and applied when they are; with the exempt measurement it never applies. A finite number is accepted and turned into a string; an empty or non-string id is ignored. Traits that cannot be serialized are dropped, the identification is kept. Identifying another user starts from empty traits; the same user merges new traits into the old ones. Every later event carries `identified: true` and the user id as `distinct_id`. Flags are re-evaluated for the new identity.

```ts
identify('user-42', { plan: 'pro', company: 'Acme' });
```

### `reset()`

```ts
reset(): void
```

Call it on logout. Forgets the user and the traits, drops any pending `identify`, starts a new session and a new anonymous id, and re-evaluates flags. It does not change the consent choice.

### `optIn(categories?)`

```ts
optIn(categories?: ConsentCategory[]): void
```

Records a consent choice from your own code (source `api`): the listed categories are granted, the others refused. With no argument, all five categories are granted. Called before the project configuration has loaded, it is applied as soon as it has. Use it with your own consent tool; see [Consent](#consent).

```ts
optIn(['analytics', 'replay']);   // personalization and marketing stay refused
```

### `optOut()`

```ts
optOut(): void
```

Withdraws consent and refuses the exempt measurement too: removes the persistent id, session, queue, stored user and cached config from storage, empties the in-memory queues, and records a refusal (source `withdraw`). The refusal itself stays in storage (`pt_consent`, with `x: 1`) so the next page knows about it, for the consent validity (180 days without a banner) and across new banner versions. Nothing at all is measured meanwhile, with or without a banner. Use it for a "Refuse measurement" link in your footer. Up to 0.10.x, the exempt measurement went on after `optOut()` when a banner was published.

### `consent.open()`

```ts
consent.open(): Promise<void> | undefined
```

Shows the consent banner with the current choices, once the configuration has loaded. The texts are those of `navigator.language`: the exact variant (`pt-BR`), else the language (`pt`), else another variant of it, else English. Nothing happens when the project has no published banner. Any element with `data-pt-consent-open` does the same on click, with no code.

### `consent.get()`

```ts
consent.get(): ConsentChoices | null
```

A copy of the visitor's choice per category, or `null` while there is none, or it expired (`validity_days`), or the policy version changed.

### `consent.onChange(callback)`

```ts
consent.onChange(callback: (choices: ConsentChoices | null) => void): () => void
```

Calls `callback` with the value of `consent.get()` each time it changes, including `null` after a withdrawal or an expiry. A change made in another tab of the same site also counts. Returns the unsubscribe function. The same value is sent as a DOM event: `addEventListener('pt:consent', (e) => e.detail)`.

```ts
consent.onChange((c) => { if (c?.marketing) loadPixel(); });
```

### `replay.pause()`

```ts
replay.pause(): void
```

Stops recording and keeps what was recorded so far. It stays paused (even across consent changes) until `replay.resume()`. Use it on a sensitive screen.

### `replay.resume()`

```ts
replay.resume(): void
```

Resumes after `replay.pause()`. It only records if replay is allowed (see [Session replay](#session-replay)). It also lifts the pause that follows a 403 from the server.

### `flags.isEnabled(key)`

```ts
flags.isEnabled(key: string): boolean
```

Evaluates the feature flag locally, with the same code as the server (`@sheeptrack/protocol`). An unknown flag, or a flag not loaded yet, gives `false`. Until the project configuration has loaded, and in the strict exempt measurement, every flag gives its default (`false`, no variant, no payload): nothing is evaluated, fetched or sent, so no visitor is put in an A/B group without consent. The first evaluation of each known flag sends one `$feature_flag_called` event (`flag`, `enabled`, `variant`); the memory of those calls is cleared on a consent change, `identify` and `reset`. The first flag call also starts the periodic refresh.

```ts
if (flags.isEnabled('new-checkout')) renderNewCheckout();
```

### `flags.getVariant(key)`

```ts
flags.getVariant(key: string): string | undefined
```

The variant key of a multivariate flag or experiment, `undefined` when the flag is unknown or has no variant. Counts as an exposure like `isEnabled`.

### `flags.getPayload(key)`

```ts
flags.getPayload(key: string): unknown
```

The JSON payload attached to the flag (or to the evaluated variant), `undefined` when there is none.

### `flags.reload()`

```ts
flags.reload(): Promise<void> | undefined
```

Fetches the definitions again now (and, when sending is allowed, the server-side evaluation of the flags that are never shipped to browsers: those with cohort, id, e-mail or country conditions). Definitions are cached in `localStorage` (`pt_flags`) only with the persistent measurement.

### `flags.onChange(callback)`

```ts
flags.onChange(callback: () => void): () => void
```

Called after each refresh of the definitions. Returns the unsubscribe function (a no-op function before `init`). Use it to re-render: call `isEnabled` again inside the callback.

```ts
const stop = flags.onChange(() => setShowBanner(flags.isEnabled('promo')));
```

## Consent

The SDK needs the project configuration before it does anything: until it has loaded (first page load, slow or failed network), events wait in a buffer of 100 (the oldest are dropped). A failed load is retried with a growing delay (30 s, 60 s, ... up to 5 min) and at once when the browser comes back online.

### Measurement modes

The SDK is always in one of four modes, decided from the project's consent settings, the visitor's choice, and the browser signals:

| Mode | When | What happens |
|---|---|---|
| `full` | The visitor granted `analytics`. | Events are sent. Anonymous id, session, queue, user and config are kept in storage. Replay and `identify` become possible. |
| `mem` | No banner applies (no banner published, or `regions: 'eu'` and the time zone is outside the EU/EEA), or "exempt measurement" is on and the visitor has not chosen, or refused in the banner. | Events are sent, anonymously, and nothing is written to storage: the id, session and queue live in memory only. No replay, no `identify`. With exempt measurement on, this is the [strict exempt measurement](#strict-exempt-measurement). |
| `wait` | A banner applies, no valid choice yet, no exempt measurement. | Nothing is sent. Events are held (100 at most) and released when the visitor chooses. |
| `off` | The visitor refused the exempt measurement itself (`optOut()` or the banner's own control); or refused and the exempt measurement does not apply (this includes a refusal kept from before the banner was switched off); or there is no choice and the browser sends Global Privacy Control / Do Not Track while the project respects it (`respect_gpc`, on by default), with a banner or without one. | Nothing is sent, nothing is stored. |

### Strict exempt measurement

When the project turns on "exempt measurement" (in **Consent**, with or without a published banner), a visitor who has not accepted `analytics` is measured strictly, to stay within the audience-measurement exemption of the CNIL:

- only page views, clicks (`$autocapture`) and scroll depth (`$scroll_depth`) are sent, marked `$strict: true`;
- custom events (`track()`, `data-pt-event`), errors, console, network requests, web vitals, rage, dead and error clicks, `$identify` and replay are not sent; they are dropped, not held;
- no campaign parameter (`utm_*`, `gclid`, `fbclid`, `msclkid` and the like) is sent, neither as a property nor in a recorded address (query, encoded names, hash, encoded path);
- the referrer is reduced to its site (`https://news.example/`);
- flags give their default, without any request;
- the server keeps only the major browser and OS versions of these events.

The campaign of the page stays in memory: if the visitor accepts later on the same page, the full measurement resumes with it, and the page view already counted is not sent twice. With exempt measurement on, the banner adds a small "refuse audience measurement too" control after its three buttons; it has the same effect as `optOut()`. "Reject all" refuses the other categories and lets the strict measurement go on. The strict narrowing lives in the lazy `strict.js` file: if it cannot load, these events are not sent at all.

Without a banner and with exempt measurement off, the in-memory measurement sends everything as before, unless the browser sends GPC / Do Not Track (`respect_gpc`).

A stored choice is only valid while the configuration is known, younger than `validity_days` (default 180) and made on the current policy version. Otherwise it counts as no choice, and what was stored is removed.

### Categories

| Category | Effect when granted | Effect when refused or withdrawn |
|---|---|---|
| `necessary` | Always on, cannot be refused. | Not applicable. |
| `analytics` | Persistent measurement (`full` mode): ids, sessions and the event queue survive page loads. | Persistent id, session, queue, user, cached config and flags are removed; strict in-memory measurement only if the exempt mode applies. |
| `replay` | Session replay may start (it also needs `analytics`). | The recorder stops and what it holds is discarded. A `403` from the server also stops it. |
| `personalization` | `identify` works; events carry the user id; the server accepts identified events. | The user, traits and pending identify are forgotten, and queued events lose the user id and their `$identify`. |
| `marketing` | Releases third-party scripts marked `data-pt-category="marketing"`. | Nothing sent by the SDK itself; the choice is reported to `consent.onChange` and stored as proof. |

A choice is also sent to the server as a receipt (`POST /i/v1/consent`, kept until acknowledged, re-sent on the next page load if needed), and each batch and replay chunk carries the consent state so the server can re-check it.

### Blocking third-party scripts until consent

```html
<script type="text/plain" data-pt-category="marketing" src="https://example.com/pixel.js"></script>
```

When the category is granted (and the fresh configuration is loaded), the script is replaced by a real one with the same attributes, nonce and order. Any of the five categories is accepted as the value.

## HTML attributes

| Attribute | On | Effect |
|---|---|---|
| `data-pt-event="name"` | A clickable element (or an ancestor of it) | Each click sends an event named `name` (cut to 100 characters) with the `selector`, besides the `$autocapture`. The element counts as clickable for dead-click detection. |
| `data-pt-mask` | Any element | Its text is masked in the replay, with the labels of the `<input>` buttons in it. |
| `data-pt-block` | Any element | Not recorded in the replay, and clicks inside it are not captured at all. |
| `data-pt-category="analytics"` | `<script type="text/plain">` | The script runs only once that consent category is granted. |
| `data-pt-consent-open` | A link or button | A click reopens the banner and replaces the floating "Manage my cookies" button. |
| `data-pt-consent` | Set by the SDK | The banner's host element (a Shadow DOM). Do not use it in your markup. |
| `data-pt-consent-manage` | Set by the SDK | The floating button's host element. Do not use it in your markup. |

The banner takes the page's font and colors. Override with CSS variables on `:root`: `--pt-primary`, `--pt-primary-text`, `--pt-bg`, `--pt-text`, `--pt-border`, `--pt-font`, `--pt-radius` (the dashboard's style settings win over them). Escape closes the banner without recording a choice; silence counts as a refusal.

## Reserved events

Event names starting with `$` belong to the SDK and the server. Do not send your own.

| Event | Sent when | Properties |
|---|---|---|
| `$pageview` | `init`, then each URL change (History API, `popstate`). The same cleaned URL twice in a row is sent once. | The [standard properties](#event-properties). `referrer` is the previous page of the app, or `document.referrer` on the first one. `$replay`: whether the session is recorded (`on`) or why not (`disabled`, `no_consent`, `no_banner`, `out_of_region` when the banner is only shown in the EU and the visitor is elsewhere, `not_sampled`, `trigger_not_met`, `paused`, `script_blocked` when the recorder script could not load or start); also sent on the next event after it changes. Absent until the project configuration has loaded. |
| `$autocapture` | Each trusted click (not on a `data-pt-block` element). Never records text. | `selector` (4 levels, tag + `#id` or first plain class, 120 characters), `x`, `y` (document coordinates), `doc_w`, `doc_h`, `tag`, `pt_event` (the `data-pt-event` name). |
| `$rageclick` | 3 clicks within 1 s and 30 px of each other. | `selector`, `x`, `y`, `doc_w`, `doc_h`, `count`. |
| `$deadclick` | A click on a link, button, `summary`, `[role=button]` or `[data-pt-event]` that changes nothing in the DOM and navigates nowhere within 1 s. Links that open another tab or download, `mailto:`, `tel:` and `#` links are skipped. | `selector`, `x`, `y`, `doc_w`, `doc_h`. |
| `$errorclick` | A `$error` within 1 s after a click. | The click's position properties, plus `fingerprint` and `type` of the error. |
| `$error` | An uncaught error or unhandled promise rejection. | `message` (500 characters), `stack` (4000), `type` (100), `fingerprint`, `release`, `filename`. E-mail addresses, Bearer tokens and JWTs are replaced in text; sensitive URL parameters are removed. |
| `$scroll_depth` | Once per page view, when the tab is hidden, the page is left, or the route changes; sent again with `resumed: true` only if the reader later goes deeper. | `max_pct` (0 to 100), `doc_h`, `viewport_h`, `url`, `resumed`. |
| `$web_vitals` | The tab is hidden or the route changes, when at least one measure exists. | `lcp` (ms), `inp` (ms), `cls`. |
| `$network` | Each `fetch` or XHR except those to your SheepTrack host. | `method`, `url` (cleaned; path segments that look like identifiers or credentials become `:id`: numbers, UUIDs, long hex strings, JWTs, e-mail addresses and opaque tokens), `status` (0 on a network error), `duration_ms`, `size` (from `Content-Length`). No headers, no bodies. |
| `$console` | A console call at an enabled level. | `level`, `message` (500 characters, redacted like errors). |
| `$feature_flag_called` | First evaluation of a flag (see `flags.isEnabled`). | `flag`, `enabled`, `variant`. |
| `$identify` | `identify`. Always sent, never sampled. | Top level: `anonymous_id` and `traits`. |

The server also understands `$screen` (sent by the [Android SDK](sdk-android.md)); `$session_end` is sent by Android only.

## Event properties

Every event carries these in `props`:

| Property | Value |
|---|---|
| `url` | Current page URL, cleaned (no credentials, no sensitive parameters). |
| `referrer` | Previous page of the app, or the cleaned `document.referrer`. |
| `lang` | `navigator.language`. |
| `viewport_w`, `viewport_h` | Size of the viewport. |
| `platform` | `web`. |
| `app_version` | The `release` option. |
| `utm_*` | The `utm_` parameters of the landing page (at most 10, 200 characters each). A new campaign replaces the old one. In `full` mode they are kept for the tab's session in `sessionStorage` so a full page load still carries the campaign. |

The server adds `browser`, `browser_version`, `os`, `os_version` (from the User-Agent, only when missing) and `country` (GeoIP; the IP itself is never stored).

## Caps and limits

All values are read from the code.

| What | Limit |
|---|---|
| In-memory queue | 2000 events; beyond that the oldest is dropped. |
| Saved queue (`pt_q` in `localStorage`) | 2000 events and about 1.5 MB of JSON; the oldest half is dropped until it fits. Saved at most once a second, and on page hide. |
| Events held before the configuration or the choice is known | 100; the oldest is dropped. |
| Events per request | 100 (25 per `sendBeacon` at page close). The server accepts at most 1000 and 1 MiB compressed: see the [protocol limits](ingestion-protocol.md#limits). A request over 1 MiB gets a 413, which is final: the SDK drops that batch. Keep properties small. |
| Event ids already sent, remembered to avoid re-sending from another tab | 5000 |
| `$error` | Burst of 20, then 1 more every 30 s. Message 500, stack 4000, type 100 characters. |
| `$network` | Burst of 200, then 1 every 5 s. |
| `$console` | Burst of 100, then 1 every 10 s. Joined arguments are cut at 2000, then the message at 500 characters. |
| Clicks (`$autocapture` and the frustration events) | Burst of 500, then 1 every 2 s. |
| Session | Ends after 30 minutes without an event. A tab that wakes up after that joins the session another tab kept alive, or starts a new one. |
| Flag definitions | Refreshed every `flagsPollMs` (30 s) while the tab is visible. |
| Project sampling | `sampling.sessions` (the session is wholly in or out) and `sampling.events` (each event) from the project configuration. `$identify` is not subject to event sampling (session sampling still applies). |
| Retry back-off | 1 s, 2 s, 4 s ... up to 5 min, with random jitter, and `Retry-After` when larger (capped at 5 min). Network errors, 429 and 5xx are retried; any other status is final. |
| Configuration load | 5 attempts per round, then a new round after 30 s, 60 s ... up to 5 min. |
| Consent receipt | 6 attempts per page; kept as pending and re-sent on the next page load. |
| Server quotas | Monthly event, replay storage and replay session quotas of the plan answer 429 with `Retry-After: 3600`; the SDK retries. |

Storage keys, when written: `pt_consent` (the choice, always written when you choose), `pt_id` (anonymous id), `pt_s` (session), `pt_q` (queue), `pt_u` (user), `pt_cfg` (cached configuration, trusted for one day at most: an older, future-dated or unstamped copy is ignored), `pt_flags` (flag definitions) in `localStorage`; `pt_utm` in `sessionStorage`. Without the `analytics` choice only `pt_consent` can exist.

## Offline and page close

- **Offline or server down**: events stay in the queue. A request that fails is retried with the back-off above, without limit, until it is accepted or consent is withdrawn (a batch prepared before a withdrawal is never sent after it); the browser's `online` event wakes the retries at once. In `full` mode the queue is also saved to `localStorage` so it survives a reload or a closed tab, and is sent on the next page (other tabs share it, with no duplicates). In `mem` mode, closing the tab loses what was not sent.
- **Tab hidden or page closing** (`visibilitychange` to hidden, `pagehide`): the queue is saved, the replay buffer and the queued events are sent with `navigator.sendBeacon` (events in groups of 25, plain text, not compressed). A beacon the browser refuses leaves the events in the queue and in storage for the next page. In `full` mode, while the consent receipt has not been acknowledged, events and replay chunks are only saved, so the receipt reaches the server first.
- **Answers that drop a batch**: the SDK stops retrying after any answer other than a network error, 429 or 5xx. A 400, 401, 403 or 413 means the batch is dropped, not retried, and the next one is sent. A revoked key or a refused origin therefore costs one dropped batch per attempt, not an infinite retry.
- **Compression**: bodies are gzip-compressed when the browser has `CompressionStream`, plain text otherwise; the server accepts both.

## Session replay

Replay is configured in the dashboard (project settings), not in `init`. It starts only when all of these hold: the project enables it, the visitor granted `replay` and `analytics` (`full` mode), the session is inside the project's session and replay sample rates (or a trigger fires: error, a named event, or a URL pattern), and `replay.pause()` was not called.

- **Masking**: every input is masked by default (`mask.all_inputs`), plus passwords, e-mail, phone and similar types. `data-pt-mask` masks text; `data-pt-block` and the project's block selector remove elements. Other page content is recorded unless you mask or block it. Sensitive attributes, e-mail addresses, JWTs and credentials in URLs are scrubbed in the browser before anything leaves.
- **Chunks**: sent every 5 s or when about 1 MB would travel (2 MB raw). Up to 20 chunks wait during an outage; beyond that the newest are dropped, and a new full snapshot is taken once there is room. A full snapshot is taken at the start and at least every 2 minutes.
- **403**: the server refused the replay (no replay consent, or replay disabled): the recorder stops, discards its data, and stays paused until `replay.resume()` or a reload.
- Canvas content and cross-origin iframes are opt-in project settings: see [replay-canvas.md](replay-canvas.md) and [install.md](install.md).

## No-code tools

The script tag works on any site that lets you add code to `<head>`. The dashboard (Settings > Installation) shows these steps with your key filled in.

- **WordPress and WooCommerce**: Plugins > Add Plugin, install WPCode, then Code Snippets > Header & Footer, paste the tag in **Header** and save. WooCommerce cart and checkout are WordPress pages, so they are covered.
- **Shopify**: Online Store > Themes > "…" > Edit code, paste the tag before `</head>` in `layout/theme.liquid`. The checkout, thank you and order status pages do not run theme code, so the tag does not see purchases.
- **Webflow**: Site settings > Custom code > Head code, save and publish. Needs a paid Site plan or a paid Workspace.
- **Google Tag Manager**: GTM strips `data-*` attributes from script tags, so use a Custom HTML tag (trigger All Pages) that creates the element in JavaScript:

```html
<script>
  (function () {
    var s = document.createElement('script');
    s.src = 'https://YOUR-HOST/sdk/sheeptrack.js';
    s.setAttribute('data-key', 'pk_xxx');
    s.setAttribute('data-host', 'https://YOUR-HOST');
    document.head.appendChild(s);
  })();
</script>
```

With the default consent banner, a visit only counts after the visitor accepts it, including your own test visit.

## Framework recipes

In all cases, call `init` once, in the browser, before your app renders. The SDK follows the History API, so client-side route changes produce `$pageview` with no router plugin.

### Angular

```ts
// src/main.ts
import { bootstrapApplication } from '@angular/platform-browser';
import { init } from '@sheeptrack/web';
import { AppComponent } from './app/app.component';
import { appConfig } from './app/app.config';

init('pk_xxx', { host: 'https://analytics.example.com' });
bootstrapApplication(AppComponent, appConfig);
```

With Angular SSR, `main.ts` also runs on the server; `init` returns at once there. Components can call `track` directly.

### React (Vite)

```tsx
// src/main.tsx
import { createRoot } from 'react-dom/client';
import { init, track } from '@sheeptrack/web';
import { App } from './App';

init(import.meta.env.VITE_ST_KEY, { host: import.meta.env.VITE_ST_HOST });
createRoot(document.getElementById('root')!).render(<App />);

// in a component
<button onClick={() => track('cta_click')}>Start</button>
// or, with no code
<button data-pt-event="cta_click">Start</button>
```

### Next.js

Use `instrumentation-client.ts` at the root of the project (or in `src/`): Next.js runs it in the browser before the app hydrates. It never runs on the server.

```ts
// instrumentation-client.ts
import { init } from '@sheeptrack/web';

init(process.env.NEXT_PUBLIC_ST_KEY!, { host: process.env.NEXT_PUBLIC_ST_HOST! });
```

Call `track` from Client Components (`'use client'`) or event handlers. App Router navigations use the History API, so `$pageview` is sent. If you prefer a component, call `init` in a `useEffect` of a Client Component mounted once in the root layout.

### Vue

```ts
// src/main.ts
import { createApp } from 'vue';
import { init } from '@sheeptrack/web';
import App from './App.vue';
import router from './router';

init(import.meta.env.VITE_ST_KEY, { host: import.meta.env.VITE_ST_HOST });
createApp(App).use(router).mount('#app');
```

### Nuxt

```ts
// plugins/sheeptrack.client.ts (app/plugins/ in Nuxt 4). The .client suffix loads it in the browser only.
import { init } from '@sheeptrack/web';

export default defineNuxtPlugin(() => {
  const { stKey, stHost } = useRuntimeConfig().public;
  init(stKey, { host: stHost });
});
```

Define `runtimeConfig.public.stKey` and `runtimeConfig.public.stHost` in `nuxt.config.ts`.

### Astro

```astro
---
// src/layouts/Base.astro
---
<script>
  import { init } from '@sheeptrack/web';
  init(import.meta.env.PUBLIC_ST_KEY, { host: import.meta.env.PUBLIC_ST_HOST });
</script>
```

`<ClientRouter />` navigations go through the History API and are tracked.

### Server-side rendering and static generation

Importing the package on a server is safe: it touches no browser API at import time, and every function is a no-op without `window` (checked on Node 24: `init` returns without doing anything, `track` and `identify` are ignored, `flags.isEnabled` returns `false`, `consent.get()` returns `null`). Two rules:

- Call `init` in code that runs in the browser (entry file, `useEffect`, a `.client` plugin). If it only ever runs on the server, nothing is measured.
- Do not rely on `flags.isEnabled` for the first render: on the server it is `false`, in the browser it is the real value, which causes a hydration mismatch. Render flag-dependent UI after mount, or from `flags.onChange`.

For server-side events (a webhook, a job), use the [ingestion protocol](ingestion-protocol.md) directly.

### Content Security Policy and proxies

Allow `connect-src https://YOUR-HOST` and, with the script tag, `script-src https://YOUR-HOST`. The replay and banner chunks load from the same place as the main file, with `import()`, so the browser fetches them in CORS mode: the instance answers `/sdk/` with `Access-Control-Allow-Origin: *` (and `Cross-Origin-Resource-Policy: cross-origin`). A CDN or proxy in front of `/sdk/` must keep these headers. The banner is built with `textContent` and `createElementNS` (no `innerHTML`), so it works with Trusted Types. To serve the SDK and the collection from your own domain (against ad blockers), proxy `/sdk/` and `/i/v1/` and forward the `Origin` header and the client IP (set `TRUST_PROXY` on the instance, see [install.md](install.md)); otherwise the origin check and the rate limits see the proxy.

## Troubleshooting

Start with the doctor, which checks the key, the origin, the consent configuration and whether a first event arrived, and prints the fix for each failure:

```bash
curl "https://YOUR-HOST/i/v1/doctor?key=pk_xxx&origin=https://www.example.com"
```

Then open the browser's Network panel and look for `POST /i/v1/events`.

| Symptom | Likely cause and fix |
|---|---|
| No request at all | `init` was not reached: no `window` (SSR), a blank `host`, or an error before it. Without `data-key`, the script tag does not initialize. `track` before `init` is ignored. |
| Only `GET /i/v1/config`, no `events` request | `wait` or `off` mode: a banner applies and the visitor has not chosen, or the browser sends GPC / Do Not Track. Test in a private window and accept; check **Consent** in the dashboard. Events are held (100 at most) until a choice exists. |
| Events arrive only after a delay | They are sent after `batchInterval` (5 s) or 20 events. Reload and look at the Network panel after 5 s. |
| `403` "Origin not allowed" | The page origin is not in the project's **Allowed origins** (each of `https://example.com`, `https://www.example.com` and `http://localhost:5173` is its own origin; wildcards like `https://*.example.com` work). The batch is dropped, not retried. |
| `401` "Invalid api key" | Wrong, mistyped or revoked key. Copy it from **Settings > Installation**. The batch is dropped. |
| `429` | Rate limit or monthly quota. The SDK waits for `Retry-After` and retries; check **Usage and plan** if it lasts. |
| `413` | A request over 1 MiB compressed. Reduce the size of your properties; the batch is dropped. |
| Requests blocked | An ad blocker or a CSP. Serve the SDK and `/i/v1` from your own domain, and fix `connect-src`. |
| Pageviews missing on route changes | `pageviews: false`, or the router does not use the History API (hash-only routing without `#/` routes). |
| Pageviews with the wrong or missing URL parameters | The parameter is in the sensitive list: see the [options](#init-options), or rename it. |
| `identify` has no effect | It needs the `personalization` and `analytics` consent. Check `consent.get()`; before consent it is pending. |
| Some events are missing in the project | Project sampling (`sampling.events`, `sampling.sessions`) or a monthly quota; the dashboard's Usage page shows both. |
| No replays | The visitor did not grant `replay`, the project's replay is off or its sample rate is low, or the server answered 403. Test with `replay.resume()` and look at `POST /i/v1/replay/.../chunks`. If `replay.js` itself fails with a CORS error in the console, a proxy or CDN in front of `/sdk/` drops `Access-Control-Allow-Origin`. |
| `init` options ignored | A first `init` already ran (a second call is ignored). Check for a duplicate script tag and an npm import. |
| Console events missing | Without the `console` option, only the project's levels apply (default warn and error), and only after the configuration loaded. |
