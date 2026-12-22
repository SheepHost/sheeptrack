package io.sheeptrack

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Remote project config (GET /i/v1/config). Thin wrapper: absent fields get strict defaults. */
internal class Config(val json: JSONObject) {
    private val consentJson: JSONObject? = json.optJSONObject("consent")
    /** Settings of a project that serves no banner (null consent): only read for the exempt measurement and its validity. */
    private val measurementJson: JSONObject? = json.optJSONObject("measurement")
    private val replayJson = json.optJSONObject("replay")
    val consentEnabled get() = consentJson?.optBoolean("enabled", true) ?: true // absent consent object = fail closed
    val version get() = consentJson?.optInt("version", 1) ?: 1
    val exemptAnalytics get() = (consentJson ?: measurementJson)?.optBoolean("exempt_analytics") == true
    val validityDays get() = (consentJson ?: measurementJson)?.optInt("validity_days", 180) ?: 180
    val categories: List<Pair<String, Boolean>> get() = consentJson?.optJSONArray("categories")?.let { a ->
        (0 until a.length()).map { a.getJSONObject(it).let { c -> c.getString("key") to c.optBoolean("required") } }
    } ?: CATEGORIES.map { it to (it == "necessary") }
    val texts get() = consentJson?.optJSONObject("texts")
    val style get() = consentJson?.optJSONObject("style")
    /** Minimal schema check before a config is trusted or cached. */
    val valid get() = json.has("project_id") && json.optJSONObject("replay") != null && json.has("consent")
    val triggers get() = ReplayTriggers.from(replayJson)
    val replayEnabled get() = replayJson?.optBoolean("enabled") == true
    val replaySampleRate get() = replayJson?.optDouble("sample_rate", 1.0) ?: 1.0
    val wifiOnly get() = replayJson?.optBoolean("wifi_only") == true
    val sampleEvents get() = json.optJSONObject("sampling")?.optDouble("events", 1.0) ?: 1.0
    val sampleSessions get() = json.optJSONObject("sampling")?.optDouble("sessions", 1.0) ?: 1.0
}

/** version 0 = made before any config was known: it takes the policy version of the first config that arrives (see adoptPendingChoice). [source] is only kept for that case. */
private class Stored(val id: String, val version: Int, val ts: Long, val categories: Map<String, Boolean>, val source: String = "api")

internal class Client(val app: Application, val key: String, val opt: Options, val device: Device = Device(app)) {
    @Volatile private var ioThread: Thread? = null
    val io = Executors.newSingleThreadExecutor { Thread(it, "sheeptrack-io").apply { isDaemon = true; ioThread = this } }
    val main = Handler(Looper.getMainLooper())

    /**
     * Everything that runs on the io thread goes through here: an exception there (disk full, a JSONException, an OutOfMemoryError) would
     * otherwise reach the thread's uncaught handler, which is the host app's crash handler, and take the whole process down.
     */
    private fun bg(task: () -> Unit) {
        try { io.execute { try { task() } catch (t: Throwable) { android.util.Log.w("SheepTrack", "background task failed", t) } } } catch (t: Throwable) { android.util.Log.w("SheepTrack", "background task rejected", t) }
    }
    /** Waits until what is queued on the io thread has run (tests, and callers that need the files to be written). */
    internal fun idle(timeoutMs: Long = 30_000) { io.submit {}.get(timeoutMs, TimeUnit.MILLISECONDS) }
    /** Test hook: called right after a batch was taken from the buffer, before it is built and sent. */
    @Volatile internal var onBatchTaken: (() -> Unit)? = null
    /** Outside Auto Backup and device transfer (see migrateLegacyDir). Resolved on the io thread: the system call creates the folder. */
    val dir: File by lazy { File(app.noBackupFilesDir, DIR_NAME) }
    val queue: OfflineQueue by lazy { OfflineQueue(File(dir, "queue"), opt.maxQueueBytes) }
    val transport = Transport(opt.host, app.packageName, key)
    val maskRects = ConcurrentHashMap<Any, IntRect>() // Compose masks, in window coordinates
    val replay = ReplayRecorder(this)
    val env = opt.environment ?: if (device.debuggable) "dev" else "prod"

    private val lock = Any()
    @Volatile var config: Config? = null
    private var stored: Stored? = null
    /**
     * When the visitor also refused the exempt measurement (Consent.optOut(), or the sheet's own link), 0 if never. Kept in its own file:
     * it outlives a new policy version (unlike the choice), not the validity, and accepting audience measurement clears it.
     */
    @Volatile private var refusedAt = 0L
    private var anon = "anon_" + uuid7()
    /** The id, session or events in memory were once written to disk (a persistent grant): a refusal must forget them even if that grant has since expired. */
    @Volatile private var persisted = false
    /** Bumped each time a refusal replaces `anon`: events built under the old id are never sent afterwards, even when a failed batch is put back. */
    @Volatile private var epoch = 0
    private var user: String? = null
    private var traits: Map<String, Any?> = emptyMap()
    @Volatile private var sid: String? = null
    private var lastActivity = 0L
    /** Session sampling draw, saved with the session: a session resumed after a restart stays wholly in or out of the sample. */
    @Volatile private var sessionRoll = Math.random()
    private var seq = 0
    private val buffer = ArrayList<IngestEvent>()
    @Volatile private var flagDefs: Map<String, FlagDefinition> = emptyMap()
    /** When flag definitions were last asked for (queued): the app coming back to the foreground asks again once this is old enough. */
    @Volatile private var flagsAskedAt = 0L
    /** The screen being shown, sent as `screen` with every event (the web SDK sends `url`), so any event can be placed on a screen. */
    @Volatile private var screenName: String? = null
    private val serverFlags = ServerFlagStore()
    private val sticky = HashMap<String, FlagResult>() // FR-FLG-05: a flag keeps its value for the session until reload()
    @Volatile var triggers = ReplayTriggers.from(null)
    private val flagCalled = HashSet<String>()
    private var failures = 0
    private var retryScheduled = false
    @Volatile private var retryAt = 0L // tick/flushAt/network callbacks must not bypass the backoff (e.g. 429 Retry-After 3600)
    private val activities = ActivityCounter()
    /** identify() called before the config or the consent was there: applied as soon as both allow it (like the web SDK), never sent before. */
    private var pendingIdentify: Pair<String, Map<String, Any?>>? = null

    val sessionId get() = sid
    val distinctId get() = synchronized(lock) { user ?: anon }

    /** Released once the state on disk is loaded (or failed to load): see [awaitLoaded]. */
    private val loaded = CountDownLatch(1)
    @Volatile private var loadGaveUp = false
    /**
     * Bumped (under [lock]) by every explicit change the app makes to the consent ([consentRev]: applyChoice) or to the identity
     * ([identityRev]: identify, reset, an id replaced by a refusal). [load] applies what it read from disk only if the matching counter did
     * not move since it started: when the API gave up waiting for a stuck disk, the app's own choice or reset made meanwhile wins over the
     * stale files. A session started meanwhile (any event, screen or flag call) is not an identity change: the saved ids are adopted.
     */
    private var consentRev = 0
    private var identityRev = 0

    init {
        // Nothing here touches the disk: the host app calls this from Application.onCreate, on the main thread. Reading the cached
        // config, consent, flags and state is the first task of the io thread, so every task queued after it sees them.
        app.registerActivityLifecycleCallbacks(Lifecycle())
        device.onNetworkAvailable { flush() }
        installCrashHandler()
        // The purges load() asks for run in the same task, after the latch (the API does not wait for them) and before any send below.
        try { io.execute {
            var purge: (() -> Unit)? = null
            try { purge = load() } catch (t: Throwable) { android.util.Log.w("SheepTrack", "loading the saved state failed", t) } finally { loaded.countDown() }
            try { purge?.invoke() } catch (t: Throwable) { android.util.Log.w("SheepTrack", "purging the saved state failed", t) }
        } }
        catch (t: Throwable) { loaded.countDown(); android.util.Log.w("SheepTrack", "background task rejected", t) }
        flagsAskedAt = System.currentTimeMillis()
        bg { loadCrashes(); fetchConfig(); fetchFlags(); flushNow() }
    }

    /**
     * The public API waits here, so no call sees a half-loaded SDK (an event stamped with a throw-away id, `consent.isValid` false
     * while a choice is on disk). The load is the io thread's first task and reads a few small files: by the time the app makes its first
     * call it is normally done and this returns at once. If the disk is stuck, the caller goes on after [timeoutMs] without the state,
     * and later calls no longer wait.
     */
    internal fun awaitLoaded(timeoutMs: Long = LOAD_WAIT_MS) {
        if (loaded.count == 0L || loadGaveUp || Thread.currentThread() === ioThread) return
        try {
            if (!loaded.await(timeoutMs, TimeUnit.MILLISECONDS)) { loadGaveUp = true; android.util.Log.w("SheepTrack", "saved state still loading after $timeoutMs ms: going on without it") }
        } catch (e: InterruptedException) { Thread.currentThread().interrupt() }
    }

    /** io thread, first task. Returns the purge to run once the latch is released, if one is due. */
    private fun load(): (() -> Unit)? {
        val (consentAtStart, identityAtStart) = synchronized(lock) { consentRev to identityRev }
        migrateLegacyDir(File(app.filesDir, DIR_NAME), dir)
        val cfg = runCatching { Config(JSONObject(File(dir, "config.json").readText())).takeIf { it.valid } }.getOrNull()
        val st = runCatching { File(dir, "consent.json").readText().let(::JSONObject).let { j ->
            Stored(j.getString("id"), j.optInt("version"), j.optLong("ts"), CATEGORIES.associateWith { j.getJSONObject("categories").optBoolean(it) }, j.optString("source", "api"))
        } }.getOrNull()
        val defs = runCatching { parseDefsLenient(File(dir, "flags.json").readText()) }.getOrNull()
        runCatching { File(dir, REFUSED_FILE).readText().trim().toLong() }.getOrNull()?.let { if (refusedAt == 0L) refusedAt = it }
        // If the API stopped waiting (stuck disk), what the app did meanwhile wins over what is on disk: a choice made, a reset, an
        // identify. Config and flag definitions are only ever replaced on this thread, after this task: null/empty means not set.
        var withdrawn: Set<String> = emptySet()
        var lapsed = false
        var adopted: Stored? = null
        var withdrawal = false
        /** The ids in state.json were saved under a choice that no longer holds: never restored. */
        var staleState = false
        val late = synchronized(lock) {
            if (config == null) config = cfg
            val c = config
            if (consentRev == consentAtStart) {
                stored = st
                // A pending choice (version 0) waits for the fresh config.
                if (lapsedChoice(atStart = true)) { stored = null; lapsed = true }
            } else {
                // A choice made meanwhile did not know the policy version: the cached config gives it one now, so it counts at once (its
                // receipt is queued below; fetchConfig would otherwise do both once a fresh config arrives).
                if (c != null) adopted = adoptPendingChoice(c)
                val validOnDisk = st != null && c != null && st.version == c.version && System.currentTimeMillis() - st.ts < c.validityDays * 86_400_000L
                staleState = c != null && c.consentEnabled && !(validOnDisk && st?.categories?.get("analytics") == true)
                if (st != null && c != null && c.consentEnabled && st.version != 0) {
                    // applyChoice could not see the choice on disk, so it could not tell a withdrawal. What was kept under the old choice and
                    // the new one does not allow goes now (FR-CMP-07): all of it if the old choice had lapsed, else what the new one refuses.
                    withdrawn = if (!validOnDisk) CATEGORIES.toSet() else CATEGORIES.filter { st.categories[it] == true && stored?.categories?.get(it) != true }.toSet()
                    withdrawal = validOnDisk && withdrawn.isNotEmpty()
                }
            }
            if (defs != null && flagDefs.isEmpty()) flagDefs = defs
            if (cfg != null && config === cfg) triggers = cfg.triggers
            identityRev != identityAtStart
        }
        adopted?.let { a ->
            writeStored(a)
            queue.add(OfflineQueue.CONSENT_PATH, gzip(ConsentRecord(key, a.id, a.version, a.categories, if (withdrawal) "withdraw" else a.source).toJson().toString().toByteArray()))
        }
        // Consent receipts always stay. A purge reads every queued file: returned to run after the latch, but before the first send.
        val purge: (() -> Unit)? = when {
            lapsed -> { { dropLapsedData() } }
            "analytics" in withdrawn -> { { queue.purge { it != OfflineQueue.CONSENT_PATH }; File(dir, FLAGS_FILE).delete(); File(dir, "crash").deleteRecursively() } }
            "replay" in withdrawn -> { { queue.purge { REPLAY_PATH in it } } }
            else -> null
        }
        if (config != null && !persistent()) { File(dir, STATE_FILE).delete(); File(dir, FLAGS_FILE).delete() }
        // The identity the app built meanwhile replaces the stale file (a reset must not bring the old user back at the next launch).
        else if (late || staleState) synchronized(lock) { if (staleState) File(dir, FLAGS_FILE).delete(); saveState() }
        else runCatching { File(dir, STATE_FILE).readText().let(::JSONObject).let { j ->
            val savedAnon = j.getString("anon")
            synchronized(lock) {
                if (identityRev != identityAtStart) { saveState(); return@synchronized }
                val throwaway = anon
                anon = savedAnon; persisted = true
                if (allowed("personalization")) { user = j.optString("user").ifEmpty { null }; traits = j.optJSONObject("traits")?.toMap() ?: emptyMap() } else user = null
                if (sid == null) {
                    sid = j.optString("sid").ifEmpty { null }
                    lastActivity = j.optLong("last"); seq = j.optInt("seq")
                    j.optDouble("roll", Double.NaN).takeIf { it >= 0.0 && it < 1.0 }?.let { sessionRoll = it } // absent in a state saved by an older version
                } else {
                    // A session was started while the API went on without the state (an event, a screen, a flag call): it is kept, and
                    // what was built under the throw-away id takes the saved one, so the saved user is not lost. With an identify
                    // waiting (another user, maybe), those events take the saved anonymous id: its $identify links them to that user.
                    val asUser = user != null && pendingIdentify == null
                    val id = if (asUser) user!! else anon
                    val restamped = buffer.map { if (it.distinctId == throwaway) it.copy(distinctId = id, identified = asUser) else it }
                    buffer.clear(); buffer.addAll(restamped)
                    sticky.clear()
                    saveState()
                }
            }
        } }
        // server flags are only reused for the identity they were computed for
        if (persistent()) runCatching { File(dir, FLAGS_FILE).readText().let(::JSONObject).let { j ->
            if (j.getString("id") == distinctId) serverFlags.flags = parseServerFlags(j.getJSONObject("r").toString())
        } }
        applyPendingIdentify() // an identify made while the API went on without the state: the cached config and consent may allow it now
        main.post { replay.refresh() }
        return purge
    }

    // ---- consent -------------------------------------------------------------------------------------------------

    fun consentRequired() = config?.consentEnabled ?: true // unknown config = strict

    private fun validChoice(): Stored? {
        val c = config ?: return null
        val s = stored ?: return null
        return if (s.version == c.version && System.currentTimeMillis() - s.ts < c.validityDays * 86_400_000L) s else null
    }

    /** What the visitor (or the absence of a banner) actually allows, without the exempt measurement. */
    private fun granted(cat: String): Boolean {
        val c = config ?: return cat == "necessary"
        if (cat == "necessary" || !c.consentEnabled) return true
        return validChoice()?.categories?.get(cat) == true
    }

    /**
     * FR-CMP-04: the exempt measurement is anonymous and in memory only (see persistent()), so it needs no consent and a refusal does not
     * stop it. Android has no GPC/DNT signal to honour here, unlike the web SDK.
     */
    fun allowed(cat: String): Boolean = granted(cat) || (cat == "analytics" && config?.exemptAnalytics == true && !exemptRefused())

    private fun exemptRefused() = refusedAt > 0 && System.currentTimeMillis() - refusedAt < (config?.validityDays ?: 180) * 86_400_000L

    /**
     * The strict exempt measurement: the visitor has not accepted audience measurement and the exempt one runs. Only STRICT_EVENTS go out,
     * marked `$strict` (the server cuts them down again), and flags give their default without any network call.
     */
    fun strict() = config != null && !granted("analytics") && allowed("analytics")

    /** Identifiers/events may be written to disk only with a valid analytics choice (or when no consent is required). */
    fun persistent() = config?.let { !it.consentEnabled || validChoice()?.categories?.get("analytics") == true } == true

    /** The id and version of the choice in force: an expired or outdated one is not reported (the server would link the data to a choice that no longer holds). */
    fun consentState(): ConsentState { val s = validChoice(); return ConsentState(s?.id, s?.version, CATEGORIES.associateWith { allowed(it) }) }
    fun consentCategories() = CATEGORIES.associateWith { allowed(it) }
    fun hasValidChoice() = validChoice() != null || config?.consentEnabled == false

    /** Replay chunks may be built and sent: the persistent measurement and the replay consent (as the web SDK's `full` mode + replay). */
    fun replayConsented() = persistent() && granted("replay")

    /**
     * Replay may record now, on the same conditions as the web SDK: the project enables it, [replayConsented], the session is inside the
     * project's session sampling, and inside the replay sample rate unless a trigger fired in this session.
     */
    fun mayRecord(): Boolean {
        val c = config ?: return false
        return c.replayEnabled && replayConsented() && sessionRoll < c.sampleSessions && (triggers.fired || murmur3(sid ?: "") / 4294967296.0 < c.replaySampleRate)
    }

    /** The categories the project marks as required (plus "necessary"): "reject all" does not refuse them. */
    private fun requiredCategories(): Set<String> = (runCatching { config?.categories?.filter { it.second }?.map { it.first } }.getOrNull() ?: emptyList()).toSet() + "necessary"

    fun applyChoice(choices: Map<String, Boolean>, source: String, refuseExempt: Boolean = false) {
        val c = config
        val wasStrict = strict()
        val before = CATEGORIES.associateWith { granted(it) }
        val required = requiredCategories()
        val cats = CATEGORIES.associateWith { it in required || choices[it] == true }
        // Version and config are read together with the config swap in fetchConfig: a choice made while the config arrives is never left on version 0.
        val s = synchronized(lock) { Stored(stored?.id ?: uuid7(), config?.version ?: 0, System.currentTimeMillis(), cats, source).also { stored = it; consentRev++ } }
        val withdrawn = cats.any { (k, v) -> !v && before[k] == true }
        val hadPersisted = persisted
        val forget = !cats.getValue("analytics") && (withdrawn || hadPersisted || refuseExempt)
        // The refusal of the exempt measurement stays until the visitor accepts audience measurement (or it expires).
        if (cats.getValue("analytics")) refusedAt = 0L else if (refuseExempt) refusedAt = System.currentTimeMillis()
        val refused = refusedAt
        var replaced = false
        // Everything that touches files is queued on the io thread, behind any state write already queued: deleting state.json from here
        // while a saveState() was still waiting there brought the file back.
        bg {
            dir.mkdirs()
            writeStored(stored ?: s) // the current one: the config may have given it its version while this task waited
            if (refused > 0) File(dir, REFUSED_FILE).writeText(refused.toString()) else File(dir, REFUSED_FILE).delete()
            if (withdrawn || forget) { // FR-CMP-07: withdrawal deletes persistent ids and empties the queues
                // The consent receipts are not analytics data. Replay chunks go with the analytics consent too: replay needs both.
                if (!cats.getValue("analytics")) queue.purge { it != OfflineQueue.CONSENT_PATH }
                else if (!cats.getValue("replay")) queue.purge { REPLAY_PATH in it }
            }
            if (!cats.getValue("analytics")) { File(dir, STATE_FILE).delete(); File(dir, FLAGS_FILE).delete(); File(dir, "crash").deleteRecursively() }
            // Without a config the policy version is unknown: the receipt is sent once it arrives (adoptPendingChoice), never with version 0.
            if (s.version != 0) queue.add(OfflineQueue.CONSENT_PATH, gzip(ConsentRecord(key, s.id, s.version, cats, if (withdrawn) "withdraw" else source).toJson().toString().toByteArray()))
            flushNow()
        }
        synchronized(lock) {
            flagCalled.clear() // a $feature_flag_called refused or dropped before this choice is sent again at the next evaluation, as on the web
            if (!cats.getValue("analytics")) {
                // Nothing was persisted before and the exempt measurement goes on: keep its in-memory id, session and events.
                if (before.getValue("analytics") || hadPersisted || c?.exemptAnalytics != true || refuseExempt) { buffer.clear(); anon = "anon_" + uuid7(); sid = null; persisted = false; epoch++; replaced = true; identityRev++ }
            }
            // An identified user needs personalization AND the persistent measurement: the exempt measurement stays anonymous.
            if (!cats.getValue("personalization") || !cats.getValue("analytics")) {
                user = null; traits = emptyMap(); pendingIdentify = null; identityRev++
                val clean = anonymize(buffer, anon); buffer.clear(); buffer.addAll(clean) // what is already queued loses the user as well
                saveState()
            }
        }
        if (withdrawn || forget) refreshServerFlags()
        if (wasStrict && cats.getValue("analytics")) reloadFlags() // strict measurement fetched no flag: evaluated from now on
        else if (!wasStrict && strict()) synchronized(lock) { sticky.clear() } // back to strict: flags give their default again
        if (!cats.getValue("replay") || !cats.getValue("analytics") || replaced) replay.discard() // a chunk of the session of the replaced id must not go out under the new one
        replay.refresh()
        applyPendingIdentify()
    }

    // ---- events --------------------------------------------------------------------------------------------------

    private fun rotateSession(now: Long) {
        if (sid != null && now - lastActivity <= opt.sessionTimeoutMs) { lastActivity = now; return }
        val old = sid
        // Dated when the session was last active (not when the next activity wakes it up), and subject to the same consent and sampling as any event.
        if (old != null && admitted(config)) buffer += build("\$session_end", null, old, lastActivity)
        replay.flushChunk()
        // Flags keep their value for the session only: a new one evaluates them again (with the definitions known by then).
        sid = uuid7(now); seq = 0; sessionRoll = Math.random(); flagCalled.clear(); sticky.clear(); triggers.reset(); lastActivity = now
        saveState()
    }

    private fun build(event: String, props: Map<String, Any?>?, session: String?, now: Long) = IngestEvent(
        // Strict measurement is anonymous whatever state is around: a user id never goes out with it (the server refuses it as well).
        uuid7(now), event, isoTs(now), (if (strict()) null else user) ?: anon, identified = user != null && !strict(), sessionId = session, environment = env,
        props = device.context() + screenProps() + (props ?: emptyMap()),
    )

    private fun screenProps(): Map<String, Any?> = screenName?.let { mapOf("screen" to it) } ?: emptyMap()

    /** What flag rules see, as on the web: the event context, the platform, then the user's traits, which win (the server does the same). */
    private fun flagProps(): Map<String, Any?> = device.context() + screenProps() + mapOf("\$platform" to "android") + traits

    /** Consent and sampling of the current session. Without a config nothing is known yet: kept, and decided when it arrives (see sampleBuffer). */
    private fun admitted(cfg: Config?) = cfg == null || (allowed("analytics") && sessionRoll < cfg.sampleSessions && Math.random() < cfg.sampleEvents)

    /** Events buffered before the config was known are sampled once it is: they used to bypass the sampling. */
    private fun sampleBuffer(c: Config) = synchronized(lock) {
        if (sessionRoll >= c.sampleSessions) buffer.removeAll { it.event != EV_IDENTIFY }
        else buffer.removeAll { it.event != EV_IDENTIFY && Math.random() >= c.sampleEvents }
    }

    /** Events kept while the config was unknown, once it says the measurement is strict: only STRICT_EVENTS stay, marked. */
    private fun strictBuffer() = synchronized(lock) {
        buffer.removeAll { it.event !in STRICT_EVENTS || it.identified }
        for (i in buffer.indices) { val e = buffer[i]; if (e.props?.get("\$strict") != true) buffer[i] = e.copy(props = e.props.orEmpty() + ("\$strict" to true)) }
    }

    private fun trigger(fired: Boolean) { if (fired) main.post { replay.refresh() } }

    fun emit(event: String, props: Map<String, Any?>? = null) {
        var flushNow = false
        synchronized(lock) {
            val now = System.currentTimeMillis()
            rotateSession(now)
            val cfg = config
            val strictNow = cfg != null && strict()
            if (strictNow && event !in STRICT_EVENTS) return // custom events, errors, flag calls: dropped, not sent later
            if (cfg == null || admitted(cfg)) {
                // `$replay` on each screen, decided for the session it belongs to (after the rotation): whether it is recorded, and why not.
                val state = if (event == EV_SCREEN) runCatching { replay.state() }.getOrNull() else null
                val p = if (state == null) props else props.orEmpty() + ("\$replay" to state)
                buffer += build(event, sanitizeProps(if (strictNow) p.orEmpty() + ("\$strict" to true) else p), sid, now)
                if (buffer.size > 500) buffer.removeAt(0) // pending-config / offline-exempt buffer stays bounded
                flushNow = buffer.size >= opt.flushAt && cfg != null
            }
        }
        // After the session is settled (a new session resets the triggers: the event that opens one must still count), and whether or
        // not the event itself was sampled out, as on the web.
        // Under the lock, like the swap in fetchConfig: a trigger fired while a fresh config arrives is not lost with the old object.
        trigger(synchronized(lock) { if (event == EV_ERROR) triggers.error() else triggers.event(event) })
        if (flushNow) flush()
    }

    fun screen(name: String) { screenName = name; emit("\$screen", mapOf("screen" to name, "name" to name)); trigger(synchronized(lock) { triggers.screen(name) }); replay.onScreen(name) }

    /** An identified user needs personalization AND the persistent measurement: the exempt measurement stays anonymous. */
    private fun mayIdentify() = config != null && granted("personalization") && persistent()

    fun identify(userId: String, userTraits: Map<String, Any?>) {
        if (userId.isEmpty()) return
        val t = sanitizeProps(userTraits) ?: emptyMap()
        if (!mayIdentify()) { synchronized(lock) { pendingIdentify = userId to t }; return } // applied when the config and the consent are there
        doIdentify(userId, t)
    }

    private fun applyPendingIdentify() {
        val p = synchronized(lock) { pendingIdentify?.takeIf { mayIdentify() }?.also { pendingIdentify = null } } ?: return
        doIdentify(p.first, p.second)
    }

    private fun doIdentify(userId: String, userTraits: Map<String, Any?>) {
        synchronized(lock) {
            val previous = anon
            // The same user merges new traits into the old ones; another user starts from their own (web SDK rule). $identify carries the new ones.
            traits = if (user == userId) traits + userTraits else userTraits
            user = userId
            identityRev++
            flagCalled.clear()
            val now = System.currentTimeMillis()
            rotateSession(now)
            buffer += build(EV_IDENTIFY, null, sid, now).copy(anonymousId = previous, traits = userTraits)
            saveState()
        }
        flush()
        refreshServerFlags() // new distinct_id; already evaluated flags stay sticky
    }

    fun reset() {
        flushNow0()
        synchronized(lock) { anon = "anon_" + uuid7(); user = null; traits = emptyMap(); pendingIdentify = null; sid = null; flagCalled.clear(); sticky.clear(); identityRev++; saveState() }
        refreshServerFlags()
    }

    private fun flushNow0() = bg { flushNow() }
    fun flush() = flushNow0()

    /** Caller holds [lock]. */
    private fun saveState() {
        if (!persistent()) return
        persisted = true
        val j = JSONObject().put("anon", anon).put("sid", sid ?: "").put("last", lastActivity).put("seq", seq).put("roll", sessionRoll).put("user", user ?: "").put("traits", JSONObject(traits))
        val ep = epoch
        // Re-checked when it runs: a refusal queued meanwhile must not find this write coming back after its deletion.
        bg { if (persistent() && epoch == ep) { dir.mkdirs(); File(dir, STATE_FILE).writeText(j.toString()) } }
    }

    fun nextSeq(): Int = synchronized(lock) { seq++.also { saveState() } }

    // ---- sending -------------------------------------------------------------------------------------------------

    private fun flushNow() {
        replay.flushChunk(sync = true)
        if (config == null) { fetchConfig(); if (config == null) return }
        var batchEpoch = 0
        val events = synchronized(lock) { batchEpoch = epoch; ArrayList(buffer) }
        onBatchTaken?.invoke()
        if (events.isNotEmpty()) sendBatch(events, batchEpoch)
        drain()
    }

    /**
     * The buffer is emptied only once the events are safe: serialised, then written to the queue or accepted by the server. Whatever fails
     * before that (disk full, a serialisation error) leaves them in the buffer for the next flush, instead of losing them.
     */
    private fun sendBatch(events: List<IngestEvent>, batchEpoch: Int) {
        fun done(sent: Collection<IngestEvent>) = synchronized(lock) { if (epoch == batchEpoch) buffer.removeAll(sent.toSet()) }
        if (!allowed("analytics")) { done(events); return } // consent not given (or withdrawn): dropped, as before
        val good = events.filter { runCatching { it.toJson() }.isSuccess }
        if (good.size < events.size) done(events - good.toSet()) // an event that cannot be serialised is dropped alone
        if (good.isEmpty()) return
        val body = gzip(EventBatch(key, isoTs(), consentState(), good).toJson().toString().toByteArray())
        // A refusal that landed meanwhile replaced the id these events carry: they are neither sent nor put back (the buffer was emptied by the refusal).
        if (synchronized(lock) { epoch != batchEpoch }) return
        if (persistent()) { queue.add(EVENTS, body); done(good); return } // false (too big for the queue): dropped, retrying cannot help
        if (!device.online() || System.currentTimeMillis() < retryAt) return // offline or backing off: they stay in memory (bounded)
        val r = transport.post(EVENTS, body)
        when (sendOutcome(r.code)) {
            Outcome.OK -> { failures = 0; done(good) }
            Outcome.DROP -> done(good) // a final refusal is not retried for ever
            Outcome.RETRY -> scheduleRetry(r.retryAfterSec)
        }
    }

    private fun scheduleRetry(retryAfterSec: Long) {
        val delay = backoffMs(failures++, retryAfterSec)
        retryAt = System.currentTimeMillis() + delay
        synchronized(lock) { if (retryScheduled) return; retryScheduled = true }
        main.postDelayed({ retryScheduled = false; retryAt = 0; flush() }, delay)
    }

    private fun drain() {
        if (!device.online() || System.currentTimeMillis() < retryAt) return
        for (f in queue.files()) {
            val item = queue.read(f) ?: continue
            if (REPLAY_PATH in item.path && (opt.replay.wifiOnly || config?.wifiOnly == true) && !device.unmetered()) continue
            val r = transport.post(item.path, item.body)
            when (sendOutcome(r.code)) {
                Outcome.OK, Outcome.DROP -> { // other final 4xx: never retried
                    f.deleteBestEffort()
                    if (r.code == 403 && REPLAY_PATH in item.path) replayRefused()
                }
                Outcome.RETRY -> {
                    // 401 / 404: kept and counted (in the file name), dropped at the cap so that a revoked key does not block the queue for ever.
                    if ((r.code == 401 || r.code == 404) && queue.recordRejection(f)) continue
                    scheduleRetry(r.retryAfterSec); return // keep the file and back off
                }
            }
        }
        failures = 0
    }

    /** 403 on a replay chunk (no replay consent on record, or replay switched off): the other chunks would get the same answer, and capture stops until resume() or the next launch. */
    private fun replayRefused() {
        queue.purge { REPLAY_PATH in it }
        main.post { replay.refuse() }
    }

    private fun fetchConfig() {
        if (!device.online()) return
        val r = transport.get("/i/v1/config")
        if (r.code !in 200..299) return
        val c = runCatching { Config(JSONObject(r.body)) }.getOrNull()?.takeIf { it.valid } ?: return
        dir.mkdirs(); File(dir, "config.json").writeText(r.body)
        val first = config == null // with a cached config, emit() has sampled every event already
        val pending = synchronized(lock) { config = c; triggers = c.triggers.after(triggers); adoptPendingChoice(c) }
        if (pending != null) { writeStored(pending); queue.add(OfflineQueue.CONSENT_PATH, gzip(ConsentRecord(key, pending.id, pending.version, pending.categories, pending.source).toJson().toString().toByteArray())) }
        if (lapsedChoice()) { synchronized(lock) { stored = null }; dropLapsedData() }
        if (!persistent()) { File(dir, STATE_FILE).delete(); File(dir, FLAGS_FILE).delete() }
        if (first) sampleBuffer(c)
        if (strict()) strictBuffer()
        main.post { replay.refresh() }
        applyPendingIdentify()
    }

    private fun writeStored(s: Stored) {
        dir.mkdirs()
        val j = JSONObject().put("id", s.id).put("version", s.version).put("ts", s.ts).put("categories", JSONObject(s.categories))
        if (s.version == 0) j.put("source", s.source)
        File(dir, "consent.json").writeText(j.toString())
    }

    /** Caller holds [lock]. A choice made before any config was known takes the policy version of the config that arrives, if it is still within its validity. */
    private fun adoptPendingChoice(c: Config): Stored? {
        val s = stored ?: return null
        if (s.version != 0 || System.currentTimeMillis() - s.ts >= c.validityDays * 86_400_000L) return null
        return Stored(s.id, c.version, s.ts, s.categories, s.source).also { stored = it }
    }

    /** A choice is stored, consent is required, and it has expired or belongs to another policy version. */
    private fun lapsedChoice(atStart: Boolean = false): Boolean { val c = config ?: return false; val s = stored ?: return false; return c.consentEnabled && !(atStart && s.version == 0) && validChoice() == null }

    /** The choice no longer holds: what was kept under it goes (queued events and replay, identifiers, flags, crashes, loaded state), only consent receipts stay. */
    private fun dropLapsedData() {
        queue.purge { it != OfflineQueue.CONSENT_PATH }
        File(dir, "consent.json").delete(); File(dir, STATE_FILE).delete(); File(dir, FLAGS_FILE).delete(); File(dir, "crash").deleteRecursively()
        var replaced = false
        synchronized(lock) {
            if (persisted) { buffer.clear(); anon = "anon_" + uuid7(); sid = null; user = null; traits = emptyMap(); pendingIdentify = null; persisted = false; epoch++; replaced = true }
        }
        if (replaced) { replay.discard(); refreshServerFlags() }
    }

    // ---- crashes (FR-RPK-09) -------------------------------------------------------------------------------------

    private fun installCrashHandler() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            // Our own failures (I/O, OOM, any exception) are swallowed so the previous handler always runs afterwards. Not a hard guarantee
            // against blocking: both steps take monitors (Client.lock, and OfflineQueue's, which purge holds while it reads every queued file),
            // so a crash can wait for another thread to release them. That is why the $error, the most useful write, goes FIRST: if the
            // process is killed while we wait on the buffer, the crash itself is already on disk.
            runCatching { awaitLoaded(CRASH_WAIT_MS) } // a crash right after the launch: the consent on disk decides whether it may be written
            runCatching { if (persistent() && opt.captureCrashes) {
                val ev = synchronized(lock) { build(EV_ERROR, errorProps(e), sid, System.currentTimeMillis()) }
                File(dir, "crash").apply { mkdirs() }.let { File(it, "${ev.id}.json").writeText(ev.toJson().toString()) }
            } }
            runCatching { persistBufferOnCrash() }
            previous?.uncaughtException(t, e)
        }
    }

    /**
     * Buffered events (flushed at flushAt events or every flushIntervalMs) would die with the process: write them to the persistent queue,
     * synchronously and without network, so they go out on the next launch. Only when events may be written to disk at all.
     */
    private fun persistBufferOnCrash() {
        if (!persistent() || !allowed("analytics")) return
        val events = synchronized(lock) { ArrayList(buffer).also { buffer.clear() } }
        if (events.isEmpty()) return
        queue.add(EVENTS, gzip(EventBatch(key, isoTs(), consentState(), events).toJson().toString().toByteArray()))
    }

    fun errorProps(e: Throwable): Map<String, Any?> {
        // Cut first (bounded work), redacted, cut again: a token split by the first cut is not left half there.
        // Same caps as the web SDK and the server's fingerprint: message 500, stack 4000 characters.
        val stack = redactText(e.stackTraceToString().take(8000)).take(4000)
        return mapOf("message" to redactText((e.message ?: e.javaClass.name).take(1000)).take(500), "stack" to stack, "type" to e.javaClass.name,
            "fingerprint" to murmur3(e.javaClass.name + (e.stackTrace.firstOrNull() ?: "")).toString(16), "release" to release(device.appVersion, device.appBuild))
    }

    // Persisted crash events go out on the next launch, if the persistent measurement is (still) allowed. The file is deleted only once
    // its event is in the queue (a crash right after the launch used to lose it with the buffer); without a config nothing is decided yet.
    private fun loadCrashes() {
        val files = File(dir, "crash").listFiles() ?: return
        if (config == null) return
        for (f in files) {
            if (!persistent()) { f.delete(); continue } // consent gone or expired: discarded, and never sent under an anonymous measurement
            val ev = runCatching { f.readText().let(::JSONObject).let { j ->
                IngestEvent(j.getString("id"), EV_ERROR, j.getString("ts"), j.getString("distinct_id"), j.optBoolean("identified"),
                    sessionId = j.optString("session_id").ifEmpty { null }, environment = env, props = j.getJSONObject("props").toMap())
            } }.getOrNull()
            if (ev == null) { f.delete(); continue } // unreadable: nothing to keep
            if (runCatching { queue.add(EVENTS, gzip(EventBatch(key, isoTs(), consentState(), listOf(ev)).toJson().toString().toByteArray())) }.getOrDefault(false)) f.delete()
        }
    }

    // ---- flags ---------------------------------------------------------------------------------------------------

    fun fetchFlags() {
        if (!device.online() || strict()) return // strict measurement: no flag call at all
        val r = transport.get("/i/v1/flags/definitions?env=$env")
        if (r.code !in 200..299) return
        val defs = runCatching { parseDefsLenient(r.body) }.getOrNull() ?: return
        flagDefs = defs
        dir.mkdirs(); File(dir, "flags.json").writeText(r.body)
        fetchServerFlags()
    }

    private fun fetchServerFlags() {
        val gen = serverFlags.generation()
        val (id, props) = synchronized(lock) { (user ?: anon) to flagProps() }
        if (!allowed(if (synchronized(lock) { user } != null) "personalization" else "analytics")) return
        val body = JSONObject().put("api_key", key).put("distinct_id", id).put("environment", env).put("properties", JSONObject(props)).toString()
        val r = transport.post("/i/v1/flags", body.toByteArray())
        if (r.code !in 200..299) return
        val parsed = runCatching { parseServerFlags(r.body) }.getOrNull() ?: return
        // check and assignment under the same lock: an identity change or invalidation in between makes the answer stale
        synchronized(lock) { if (!serverFlags.offer(gen, id, user ?: anon, parsed)) return }
        if (persistent()) File(dir, FLAGS_FILE).writeText(JSONObject().put("id", id).put("r", JSONObject(r.body)).toString())
    }

    /** Identity or consent changed: drop server-computed flags (memory + disk) and fetch for the current identity. */
    private fun refreshServerFlags() {
        synchronized(lock) { serverFlags.invalidate(); sticky.keys.retainAll { it in flagDefs } } // sticky server values go too
        bg { File(dir, FLAGS_FILE).delete(); fetchFlags() }
    }

    fun reloadFlags() { synchronized(lock) { sticky.clear() }; bg { fetchFlags() } }

    fun evaluate(flag: String): FlagResult? {
        if (strict()) return null // the caller's default; no $feature_flag_called either
        // The session first: a new one clears the kept values, and must not do it between this evaluation and its $feature_flag_called.
        val (id, props) = synchronized(lock) { rotateSession(System.currentTimeMillis()); (user ?: anon) to flagProps() }
        val res = synchronized(lock) { sticky[flag] }
            ?: resolveFlag(flag, flagDefs, serverFlags.flags, id, props)?.also { synchronized(lock) { sticky[flag] = it } } ?: return null
        val first = synchronized(lock) { flagCalled.add(flag) }
        if (first) emit("\$feature_flag_called", mapOf("flag" to flag, "enabled" to res.enabled) + (res.variant?.let { mapOf("variant" to it) } ?: emptyMap()))
        return res
    }

    // ---- lifecycle -----------------------------------------------------------------------------------------------

    private inner class Lifecycle : Application.ActivityLifecycleCallbacks {
        private val tick = object : Runnable { override fun run() { flush(); main.postDelayed(this, opt.flushIntervalMs) } }

        override fun onActivityStarted(a: Activity) {
            if (activities.start()) {
                main.removeCallbacks(tick); main.postDelayed(tick, opt.flushIntervalMs) // after a rotation the previous tick may still be queued: never stack two
                // Back in the foreground: definitions changed meanwhile (a flag switched off) are fetched again, at most once per FLAGS_REFRESH_MS.
                val now = System.currentTimeMillis()
                if (now - flagsAskedAt >= FLAGS_REFRESH_MS) { flagsAskedAt = now; bg { fetchFlags() } }
            }
        }

        override fun onActivityStopped(a: Activity) {
            if (activities.stop() && !a.isChangingConfigurations) { main.removeCallbacks(tick); flush() } // background: seal + send
        }

        override fun onActivityResumed(a: Activity) {
            awaitLoaded()
            if (opt.autoScreens) screen(a.javaClass.simpleName)
            replay.onResume(a)
        }

        override fun onActivityPaused(a: Activity) = replay.onPause(a)
        override fun onActivityCreated(a: Activity, b: Bundle?) { /* not needed */ }
        override fun onActivitySaveInstanceState(a: Activity, b: Bundle) { /* not needed */ }
        override fun onActivityDestroyed(a: Activity) { /* not needed */ }
    }

    companion object { const val EVENTS = "/i/v1/events" }
}

internal fun JSONObject.toMap(): Map<String, Any?> = keys().asSequence().associateWith { get(it).takeIf { v -> v !== JSONObject.NULL } }

/**
 * Until this version the SDK kept its state in filesDir, which Auto Backup copies to the cloud and to a new phone: the anonymous id, the
 * session, the consent choice and the queued events came back on another device (two devices under one id, a choice never made there).
 * It now lives in noBackupFilesDir, which backup and device transfer skip. The old folder is moved once, and never stays behind (the next
 * backup would carry it again). A folder already in the new place wins: an old one next to it is a leftover or a restored backup.
 */
internal fun migrateLegacyDir(legacy: File, target: File, rename: (File, File) -> Boolean = { from, to -> from.renameTo(to) }) {
    if (!legacy.exists()) return
    // Never the same folder (a platform that would hand back filesDir): deleting the "legacy" one would wipe the state at every launch.
    if (runCatching { legacy.canonicalFile == target.canonicalFile }.getOrDefault(true)) return
    val staging = File(target.parentFile, target.name + ".moving")
    if (!target.exists()) {
        target.parentFile?.mkdirs()
        if (!rename(legacy, target)) {
            // The rename was refused: copy into a staging folder, renamed at the end, so that an interrupted copy is never read as the state.
            staging.deleteRecursively()
            if (runCatching { legacy.copyRecursively(staging, overwrite = true) }.getOrDefault(false)) rename(staging, target)
        }
    }
    staging.deleteRecursively()
    legacy.deleteRecursively()
}

internal const val DIR_NAME = "sheeptrack"
/** How long the public API waits for the saved state at most (see Client.awaitLoaded), and the crash handler before it writes the crash. */
private const val LOAD_WAIT_MS = 2_000L
private const val CRASH_WAIT_MS = 500L
private const val FLAGS_REFRESH_MS = 30_000L
private const val FLAGS_FILE = "flags-server.json"
private const val STATE_FILE = "state.json"
private const val REPLAY_PATH = "/replay/"
private const val EV_IDENTIFY = "\$identify"
private const val EV_ERROR = "\$error"
private const val EV_SCREEN = "\$screen"
private const val REFUSED_FILE = "exempt_refused"
/** Same list as STRICT_EVENTS in packages/protocol/src/index.ts. */
internal val STRICT_EVENTS = setOf("\$pageview", "\$screen", "\$autocapture", "\$scroll_depth")
