# SheepTrack Android SDK

Kotlin, minSdk 24, no third-party dependency (HttpURLConnection + org.json from the platform). Modules:
`sheeptrack` (the SDK), `sheeptrack-compose` (optional, `Modifier.sheepMask()`), `sample` (login form with a password field).

Full reference (options, methods, events, limits, troubleshooting): [docs/sdk-android.md](../../docs/sdk-android.md). HTTP format: [docs/ingestion-protocol.md](../../docs/ingestion-protocol.md).

## Install

The SDK is published through [JitPack](https://jitpack.io), built from the Git tags of this repository.

```kotlin
// settings.gradle.kts
dependencyResolutionManagement {
    repositories { google(); mavenCentral(); maven("https://jitpack.io") }
}

// app/build.gradle.kts
dependencies {
    implementation("com.github.SheepHost.sheeptrack:sheeptrack:<tag>")
    implementation("com.github.SheepHost.sheeptrack:sheeptrack-compose:<tag>")  // optional
}
```

Replace `<tag>` with the latest release tag: `android-v0.2.0`. <!-- x-release-please-version -->
Write the whole tag, `android-` prefix included. Newer ones are the `android-v…` entries of the
[release list](https://github.com/SheepHost/sheeptrack/releases). No JitPack account is needed: the first request for a version builds it,
which can take a few minutes. Build status: `https://jitpack.io/#SheepHost/sheeptrack`. Changes: [CHANGELOG.md](CHANGELOG.md).

## First event

1. Call `SheepTrack.init` in your `Application` class (below) and declare that class in `android:name` of the manifest.
2. In the dashboard, Settings > Project, add the app's package name to **Mobile app identifiers**, or the server answers 403.
3. In your first Activity: `if (!SheepTrack.consent.isValid) SheepTrack.consent.show(this)`.
4. Run the app and accept. With the default consent banner nothing is sent before that. Change screen, then open **Live events**.

On the very first launch the sheet may show built-in English texts, until the project's configuration has been downloaded.
The host must be `https://` in release builds.

## Integration

```kotlin
// Application.onCreate
SheepTrack.init(this, "pk_xxx", Options(host = "https://analytics.example.com"))

SheepTrack.track("purchase", mapOf("amount" to 12))
SheepTrack.screen("Checkout")                 // $screen is also sent automatically on each Activity resume
SheepTrack.identify("user-42", mapOf("plan" to "pro"))   // needs the "personalization" consent
SheepTrack.reset()
if (SheepTrack.flags.isEnabled("new-checkout")) { /* ... */ }
SheepTrack.flags.getVariant("pricing-test"); SheepTrack.flags.getPayload("pricing-test"); SheepTrack.flags.reload()
SheepTrack.replay.pause(); SheepTrack.replay.resume()     // sensitive screens
SheepTrack.consent.show(activity)                          // native bottom sheet
```

Permissions added by the manifest merger: `INTERNET`, `ACCESS_NETWORK_STATE`. Every request carries `X-App-Id: <packageName>`
(add it to the project's `allowed_app_ids`).

### Behaviour

- **Storage**: everything the SDK keeps (ids, session, consent choice, caches, queue, crash files) lives in `noBackupFilesDir/sheeptrack`,
  which Auto Backup and device-to-device transfer skip: a restored or new phone starts with a new anonymous id and asks for consent again.
  Older versions used `filesDir/sheeptrack`; that folder is moved on the first launch. The saved state is read on the SDK's own thread,
  not in `init`.
- **Queue**: gzip batches are written to `noBackupFilesDir/sheeptrack/queue` (cap 50 MB, oldest purged first), sent every 10 s / 20 events,
  when the app goes to background, when a network becomes available; exponential backoff (1 s .. 5 min, `Retry-After` honoured) on
  network/429/5xx, never on other 4xx.
- **Session**: new one after 30 min of inactivity (`Options.sessionTimeoutMs`); `$session_end` is emitted for the old one.
- **Consent**: nothing is collected before the remote config is known (strict by default). Without a valid choice, or after a refusal, only the exempt
  anonymous mode (if enabled by the project) runs, in memory, and sends only `$screen` events marked `$strict` (no custom events, errors,
  replay or flag calls): it needs no consent, so a refusal does not stop it, but `consent.optOut()` does (Android has no GPC/DNT signal). Nothing is written to disk (ids, session, event queue, crashes)
  without the `analytics` choice; replay needs `replay` and `analytics`. Withdrawal deletes the persistent id/session and purges the queues, and
  a `withdraw` proof is sent to `POST /i/v1/consent`. A choice is valid for `validity_days` and for one config `version`.
  Unlike the web SDK, a project with no published consent configuration collects **nothing** on Android: there is no cookieless
  fallback, publish a banner (or enable the exempt mode) to measure. A project whose banner is switched off follows its `measurement`
  settings: the strict exempt mode if enabled, otherwise nothing until the app records a choice.
- **Flags**: rules from `GET /i/v1/flags/definitions` are cached on disk and evaluated locally (port of `packages/protocol/src/flags.ts`,
  verified against `test-vectors/flags.json`), against the event context, `$platform` and the user's traits (traits win, as on the web and the
  server). `server_only` flags are evaluated by `POST /i/v1/flags`. A value is kept for the session; definitions are fetched again when the app
  returns to the foreground (at most every 30 s). `$feature_flag_called` once per flag and session.
- **Replay**: `PixelCopy` on API 26+ (software `View.draw` fallback below), 2 fps during interaction then 1 fps, stops after 5 s without
  touch. Bitmap is scaled (`ReplayOptions.scale`, default 0.5), masked, then WebP-encoded on a background thread (never on main).
  Chunks of 5 s or 1 MB -> `POST /i/v1/replay/{sid}/frames?key=&seq=`. Same start rules as the web SDK: the session must be inside
  the session sampling, and inside the replay sample rate unless a trigger fired (`$error`, a listed event, or a screen name matching a
  `url_patterns` glob such as `Checkout*`). A 403 on a chunk stops capture until `replay.resume()` or the next launch. `ReplayOptions(wifiOnly = true)` holds chunks until unmetered.
  Windows with `FLAG_SECURE` and dialogs are not captured.
- **Masking** (before encoding, always on): every `EditText`, password `TextView`, every `WebView` (blacked out whole), any view passed to `SheepTrack.mask(view)` (or with `tag = "sheeptrack-mask"`),
  whole screens via `SheepTrack.noCapture(activity)`. Rectangles are computed before and after the copy and both are blacked out.
  Compose: add `implementation(project(":sheeptrack-compose"))` and use `Modifier.sheepMask()`; Compose text fields are not detected
  automatically, mask each sensitive one. Other text and images are not masked.
- **Errors**: a chained `Thread.setDefaultUncaughtExceptionHandler` writes a `$error` event (message, stack, type, fingerprint,
  release=`versionName+versionCode`) to disk; it is sent at the next launch. `SheepTrack.captureException(t)` for handled ones.

## ProGuard / R8

The SDK uses no reflection and needs no keep rule (`consumer-rules.pro` is empty). Stack traces are sent obfuscated; upload the
mapping of each release so the server can de-obfuscate (FR-RPK-09):

```sh
curl -X POST "$HOST/api/v1/sourcemaps" -H "Authorization: Bearer $PRIVATE_KEY" \
  -F release="1.0+1" -F platform=android -F file=@app/build/outputs/mapping/release/mapping.txt
```

(Adapt the field names to the final `POST /api/v1/sourcemaps` contract; `release` must equal the `release` prop of `$error`.)

## Build and test

```sh
./gradlew :sheeptrack:test      # JVM: murmur3/flags vectors, queue, protocol, masking maths (no emulator)
./gradlew assembleDebug         # lib + compose + sample
```

## Performance budget (to measure at J0, FR-RPM-05 / FR-RPK-05)

Targets to confirm: average CPU <= 5 %, init <= 150 ms on the main thread, on an entry-level device (e.g. 2-3 GB RAM, API 28-30),
release build, with replay active and a scripted interaction (scroll a list for 60 s, then idle 60 s).

- **Frames / jank**: `adb shell dumpsys gfxinfo io.sheeptrack.sample reset`, run the scenario, then
  `adb shell dumpsys gfxinfo io.sheeptrack.sample framestats` -> compare "Janky frames" % with replay on vs `ReplayOptions(enabled=false)`.
- **CPU**: `adb shell top -H -d 5 -n 12 -p $(adb shell pidof io.sheeptrack.sample)`; read the `sheeptrack-enc` and `sheeptrack-io`
  threads separately and the process total (%CPU / number of cores).
- **Startup**: `adb shell am start -W io.sheeptrack.sample/.MainActivity` (TotalTime) with and without `SheepTrack.init`; or
  `Trace.beginSection` around `init`.
- **Memory**: `adb shell dumpsys meminfo io.sheeptrack.sample` (TOTAL PSS) before / after 5 min of replay.
- **Data**: size of `files/sheeptrack/queue` after the scenario (`adb shell run-as io.sheeptrack.sample du -k files/sheeptrack/queue`)
  and bytes per minute of replay; tune `quality` / `scale` / `maxFps`.
- **Battery**: `adb shell dumpsys batterystats --reset`, scenario, `dumpsys batterystats io.sheeptrack.sample`.
