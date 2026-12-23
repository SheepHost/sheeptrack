# Ingestion protocol (`/i/v1`)

The HTTP interface that the SDKs use to send data to a SheepTrack instance. Read this page to write your own client (a server-side job, a webhook, another platform). It is taken from `apps/server/src/ingest`, `apps/server/src/app.ts` and the shared types in `packages/protocol/src/index.ts` (`@sheeptrack/protocol`, MIT), which are the contract between the server and every SDK. The SDK references are [sdk-web.md](sdk-web.md) and [sdk-android.md](sdk-android.md).

A test (`packages/sdk-web/test/docs.test.ts`) checks that every route of the ingestion controller and every limit constant named here is still in the code. Keep the headings and tables in the same shape when you edit it.

## Contents

- [Overview](#overview)
- [Authentication and origins](#authentication-and-origins)
- [Request format](#request-format)
- [Endpoints](#endpoints)
- [Events](#events)
- [Consent](#consent-protocol)
- [Replay chunks](#replay-chunks)
- [Configuration and feature flags](#configuration-and-feature-flags)
- [Errors and retries](#errors-and-retries)
- [Limits](#limits)
- [Minimal clients](#minimal-clients)

## Overview

| Endpoint | Method | Purpose | Success |
|---|---|---|---|
| `/i/v1/events` | POST | A batch of events | 202 |
| `/i/v1/consent` | POST | A consent receipt | 202 |
| `/i/v1/replay/{sessionId}/chunks` | POST | A chunk of a web (DOM) replay | 202 |
| `/i/v1/replay/{sessionId}/frames` | POST | A chunk of a mobile (screenshot) replay | 202 |
| `/i/v1/config` | GET | The project's remote configuration | 200 |
| `/i/v1/flags/definitions` | GET | Feature flag definitions to evaluate on the client | 200, or 304 |
| `/i/v1/flags` | POST | Server-side evaluation of the flags | 200 |
| `/i/v1/doctor` | GET | Installation check | 200 |

Every route is public (no session, no cookie) and write-only: the project's public key (`pk_...`) can send data and read the configuration, nothing else. Reading data uses the [REST API](api.md) with a private key.

## Authentication and origins

- **Key**: the public key of the project, shown in the dashboard under **Settings > Installation**. For `events`, `consent` and `flags` send it as `api_key` in the JSON body; for the other routes, and as a fallback for those three, as the `key` query parameter. When both are present the body wins. A key must start with `pk_` and be at most 100 characters. A rotated key keeps working until the end of its overlap period.
- **Web (browsers)**: the browser adds an `Origin` header. It must match one of the project's **Allowed origins**: an exact origin (`https://www.example.com`), a subdomain wildcard (`https://*.example.com`), or `*`. Otherwise the answer is `403 Origin not allowed`.
- **Mobile and servers (no `Origin`)**: send `X-App-Id: com.example.app`, which must be in the project's **Mobile app identifiers**. A request with neither `Origin` nor `X-App-Id` is accepted only when the project has no allowed origin and no app identifier at all (development). A server-side client therefore sends `X-App-Id` with an identifier you registered for it.
- **CORS**: every route answers preflight (`OPTIONS`, 204) for any origin, with `Access-Control-Allow-Methods: GET, POST`, allowed headers `Content-Type, X-Seq, X-App-Id, If-None-Match` and exposed headers `ETag, Retry-After`. No credentials are involved, and the origin check above is what protects the project.
- A suspended organization gets `403 Organization suspended`.

## Request format

- **Body**: JSON, UTF-8. The content type is ignored (the web SDK sends `text/plain` to avoid a CORS preflight).
- **Compression**: a gzip body is detected by its first two bytes (`1f 8b`), whatever `Content-Encoding` says (it is optional). A plain body is accepted too. The size limits apply to the compressed body as sent, and a second cap applies once inflated: see [Limits](#limits).
- **Ids**: an event `id` is a UUID (36 characters, any version; the SDKs send UUIDv7, which sorts by time). It is the idempotency key: sending the same event again changes nothing.
- **Timestamps**: ISO 8601 strings (`2026-12-09T10:15:00.000Z`) for events; epoch milliseconds for replay chunks.
- **Text**: strings must not contain a NUL character or a lone UTF-16 surrogate; an event that does is refused.

## Endpoints

### `POST /i/v1/events`

```json
{
  "api_key": "pk_xxx",
  "sent_at": "2026-12-09T10:15:05.000Z",
  "consent": { "id": "c-123", "version": 3, "categories": { "necessary": true, "analytics": true } },
  "batch": [
    {
      "id": "0193b0c2-7a5e-7c1a-9d42-5b1e0f3a8c11",
      "event": "plan_selected",
      "ts": "2026-12-09T10:15:00.000Z",
      "distinct_id": "anon_0193b0c2-7a50-7e11-8a01-9c4f2d7e6b30",
      "session_id": "0193b0c2-7a50-7e11-8a01-9c4f2d7e6b31",
      "environment": "prod",
      "props": { "plan": "pro", "url": "https://www.example.com/pricing", "platform": "web" }
    }
  ]
}
```

- `batch` must be an array of at most 1000 events, otherwise `400` (not an array) or `413` (too many). The key is required (`api_key` in the body, or `?key=`); `sent_at` and `consent` are optional but see [Consent](#consent-protocol).
- Each event is validated alone. An invalid one is counted in `rejected` and the rest of the batch is kept.
- Answer: `202` with `{ "accepted": 1, "duplicates": 0, "rejected": 0 }`. `duplicates` counts events already stored (same id: a retry). `rejected` counts invalid events and identified events refused for lack of consent. Retrying a whole batch is always safe.
- The server fills `browser`, `browser_version`, `os`, `os_version` from the User-Agent when `props.platform` is absent or `web` and the props do not already have them, and `country` from the client address (the address itself is never stored).
- Strict exempt measurement: an event with `props.$strict: true`, and every event of a visitor who has not accepted analytics on a project whose served banner turns exempt measurement on, is narrowed before it is stored. Only `$pageview`, `$screen`, `$autocapture` and `$scroll_depth` are kept (other types count as `rejected`); `browser_version` and `os_version` keep their major part; prop names and URLs lose campaign parameters (`utm_*`, `gclid`, `fbclid`, `msclkid` and other ad click ids, also encoded or in the hash); `referrer` is cut to its site (`https://news.example/`). The mark can only narrow: `$strict: false` changes nothing. An event your own server declares (no `Origin` header, no `consent`, no `session_id`, no `platform`, `url` or `screen` prop) is not a measurement of a visitor's device: it is stored as it is. Whether you may send it is between you and your customer.

### `POST /i/v1/consent`

```json
{ "api_key": "pk_xxx", "consent_id": "c-123", "policy_version": 3, "choices": { "analytics": true, "replay": false }, "source": "banner" }
```

Records a consent receipt. See [Consent](#consent-protocol). Answer: `202` with `{ "id": "..." }`.

### `POST /i/v1/replay/{sessionId}/chunks` and `/frames`

See [Replay chunks](#replay-chunks). Answer: `202` with `{ "stored": true }`, or `{ "duplicate": true }` when that chunk number already exists.

### `GET /i/v1/config?key=pk_xxx`

The project's [remote configuration](#configuration-and-feature-flags). `Cache-Control: public, max-age=30`. It does not use the per-key request budget.

### `GET /i/v1/flags/definitions?key=pk_xxx&env=prod`

The flags an SDK may evaluate itself, as `{ "flags": [...], "etag": "\"...\"" }`. `env` is `prod` or `dev` (anything else: the project's default environment). The answer has an `ETag`; send it back in `If-None-Match` to get `304` with no body. Flags that depend on a cohort, a user id, an e-mail or the country are never listed: ask `POST /i/v1/flags` for those.

### `POST /i/v1/flags`

```json
{ "api_key": "pk_xxx", "distinct_id": "user-42", "environment": "prod", "properties": { "plan": "pro" } }
```

Answer `200`: `{ "flags": { "new-checkout": { "enabled": true, "variant": "b", "payload": { "x": 1 } } } }`, for every active flag of the project, cohorts resolved on the server. `distinct_id` (1 to 200 characters) is required, `properties` must be an object. The ids and e-mail used by flag conditions come from the evaluated `distinct_id` and the stored traits, never from `properties`, and the country from the client address. This route has stricter limits (see [Limits](#limits)).

### `GET /i/v1/doctor?key=pk_xxx&origin=https://www.example.com`

Checks the key, the origin, the consent configuration and whether an event has arrived. Answer: `{ "ok": boolean, "checks": [{ "id", "ok", "message", "fix"? }] }`, `Cache-Control: no-store`. Use it first when nothing arrives.

## Events

| Field | Type | Rule |
|---|---|---|
| `id` | string | Required. A UUID, 36 characters at most. Idempotency key. |
| `event` | string | Required, 1 to 200 characters. Names starting with `$` are reserved (below). |
| `ts` | string | Required, ISO 8601, 40 characters at most. A time more than 1 hour in the future, or before 2000-01-01, is replaced by the server's time. |
| `distinct_id` | string | Required, 1 to 200 characters. The anonymous id, or your user id once identified. |
| `session_id` | string | Optional, 1 to 200 characters. Events with the same value form a session. |
| `environment` | `"prod"` or `"dev"` | Optional. Default: the project's default environment. |
| `identified` | boolean | Optional. `true` when `distinct_id` is a user id: needs the `personalization` consent. |
| `anonymous_id` | string | On `$identify` only: the anonymous id being merged into `distinct_id`. The first link of an anonymous id wins. |
| `traits` | object | On `$identify` only: person traits, merged into the person. |
| `props` | object | Free properties. |

Reserved property names (the dashboard reads them): `url`, `screen` (mobile screen name), `referrer`, `utm_*`, `lang`, `viewport_w`, `viewport_h`, `os`, `os_version`, `browser`, `browser_version`, `device_model`, `platform` (`web`, `android`, `ios`, `capacitor`, `flutter`), `app_version`, `app_build`, `network`, `orientation`.

Reserved event names: `$pageview`, `$screen`, `$autocapture`, `$identify`, `$error`, `$feature_flag_called`, `$web_vitals`, `$rageclick`, `$deadclick`, `$errorclick`, `$scroll_depth`, `$network`, `$console` and, from the Android SDK, `$session_end`. Their properties are listed in [sdk-web.md](sdk-web.md#reserved-events) and [sdk-android.md](sdk-android.md). What the server does with some of them:

- `$identify`: creates or updates the person with `traits` and links `anonymous_id` to `distinct_id`. It is refused without the `personalization` consent.
- `$error`: the server computes the issue `fingerprint` (type, normalised message and first stack frame) when `props.fingerprint` is missing, and groups the events into an issue. Send `message`, `stack`, `type` and, if you have it, `release` or `app_version`.
- `$rageclick`, `$deadclick`, `$errorclick`, `$error`: counted on the session (frustration score).
- `$pageview` and `$screen`: the first one of a session sets its entry page (`url` or `screen`). Their `$replay` property (`ReplayState` in the protocol package: `on`, or why the SDK does not record) is kept on the session, the value of the newest event winning; the session page uses it to say why a replay is missing.

Do not invent `$` names for your own events.

## Consent protocol

Every batch can carry `consent: { id, version, categories }`, the visitor's state at the time (the type is `ConsentState` in the protocol package). The categories are `necessary`, `analytics`, `replay`, `personalization`, `marketing`.

The server checks it for the two things that are personal:

- **Identified events** (`identified: true` or `$identify`) are kept only if `categories.personalization` is `true`. Otherwise they are dropped and counted in `rejected`. The rest of the batch is kept.
- **Replay chunks** need `categories.replay`: `403 Replay consent missing` otherwise.

When the project has a published consent banner, the claim must also be backed by a receipt: the latest receipt of that `id` (sent with `POST /i/v1/consent`) must grant the category, be younger than the policy's validity (180 days by default) and be on the current policy version or later. Without a banner, the server trusts the claim, because consent is handled outside SheepTrack. A client that has no choice yet sends no `id`, which counts as a refusal.

Receipt fields: `consent_id` (a string of 1 to 100 characters, chosen by the client, keep it stable per visitor), `policy_version` (integer from 0 to 2147483647; it cannot be newer than the published policy), `choices` (a map from category to boolean; unknown categories are refused) and `source` (`banner`, `api`, `sheet` or `withdraw`). A `withdraw` receipt cannot grant anything. Send the receipt before the events that rely on it, and keep retrying it until it is accepted.

## Replay chunks

- **Web (DOM)**: `POST /i/v1/replay/{sessionId}/chunks?key=pk_xxx&seq=0`. The body is `DomChunk`: `{ distinct_id, consent, first_ts, last_ts, events }`, where `events` are rrweb events, already masked in the browser. `first_ts` and `last_ts` are epoch milliseconds.
- **Mobile**: `POST /i/v1/replay/{sessionId}/frames?key=pk_xxx&seq=0`. The body is `FramesChunk`: the same fields plus `frames` (`{ ts, w, h, mime: "image/webp" | "image/jpeg", data }`, base64, already masked on the device) and `events` (`touch`, `screen`, `orientation`, `log`, `error`, `network`).
- `sessionId` is the `session_id` of the events: 1 to 200 characters among letters, digits, `_`, `.` and `-` (and not `.` or `..`).
- `seq` is the chunk number, from 0, as plain decimal digits (0 to 1000000). It can also be sent as the `X-Seq` header, which wins. A number that was already stored answers `{ "duplicate": true }`, so a retry is safe. Number the chunks of a session without gaps if you want playback to be complete, and never reuse a number for other content.
- The first chunk of a session (`seq` 0) is where playback can start. Later, a chunk that holds a new checkpoint (a full snapshot with its meta event for DOM, at least one screenshot for frames) lets the player start there too.
- Gzip the body. The consent of the visitor (`consent` in the body) must grant `replay`. A project that disabled replay answers `403 Replay is disabled for this project`.
- Replay limits: the monthly replay storage and replay session quotas of the plan, and the optional per-project monthly replay quota, answer `429` with `Retry-After: 3600`.
- A refused chunk (replay disabled, consent missing, too large once decompressed, quota) is written on its session when the session already exists (at most once per session and reason), so the session page can give the reason. A refused chunk never creates a session.

## Configuration and feature flags

`GET /i/v1/config` returns `RemoteConfig`:

| Field | Meaning |
|---|---|
| `project_id` | Project identifier. |
| `environment_default` | `prod` or `dev`: applied to events without `environment`. |
| `sampling` | `{ events, sessions }`, each from 0 to 1. Clients are expected to keep that share of the sessions (the whole session in or out) and of the events. |
| `replay` | `enabled`, `sample_rate`, `triggers` (`on_error`, `events`, `url_patterns`), `mask` (`all_inputs`, `text_selector`, `block_selector`, `ignore_url_params`), `wifi_only`, `console`, `canvas`, `cross_origin_iframes`, `iframe_parent_origins`. Both SDKs read `triggers` the same way: a session outside `sample_rate` (but inside `sampling.sessions`) is recorded once a trigger fires: `on_error: true` and an `$error`, an event named in `events`, or a page (web: path and query) or screen name (Android) matching one of the `url_patterns`. A pattern is a glob on the whole value: `*` matches any run of characters, everything else is literal, and a pattern over 200 characters never matches. Anything but a list of strings is ignored. |
| `consent` | `null` when the project has no published banner (a project created through the API or the dashboard starts with the default CNIL-aligned banner already published as version 1, so this is only the case for older projects or once the banner is switched off). Otherwise `enabled`, `version`, `exempt_analytics`, `respect_gpc`, `validity_days`, `regions` (`eu` or `always`), `categories`, `texts` (per language code such as `de` or `pt-BR`, the SDK picks the closest one to the visitor's, else English: `{days}` in `body` is replaced by `validity_days`; with exempt measurement on, `body` ends with a sentence saying what goes on without consent and `refuse_measurement` labels the banner's own control to refuse it) and `style`. |
| `measurement` | Only when `consent` is `null` but a banner was published and then switched off: `{ exempt_analytics, respect_gpc, validity_days }`, the settings the measurement without a banner follows. Absent otherwise. |
| `flags_etag` | ETag of the flag definitions, to know when to fetch them again. |

Flags are evaluated with the shared code of `@sheeptrack/protocol` (`evaluateFlag`), so a client written in JavaScript can reuse it and get the same result as the server; other languages port it from `packages/protocol/src/flags.ts`, which has test vectors (`gen-vectors.ts`).

## Errors and retries

| Status | Meaning | What a client does |
|---|---|---|
| 202, 200, 304 | Accepted. | Done. |
| 400 | Invalid body (not JSON, invalid gzip, `batch` not an array, invalid chunk, bad `seq` or session id, bad consent receipt). | Final. Fix the request; do not retry as is. |
| 401 | Unknown, mistyped or revoked key. | Final. Stop sending with this key. |
| 403 | Origin or app id not allowed, organization suspended, replay disabled or replay consent missing. | Final for that request. |
| 413 | Body over the size limit, or over 1000 events. | Final. Split the batch or send less. |
| 429 | Per-IP, per-key or flags rate limit, or a monthly quota. Has a `Retry-After` header in seconds. | Retry after that delay. |
| 5xx, network error | Server or network trouble. | Retry with exponential backoff. |

The body of an error is JSON with `statusCode`, `message`; a 429 also has `retryAfter`. An unknown key is answered 401 (from a cache, so it costs no budget), not 429, so that clients do not retry a wrong key for ever.

The official SDKs retry network errors, 429 and 5xx with a delay that starts at 1 s, doubles up to 5 minutes, has random jitter and respects `Retry-After`; any other status is final. Because events are deduplicated by `id` and replay chunks by `seq`, a retry never creates a duplicate.

## Limits

| What | Limit |
|---|---|
| `eventBatchBytes` (`LIMITS` in the protocol package) | 1,048,576 bytes (1 MiB): size of a body of `events`, `consent` or `flags` as received (compressed if it is). A larger one gets 413. |
| Inflated size of those bodies | 2 MiB (twice `eventBatchBytes`): a gzip body that inflates beyond gets 413. |
| `MAX_BATCH_EVENTS` | 1000 events per batch. The web SDK sends at most 100 (25 when the page closes). |
| `replayChunkBytes` | 2,097,152 bytes (2 MiB) per replay chunk as received. |
| Inflated replay chunk | 8 MiB. The SDKs flush at about 1 MB. |
| `MAX_SEQ` | Replay chunk numbers go from 0 to 1,000,000. |
| Event strings | `id` 36, `event` 200, `distinct_id` 200, `session_id` 200, `anonymous_id` 200, `ts` 40 characters. |
| Key | 100 characters, starts with `pk_`. |
| `consent_id` | 100 characters. |
| Requests per IP | 200 per second sustained, burst 400, on every `/i/v1` route (an IPv6 address counts by its /64 block). Behind a reverse proxy, set `TRUST_PROXY` on the instance, or every client shares the proxy's address. |
| Callers without a known key | 20 per second sustained, burst 50 per IP, for the lookup of a key not seen recently and for the parsing of bodies. |
| Requests per key | 100 per second by default (burst 200); the plan can change it (`ingest_rps`, shared by the organization). `config` and `flags/definitions` do not count. |
| `POST /i/v1/flags` | 3 per second per IP (burst 30), 100 per second per key (burst 200), 1 per second per `distinct_id` (burst 10). |
| `GET /i/v1/doctor` | 3 per second per IP (burst 6). |
| Monthly quotas | Events, replay storage and replay sessions of the plan, plus the optional per-project replay session quota: 429 with `Retry-After: 3600`. |
| Caches | Project data, consent configuration: 30 s; flag definitions: 10 s. A change in the dashboard reaches the clients within that time; project settings (allowed origins, sampling, replay) apply at once on the replica that saved them. |

## Minimal clients

Shell:

```bash
curl -X POST "https://YOUR-HOST/i/v1/events" \
  -H "X-App-Id: com.example.backend" \
  -H "Content-Type: application/json" \
  -d '{"api_key":"pk_xxx","batch":[{"id":"0193b0c2-7a5e-7c1a-9d42-5b1e0f3a8c11","event":"invoice_paid","ts":"2026-12-09T10:15:00Z","distinct_id":"user-42","props":{"amount":49}}]}'
# {"accepted":1,"duplicates":0,"rejected":0}
```

`distinct_id` is a user id here but `identified` is not set, so no consent is needed: the event is stored as a plain event of that id. To attach it to the identified person, send `identified: true`, which needs a `consent` with `personalization` granted (and a matching receipt when the project has a banner).

Node 24 (gzip, retries, stable ids):

```ts
import { gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';

type Ev = { id: string; event: string; ts: string; distinct_id: string; props?: Record<string, unknown> };

export async function send(host: string, key: string, appId: string, batch: Ev[]): Promise<void> {
  const body = gzipSync(JSON.stringify({ api_key: key, sent_at: new Date().toISOString(), batch }));
  for (let attempt = 0; ; attempt++) {
    let res: Response | undefined;
    try { res = await fetch(host + '/i/v1/events', { method: 'POST', body, headers: { 'x-app-id': appId, 'content-type': 'text/plain' } }); } catch { /* network error: retry */ }
    if (res && res.status < 300) return;
    if (res && res.status !== 429 && res.status < 500) throw new Error('refused: ' + res.status); // 400, 401, 403, 413 are final
    const wait = Math.max(Number(res?.headers.get('retry-after')) * 1000 || 0, Math.min(300_000, 1000 * 2 ** attempt));
    await new Promise((r) => setTimeout(r, wait));
  }
}
// ids must stay the same when the batch is retried: build the events once, then call send().
send('https://YOUR-HOST', 'pk_xxx', 'com.example.backend', [{ id: randomUUID(), event: 'invoice_paid', ts: new Date().toISOString(), distinct_id: 'user-42' }]);
```

Rules for any client:

1. Generate the event `id` once, when the event happens, and reuse it on every retry.
2. Keep the queue on disk if events must survive a restart, and drop an event only on a final status.
3. Honour `Retry-After` and cap the delay (the SDKs use 5 minutes).
4. Respect the project's `sampling` and, for personal data, the visitor's consent: the server enforces consent for identified events and replay, but sampling is up to the client.
