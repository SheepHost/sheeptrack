import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'installer-android',
  category: 'install',
  title: 'Install the Android SDK',
  summary: 'Add the Kotlin SDK to an Android app, allow it on the project and mask sensitive screens.',
  sections: [
    {
      id: 'ajouter-le-sdk',
      title: 'Add the SDK to your project',
      body: `The SDK is written in Kotlin, with \`minSdk 24\` and no third-party dependency. It is published on [JitPack](https://jitpack.io), a free service that builds the library from the GitHub repository. No account needed.

**1. Find the version.** Open the [release list](https://github.com/SheepHost/sheeptrack/releases) and take the latest one whose name starts with \`android\`. Write the full tag, prefix included, for example \`android-v0.1.0\`.

**2. Declare the JitPack repository** in \`settings.gradle.kts\`: add the last line to the block that is already there.

${fence}kotlin
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        maven("https://jitpack.io")
    }
}
${fence}

**3. Add the dependency** in \`app/build.gradle.kts\`, then click **Sync Now** in Android Studio. The first time JitPack builds a version, it can take a few minutes.

${fence}kotlin
dependencies {
    implementation("com.github.SheepHost.sheeptrack:sheeptrack:android-v0.1.0")
}
${fence}

The SDK manifest adds the \`INTERNET\` and \`ACCESS_NETWORK_STATE\` permissions. For Jetpack Compose, also add \`com.github.SheepHost.sheeptrack:sheeptrack-compose\` with the same version.

**4. See the first event.** Follow "Initialize" and "Allow the app" below, then add this line to the \`onCreate\` of your first screen: the consent sheet opens on first launch.

${fence}kotlin
if (!SheepTrack.consent.isValid) SheepTrack.consent.show(this)
${fence}

With the default banner, **nothing is sent until the person accepts**: tap **Accept all**, change screen, then look at [Live events](/events/live). On the very first launch the sheet may show in English, until the project texts arrive.`,
    },
    {
      id: 'initialiser',
      title: 'Initialize in Application',
      body: `Call \`init\` once, in \`Application.onCreate\`. Declare this class in \`android:name\` of the \`<application>\` tag in the manifest.

${fence}kotlin
class App : Application() {
    override fun onCreate() {
        super.onCreate()
        SheepTrack.init(this, "pk_xxx", Options(host = "https://YOUR-HOST"))
    }
}
${fence}

The same call, with your key and host, is with the **Android** stack of [Settings > Installation](/settings/install).

The host must use HTTPS. HTTP is only accepted in a debuggable build; in release, the SDK stays inactive and logs an error in Logcat.

\`Options\` fields: \`environment\` (default \`dev\` for a debuggable build, otherwise \`prod\`), \`flushAt\` (20 events), \`flushIntervalMs\` (10 s), \`sessionTimeoutMs\` (30 min), \`maxQueueBytes\` (50 MB), \`autoScreens\`, \`captureCrashes\` and \`replay\` (a \`ReplayOptions\`).`,
    },
    {
      id: 'autoriser-l-application',
      title: 'Allow the app on the project',
      body: `A mobile app sends no web origin. Each request carries the \`X-App-Id\` header, which holds the app package name.

In [Settings > Project](/settings/project), add this package name to **Mobile app identifiers** (one per line). Without it, the server answers 403.

Launch the app, then check that events arrive in [Live events](/events/live).`,
    },
    {
      id: 'ce-qui-est-collecte',
      title: 'What the SDK collects',
      body: `- **Screens**: a \`$screen\` event (\`name\` property) each time an Activity resumes, using its simple class name. Turn it off with \`autoScreens = false\` and call \`SheepTrack.screen("Checkout")\` yourself.
- **Sessions**: a new session starts after 30 minutes of inactivity, and the old one gets a \`$session_end\` event.
- **Crashes**: an unhandled crash is saved as a \`$error\` and sent at the next launch. \`SheepTrack.captureException(t)\` sends a handled error.
- **Context**: platform, device model and version, app version and build, network, language, orientation, screen size, and the current screen (\`screen\`) once one was shown.
- **Custom events**: \`SheepTrack.track("purchase", mapOf("amount" to 12))\`.

Events are batched, compressed and kept on disk (50 MB at most) when the network is missing. They are sent every 10 seconds or every 20 events, when the app goes to the background and when the network comes back.

To read the stack traces of a minified build, upload its \`mapping.txt\` file (R8 or ProGuard) under the same release as the errors (\`versionName+versionCode\`, for example \`1.0+1\`) and a private key with the \`sourcemaps\` scope (see the guide [Errors and source maps](/help/erreurs-et-sourcemaps)):

\`\`\`
npx @sheeptrack/cli sourcemaps upload --release 1.0+1 --file app/build/outputs/mapping/release/mapping.txt
\`\`\``,
    },
    {
      id: 'consentement-et-masquage',
      title: 'Consent, replay and masking',
      body: `The SDK collects nothing until it has downloaded the project configuration, and writes to disk (id, session, event queue) only with the **Audience measurement** choice. Replay needs **Session replay**, and \`identify\` needs **Personalisation**.

- \`SheepTrack.consent.show(activity)\` opens the native consent sheet. \`SheepTrack.consent.isValid\` tells whether a valid choice already exists.
- \`consent.acceptAll()\`, \`consent.rejectAll()\` and \`consent.set(mapOf("analytics" to true))\` record a choice without showing the sheet. Categories not listed are refused.
- With the exempt measurement, until the person accepts audience measurement, the SDK sends only screen views (\`$screen\`): no custom events, errors, replay or flag calls (flags return their default). \`consent.optOut()\` stops that measurement too; the sheet offers the same choice through a small link.

Replay captures screen images (2 per second during interaction, scaled to half size). Before sending, the SDK blacks out:

- every \`EditText\`, password field (also a \`TextView\` with a password input type) and \`WebView\`;
- views passed to \`SheepTrack.mask(view)\`;
- whole screens marked with \`SheepTrack.noCapture(activity)\`.

Other text and images are recorded as they appear. Windows with \`FLAG_SECURE\` and dialogs are not captured. In Compose, add \`Modifier.sheepMask()\` to each sensitive field: Compose fields are not detected automatically. \`SheepTrack.replay.pause()\` and \`resume()\` suspend recording on a sensitive screen. \`ReplayOptions(wifiOnly = true)\` holds uploads until an unmetered network.

Every option, method, event and limit is listed in the [Android SDK reference](https://github.com/SheepHost/sheeptrack/blob/main/docs/sdk-android.md).`,
    },
  ],
  related: ['prise-en-main', 'installer-sdk-web', 'identifier-utilisateurs', 'evenements-personnalises', 'erreurs-et-sourcemaps'],
};

export default guide;
