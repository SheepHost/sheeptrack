# Android SDK reference (`io.sheeptrack`)

Complete reference of the Kotlin SDK, taken from `sdks/android/sheeptrack/src/main` and `sdks/android/sheeptrack-compose`. For installation and the build commands, see the [Android README](../sdks/android/README.md). The HTTP format behind it is in the [ingestion protocol](ingestion-protocol.md); the browser SDK is in [sdk-web.md](sdk-web.md).

A test (`packages/sdk-web/test/docs.test.ts`) fails when a public method or option of the Kotlin sources is missing from this page. Keep the headings and table rows in the same shape when you edit it.

Minimum SDK 24. The SDK has no third-party dependency (it uses `HttpURLConnection` and `org.json`). There is no iOS SDK yet.

## Setup

```kotlin
// Application.onCreate
SheepTrack.init(this, "pk_xxx", Options(host = "https://analytics.example.com"))
```

- The manifest merger adds `INTERNET` and `ACCESS_NETWORK_STATE`. Keep them: without `ACCESS_NETWORK_STATE` the SDK cannot read the network state, considers the device offline, and sends nothing.
- Every request carries `X-App-Id: <your applicationId>`. Add the id in the project's **Mobile app identifiers** (`allowed_app_ids`) or the server answers 403. A project with no origin and no app id at all accepts everything (development).
- The key is appended as `?key=` to every request. The SDK never sends cookies.
- Release builds refuse a host that is not `https://`: the SDK stays inactive and logs an error. `http://` is accepted only in debuggable builds.

## Options

`Options(host, ...)`. Only `host` is required.

| Option | Type | Default | Effect |
|---|---|---|---|
| `host` | `String` | none (required) | Instance address. |
| `environment` | `String?` | `"dev"` in a debuggable build, else `"prod"` | Environment sent with each event. |
| `flushAt` | `Int` | `20` | Number of buffered events that triggers a send. |
| `flushIntervalMs` | `Long` | `10000` | Period of the send timer while the app is in the foreground. |
| `sessionTimeoutMs` | `Long` | `1800000` (30 min) | Inactivity after which a new session starts. |
| `maxQueueBytes` | `Long` | `52428800` (50 MiB) | Size cap of the offline queue on disk. |
| `autoScreens` | `Boolean` | `true` | Sends a `$screen` each time an Activity resumes, named after its class (`javaClass.simpleName`). |
| `captureCrashes` | `Boolean` | `true` | Saves uncaught exceptions as `$error`, sent at the next launch. |
| `replay` | `ReplayOptions` | `ReplayOptions()` | Screen replay settings below. The project's remote configuration must also enable replay. |

### Replay options

`ReplayOptions(...)`:

| Option | Type | Default | Effect |
|---|---|---|---|
| `enabled` | `Boolean` | `true` | Local kill switch for replay. |
| `wifiOnly` | `Boolean` | `false` | Replay chunks are only uploaded on an unmetered network (the project's `wifi_only` setting does the same). |
| `quality` | `Int` | `40` | WebP lossy quality, forced into 1 to 100. |
| `scale` | `Float` | `0.5` | Bitmap scale relative to the window, forced into 0.1 to 1. |
| `maxFps` | `Int` | `2` | Frames per second while the user interacts, forced into 1 to 2. |

## Methods

Every method is safe to call at any time: the public API never throws into your app. A failure is logged (tag `SheepTrack`) and the call does nothing. Before `init`, every call does nothing. The `flags`, `replay` and `consent` members are `@JvmField` objects, so Java reads `SheepTrack.flags.isEnabled("x")`.

### `SheepTrack.init(context, publicKey, options)`

```kotlin
fun init(context: Context, publicKey: String, options: Options)
```

Starts the SDK. Call it from `Application.onCreate`. It is idempotent: only the first call counts. It registers the lifecycle callbacks and installs the crash handler (chained: the previous handler still runs), then returns without touching the disk: the saved state (cached configuration, consent choice, ids, flags) is read on the SDK's background thread, followed by the configuration and flags fetches. The other methods wait for that read before they run, so none of them sees a half-loaded SDK; it normally ends long before the app's first call. If the disk is stuck, a call waits 2 s at most, then goes on without the saved state. When the read ends later, a consent choice, `identify` or `reset` made meanwhile wins over what is on disk; events sent meanwhile take the saved ids.

### `SheepTrack.track(event, props)`

```kotlin
fun track(event: String, props: Map<String, Any?>? = null)
```

Sends a custom event. The device context (and the current `screen`) is added to `props`; yours win on a name clash. `NaN` and infinite numbers (nested ones too) become `null`, because JSON cannot carry them. The event is subject to consent and sampling like any other.

```kotlin
SheepTrack.track("purchase", mapOf("amount" to 12, "currency" to "EUR"))
```

### `SheepTrack.screen(name)`

```kotlin
fun screen(name: String)
```

Sends `$screen` with `screen` and `name` set to `name`, and logs the screen in the replay timeline. Every later event carries `screen` too, as web events carry `url`. With `autoScreens`, resuming an Activity does this for you; call `screen` for Compose destinations or fragments.

### `SheepTrack.identify(userId, traits)`

```kotlin
fun identify(userId: String, traits: Map<String, Any?> = emptyMap())
```

Links the device to your user id and sends `$identify` (with `anonymous_id` and `traits`). Identifying the same user again merges the new traits into the old ones; another user starts from their own traits only. It needs the `personalization` consent and the persistent measurement (`analytics`). Before the configuration is known or the consent is given, the call is kept as pending (the latest one) and applied when both allow it. An empty id is ignored.

### `SheepTrack.reset()`

```kotlin
fun reset()
```

Call it on logout. Sends what is pending, then starts a new anonymous id and session and forgets the user, traits and pending identify. The consent choice is kept.

### `SheepTrack.flush()`

```kotlin
fun flush()
```

Sends the buffered events and the offline queue now, on the SDK's background thread. Never blocks the caller.

### `SheepTrack.captureException(throwable)`

```kotlin
fun captureException(t: Throwable)
```

Sends a handled error as `$error` (`message`, `message` and `stack` cut at 500 and 4000 characters, as on the web, `type` = class name, `fingerprint`, `release`). E-mail addresses, Bearer tokens and JWTs are replaced in the message and the stack.

### `SheepTrack.mask(view)`

```kotlin
fun mask(view: View)
```

Blacks the view out in replay frames. An `EditText`, a password field and a `WebView` are always masked; a view whose `tag` is `"sheeptrack-mask"` is masked too.

### `SheepTrack.noCapture(activity)`

```kotlin
fun noCapture(activity: Activity)
```

Never records this activity's window (payment, identity screens). Windows with `FLAG_SECURE` are never captured either.

### `SheepTrack.setMaskRect(key, rect)`

```kotlin
fun setMaskRect(key: Any, rect: Rect?)
```

Used by `sheeptrack-compose`: a mask rectangle in window coordinates owned by `key`; `null` removes it. You do not call it yourself (see [Compose](#compose)).

### `SheepTrack.flags.isEnabled(key, default)`

```kotlin
fun isEnabled(key: String, default: Boolean = false): Boolean
```

Evaluates the flag with the same algorithm as the server (a port of `packages/protocol/src/flags.ts`, checked against shared test vectors). Rules see the event context below, the current `screen`, `$platform` (`android`) and the user's traits; a trait wins over a context value of the same name, as on the web and on the server. Returns `default` for an unknown flag. A flag keeps its value until the session ends or `reload()` is called (sticky evaluation). Definitions are fetched at launch, when the app comes back to the foreground (at most every 30 s), on `identify`, `reset` and `reload()`. The first evaluation of a flag in a session sends `$feature_flag_called` (`flag`, `enabled`, `variant`); it is sent again after a consent choice or an `identify`. Flags that are never shipped to apps (cohort, id, e-mail, country conditions) are evaluated by the server (`POST /i/v1/flags`) when the consent allows asking.

### `SheepTrack.flags.getVariant(key)`

```kotlin
fun getVariant(key: String): String?
```

The variant key of a multivariate flag, or `null`.

### `SheepTrack.flags.getPayload(key)`

```kotlin
fun getPayload(key: String): Any?
```

The JSON payload of the flag or of its variant (a `Map`, `List`, string, number or boolean; nested objects and arrays are `Map` and `List` too), or `null`.

### `SheepTrack.flags.reload()`

```kotlin
fun reload()
```

Forgets the values kept for the session and fetches the definitions again.

### `SheepTrack.replay.pause()`

```kotlin
fun pause()
```

Stops capturing frames and closes the current chunk. Use it on a sensitive screen.

### `SheepTrack.replay.resume()`

```kotlin
fun resume()
```

Resumes capturing, if replay is allowed. It also lifts the stop caused by a server refusal (see [Screen replay](#screen-replay)).

### `SheepTrack.consent.show(activity)`

```kotlin
fun show(activity: Activity)
```

Shows the native consent bottom sheet (title, body and buttons from the project's consent texts, in the device language: exact variant such as `pt-BR`, else `pt`, else another variant of it, else English). It always shows: use `isValid` to show it only when needed. It cannot be dismissed without choosing (not even with the back button); it closes by itself if its activity is destroyed. The choice is recorded with source `sheet`. A second call for the same activity does nothing.

```kotlin
if (!SheepTrack.consent.isValid) SheepTrack.consent.show(this)
```

### `SheepTrack.consent.isValid`

```kotlin
val isValid: Boolean
```

`true` when a choice exists, is not expired and matches the current policy version, or when the project has switched consent off.

### `SheepTrack.consent.acceptAll()`

```kotlin
fun acceptAll()
```

Records a choice granting all five categories (source `api`), for your own consent screen.

### `SheepTrack.consent.rejectAll()`

```kotlin
fun rejectAll()
```

Records a refusal of everything the project does not mark as required.

### `SheepTrack.consent.set(choices)`

```kotlin
fun set(choices: Map<String, Boolean>)
```

Records a choice per category (`"analytics"`, `"replay"`, `"personalization"`, `"marketing"`). Categories not listed are refused, except those the project marks as required. Withdrawing a category removes its data: see below.

```kotlin
SheepTrack.consent.set(mapOf("analytics" to true, "replay" to false))
```

### `SheepTrack.consent.optOut()`

```kotlin
SheepTrack.consent.optOut()
```

Refuses everything the project does not mark as required, and the exempt measurement too: nothing at all is measured until the person accepts audience measurement. The refusal is stored in `noBackupFilesDir/sheeptrack/exempt_refused`. It outlives a new policy version but not `validity_days`. Use it for a "Refuse measurement" entry in your settings. The consent sheet offers the same choice through a small "refuse audience measurement too" link when the project uses the exempt measurement.

### Compose

`sheeptrack-compose` adds `Modifier.sheepMask()`, which masks a composable in replay frames. Compose text fields are not detected automatically: put it on every sensitive `TextField`, `Text` or `Image`.

```kotlin
TextField(value = pin, onValueChange = { pin = it }, modifier = Modifier.sheepMask())
```

## Consent

Nothing is collected until the project configuration has been downloaded (a cached copy counts). A project with no published consent configuration collects **nothing** on Android: there is no cookieless fallback, so publish a banner or switch on the exempt measurement. A project that has switched its banner off still sends its measurement settings (`measurement` in the configuration): with the exempt measurement on, the strict measurement below runs; with it off, the SDK waits for a choice your app records (`acceptAll`, `set`).

### Strict exempt measurement

When the project uses the exempt measurement and the person has not accepted `analytics`, the SDK keeps to what the CNIL allows without consent:

- Only `$screen` events go out (the web SDK also sends page views, clicks and scroll depth). Custom events, `$error`, crashes and replay are dropped. Events kept before the configuration arrived are cut down the same way.
- Each event carries `$strict: true`. The server then keeps only major OS and app versions and refuses anything else; the mark can only narrow what is stored, never widen it.
- Flags make no network call: `isEnabled` returns your default, `getVariant` returns `null`, and no `$feature_flag_called` is sent. Once the person accepts, the definitions are fetched and flags are evaluated as usual.
- The id, session and buffer stay in memory only, as before.

`consent.optOut()` (or the sheet's "refuse audience measurement too" link) stops it.

**Breaking change.** Before this version the exempt measurement sent every event, flags included. Custom events sent without consent are now dropped: if you counted something with `track` before consent, it will no longer show for people who have not accepted.

| Category | Effect |
|---|---|
| `necessary` | Always on. |
| `analytics` | Events are collected. This is also the "persistent" measurement: id, session, event queue and crash files are written to disk only with it. Without it, the exempt measurement (if the project enabled it) keeps an anonymous id, session and buffer in memory only and sends only the strict events below; a refusal does not stop it (`optOut()` does), and Android has no Global Privacy Control signal to honor. |
| `replay` | Screen replay may record and upload (with `analytics` too). |
| `personalization` | `identify` works (and needs `analytics` too). |
| `marketing` | No effect inside the SDK; it is stored and reported as proof. |

A choice is valid for `validity_days` (default 180) and for one policy version. A choice made before any configuration is known is kept as pending: it takes the policy version of the configuration when it arrives (if still within its validity) and its receipt is sent then, never with version 0. A stored choice that has expired or belongs to another policy version no longer holds: the queued events and replay chunks, the stored id, session, flags cache and crash files are deleted (consent receipts are kept) and a new anonymous id is started. Each choice sends a receipt to `POST /i/v1/consent` through the offline queue. Withdrawing `analytics` deletes the stored id, session, flags cache and crash files, purges the queued events and replay chunks, and starts a new anonymous id; withdrawing `replay` purges queued replay chunks and discards the one being built.

## Events

| Event | Sent when | Properties |
|---|---|---|
| `$screen` | Each Activity resume (`autoScreens`) and each `screen()` call. | `screen`, `name`, `$replay` (whether the session is recorded: `on`, or why not: `disabled`, `no_consent`, `not_sampled`, `trigger_not_met`, `paused`, `wifi_only` when the chunks wait for Wi-Fi; absent until the configuration is known), plus the context below. |
| `$session_end` | A session expired and the next activity starts a new one. Dated at the last activity of the old session. | Context. |
| `$identify` | `identify`. | Top level `anonymous_id`, `traits`. |
| `$error` | An uncaught crash (sent at the next launch) or `captureException`. | `message` (500), `stack` (4000), `type`, `fingerprint`, `release`. E-mail addresses, Bearer tokens and JWTs are replaced in text. |
| `$feature_flag_called` | First evaluation of a flag per session. | `flag`, `enabled`, `variant`. |
| your events | `track`. | Context plus yours. |

Android sends no `$pageview`, no click events and no web vitals. Every event carries this context in `props`:

| Property | Value |
|---|---|
| `platform` | `android` |
| `os`, `os_version` | `Android`, `Build.VERSION.RELEASE` |
| `device_model` | Manufacturer and model |
| `app_version`, `app_build` | `versionName`, `versionCode` |
| `lang` | Device language tag |
| `network` | `wifi`, `cellular`, `ethernet`, `other` or `none`, read at each event |
| `orientation` | `portrait` or `landscape` |
| `viewport_w`, `viewport_h` | Display size in pixels |
| `screen` | The last screen sent by `screen()` (or `autoScreens`), absent before the first one |

The `release` of an error is `versionName+versionCode`, restricted to letters, digits and `_.+@-`, cut at 100 characters.

## Caps and limits

| What | Limit |
|---|---|
| In-memory buffer (exempt measurement, before the configuration, or offline without persistence) | 500 events; the oldest is dropped. |
| Offline queue | `maxQueueBytes` (50 MiB); the oldest request files are deleted first, consent receipts last. A single request larger than the cap is refused. |
| Send triggers | `flushAt` events, every `flushIntervalMs` in the foreground, when the last Activity stops (background), when a network becomes available, and on `flush()`. |
| Session | `sessionTimeoutMs` (30 min) without an event. |
| Error message and stack | 500 and 4000 characters. |
| Network timeouts | 10 s to connect, 15 s to read. |
| Back-off | 1 s, 2 s, 4 s ... up to 5 min, and `Retry-After` when larger. |
| Replay chunk | Closed after 5 s or about 1 MB of base64 frames. |
| Replay capture | 1 or 2 frames per second (`maxFps`) for 1.5 s after a touch, then 1 per second, and it stops after 5 s without touch. At most 2 frames wait for the encoder; the next ones are skipped. |
| Rejected requests | A queued request answered 401 or 404 is kept, and dropped once it has been rejected 20 times and is 3 days old. |

## Offline and app close

- Events are written to the offline queue (gzip, one file per request) as soon as the persistent measurement allows, so they survive a crash or a kill. A crash also writes the buffered events before the previous crash handler runs.
- A request is retried while the answer is a network failure (code 0), 429, 5xx, or one of 401, 404, 408, 425. Any other 4xx (400, 403, 413, ...) is final and the request is dropped.
- With the exempt (memory-only) measurement, events are sent directly; while offline or backing off, they stay in the in-memory buffer.
- Sending runs on the SDK's own thread, never on the main thread. So does every disk read and write, the saved state at launch included; only a crash writes on the crashing thread.
- Everything the SDK keeps lives in `noBackupFilesDir/sheeptrack`, which Auto Backup and device-to-device transfer skip: a restored or new phone starts with a new anonymous id and an empty queue, and asks for consent again (a copied consent choice would be one the person never made on that device). Versions before this one used `filesDir/sheeptrack`: the folder is moved there on the first launch, and removed. A backup taken under an older version still holds that folder; restored, it is moved like the rest.

## Screen replay

Frames are captured with `PixelCopy` (API 26 and above; a software draw below), scaled, masked, encoded as WebP and gzipped off the main thread, then sent as `POST /i/v1/replay/{sessionId}/frames`. Replay starts only when the project enables it, the `replay` and `analytics` consent are granted, `ReplayOptions.enabled` is true, the session falls inside the project's session sampling and replay sample rate (or, for the replay sample rate only, a trigger fires in the session: an `$error`, one of the listed events, or a screen name matching one of the `url_patterns`), and the window is not `FLAG_SECURE` or marked `noCapture`. These are the web SDK's rules. A pattern is a glob on the whole screen name: `*` matches any run of characters and everything else is literal (`Checkout*` matches `CheckoutActivity`, `Pay` matches only `Pay`).

If the server refuses a chunk with `403` (no replay consent on record, or replay switched off), the other queued chunks are dropped and capture stops until `replay.resume()` or the next launch, as on the web.

Before encoding, the SDK blacks out every `EditText`, password field, `WebView`, view passed to `mask` and Compose `sheepMask` area. A touch inside a masked area is recorded without coordinates. Other text and images are recorded as they appear. Dialogs are not captured.

## De-obfuscating stack traces

Upload the R8 or ProGuard `mapping.txt` of each release with a project key that has the `sourcemaps` scope. The `release` must equal the `release` of the `$error` events (`versionName+versionCode`):

```bash
curl -X POST "https://YOUR-HOST/api/v1/sourcemaps" \
  -H "Authorization: Bearer sk_xxx" \
  -F release="1.0+1" -F file=@app/build/outputs/mapping/release/mapping.txt
```

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Nothing is sent | The project has no published consent configuration, or the visitor has not chosen yet: show `SheepTrack.consent.show(activity)` or call `consent.acceptAll()`. Check `SheepTrack.consent.isValid`. |
| Logcat: "Refusing non-HTTPS host" | A release build with an `http://` host. Use `https://`. |
| `403` on every request | The application id is not in the project's **Mobile app identifiers**. |
| `401` on every request | Wrong or revoked key. The requests stay queued and are dropped after 20 rejections and 3 days. |
| Events arrive late | They are sent every 10 s or 20 events, and when the app goes to the background. Call `flush()` to test. |
| `identify` has no effect | It needs `personalization` and `analytics`. Until then it is pending. |
| No replay | The `replay` consent, the project's replay setting and sample rate, `ReplayOptions.enabled`, `wifiOnly` on a metered network, or a `FLAG_SECURE` window. |
| Obfuscated stack traces | Upload the `mapping.txt` of that exact release. |
