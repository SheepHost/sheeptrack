package io.sheeptrack

import android.app.Activity
import android.content.Context
import android.graphics.Rect
import android.view.View

class ReplayOptions(
    /** Local kill switch; the project's remote config must also enable replay. */
    val enabled: Boolean = true,
    /** Only upload replay chunks on an unmetered network (FR-RPK-05). */
    val wifiOnly: Boolean = false,
    /** WebP lossy quality 1..100. */
    val quality: Int = 40,
    /** Bitmap scale relative to the window, 0.1..1. */
    val scale: Float = 0.5f,
    /** Frames per second while the user interacts (1 or 2). */
    val maxFps: Int = 2,
)

class Options(
    val host: String,
    val environment: String? = null, // default: "dev" for debuggable builds, else "prod"
    val flushAt: Int = 20,
    val flushIntervalMs: Long = 10_000,
    val sessionTimeoutMs: Long = 30 * 60_000L,
    val maxQueueBytes: Long = 50L * 1024 * 1024,
    val autoScreens: Boolean = true,
    val captureCrashes: Boolean = true,
    val replay: ReplayOptions = ReplayOptions(),
)

object SheepTrack {
    @Volatile private var client: Client? = null
    /** The client, once its saved state is loaded (normally already the case: see Client.awaitLoaded). */
    private fun c() = client?.also { it.awaitLoaded() }

    /** The public API never throws into the host app: whatever fails inside is logged and the call is a no-op. */
    private inline fun <T> safe(default: T, f: () -> T): T = try { f() } catch (t: Throwable) { android.util.Log.w("SheepTrack", "call failed", t); default }

    /** One-line init; call from Application.onCreate. Idempotent. */
    @JvmStatic
    @Synchronized
    fun init(context: Context, publicKey: String, options: Options) {
        val debuggable = context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0
        if (!hostAllowed(options.host, debuggable)) { android.util.Log.e("SheepTrack", "Refusing non-HTTPS host in a release build: SDK inactive"); return }
        if (client == null) client = Client(context.applicationContext as android.app.Application, publicKey, options)
    }

    @JvmStatic @JvmOverloads fun track(event: String, props: Map<String, Any?>? = null) { safe(Unit) { c()?.emit(event, props) } }
    @JvmStatic fun screen(name: String) { safe(Unit) { c()?.screen(name) } }
    /** Needs the "personalization" consent; ignored otherwise (FR-CMP-02). */
    @JvmStatic @JvmOverloads fun identify(userId: String, traits: Map<String, Any?> = emptyMap()) { safe(Unit) { c()?.identify(userId, traits) } }
    @JvmStatic fun reset() { safe(Unit) { c()?.reset() } }
    @JvmStatic fun flush() { safe(Unit) { c()?.flush() } }
    @JvmStatic fun captureException(t: Throwable) { safe(Unit) { c()?.let { it.emit("\$error", it.errorProps(t)) } } }

    /** Mask a view in replay frames (EditText is always masked). */
    @JvmStatic fun mask(view: View) { view.setTag(R.id.sheeptrack_mask, true) }
    /** Never capture this activity's window (payment, identity screens). */
    @JvmStatic fun noCapture(activity: Activity) { activity.window.decorView.setTag(R.id.sheeptrack_no_capture, true) }
    /** Used by sheeptrack-compose: window-coordinate mask rectangle owned by `key`; null removes it. */
    @JvmStatic fun setMaskRect(key: Any, rect: Rect?) {
        val m = client?.maskRects ?: return // no saved state needed: called on every layout pass
        if (rect == null) m.remove(key) else m[key] = IntRect(rect.left, rect.top, rect.right, rect.bottom)
    }

    @JvmField val flags = Flags()
    @JvmField val replay = Replay()
    @JvmField val consent = Consent()

    class Flags internal constructor() {
        @JvmOverloads fun isEnabled(key: String, default: Boolean = false): Boolean = safe(default) { c()?.evaluate(key)?.enabled ?: default }
        fun getVariant(key: String): String? = safe(null) { c()?.evaluate(key)?.variant }
        fun getPayload(key: String): Any? = safe(null) { plainJson(c()?.evaluate(key)?.payload) }
        fun reload() { safe(Unit) { c()?.reloadFlags() } }
    }

    class Replay internal constructor() {
        fun pause() { safe(Unit) { c()?.replay?.pause() } }
        fun resume() { safe(Unit) { c()?.replay?.resume() } }
    }

    class Consent internal constructor() {
        /** Shows the native bottom sheet (always; use [isValid] to show it only when needed). */
        fun show(activity: Activity) { safe(Unit) { c()?.let { ConsentSheet.show(activity, it) } } }
        val isValid: Boolean get() = c()?.hasValidChoice() == true
        fun acceptAll() { safe(Unit) { c()?.applyChoice(CATEGORIES.associateWith { true }, "api") } }
        fun rejectAll() { safe(Unit) { c()?.applyChoice(emptyMap(), "api") } }
        /** Withdraw/change: categories not listed are refused. Withdrawal purges queues and persistent ids. */
        fun set(choices: Map<String, Boolean>) { safe(Unit) { c()?.applyChoice(choices, "api") } }
        /**
         * Refuses everything, the exempt measurement included: nothing at all is measured until the visitor accepts audience measurement
         * (the refusal outlives a new banner version, not the consent validity). Use it for a "Refuse measurement" entry in your settings.
         */
        fun optOut() { safe(Unit) { c()?.applyChoice(emptyMap(), "api", refuseExempt = true) } }
    }
}
