package io.sheeptrack

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/** Remote project config (GET /i/v1/config). Thin wrapper: absent fields get strict defaults. */
internal class Config(val json: JSONObject) {
    private val consentJson: JSONObject? = json.optJSONObject("consent")
    private val replayJson = json.optJSONObject("replay")
    val consentEnabled get() = consentJson?.optBoolean("enabled", true) ?: true // absent consent object = fail closed
    val version get() = consentJson?.optInt("version", 1) ?: 1
    val exemptAnalytics get() = consentJson?.optBoolean("exempt_analytics") == true
    val validityDays get() = consentJson?.optInt("validity_days", 180) ?: 180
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
    val io = Executors.newSingleThreadExecutor { Thread(it, "sheeptrack-io").apply { isDaemon = true } }
    val main = Handler(Looper.getMainLooper())

    /**
     * Everything that runs on the io thread goes through here: an exception there (disk full, a JSONException, an OutOfMemoryError) would
     * otherwise reach the thread's uncaught handler, which is the host app's crash handler, and take the whole process down.
     */
    private fun bg(task: () -> Unit) {
        try { io.execute { try { task() } catch (t: Throwable) { android.util.Log.w("SheepTrack", "background task failed", t) } } } catch (t: Throwable) { android.util.Log.w("SheepTrack", "background task rejected", t) }
    }
    /** Waits until what is queued on the io thread has run (tests, and callers that need the files to be written). */
    internal fun idle() { io.submit {}.get(10, java.util.concurrent.TimeUnit.SECONDS) }
    /** Test hook: called right after a batch was taken from the buffer, before it is built and sent. */
    @Volatile internal var onBatchTaken: (() -> Unit)? = null
    val dir = File(app.filesDir, "sheeptrack")
    val queue = OfflineQueue(File(dir, "queue"), opt.maxQueueBytes)
    val transport = Transport(opt.host, app.packageName, key)
    val maskRects = ConcurrentHashMap<Any, IntRect>() // Compose masks, in window coordinates
    val replay = ReplayRecorder(this)
    val env = opt.environment ?: if (device.debuggable) "dev" else "prod"

    private val lock = Any()
    @Volatile var config: Config? = null
    private var stored: Stored? = null
    private var anon = "anon_" + uuid7()
    /** The id, session or events in memory were once written to disk (a persistent grant): a refusal must forget them even if that grant has since expired. */
    @Volatile private var persisted = false
    /** Bumped each time a refusal replaces `anon`: events built under the old id are never sent afterwards, even when a failed batch is put back. */
    @Volatile private var epoch = 0
    private var user: String? = null
    private var traits: Map<String, Any?> = emptyMap()
    @Volatile private var sid: String? = null
    private var lastActivity = 0L
    private var sessionRoll = Math.random()
    private var seq = 0
    private val buffer = ArrayList<IngestEvent>()
    private var flagDefs: Map<String, FlagDefinition> = emptyMap()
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

    init {
        runCatching { config = Config(JSONObject(File(dir, "config.json").readText())).takeIf { it.valid } }
        runCatching { stored = File(dir, "consent.json").readText().let(::JSONObject).let { j ->
            Stored(j.getString("id"), j.optInt("version"), j.optLong("ts"), CATEGORIES.associateWith { j.getJSONObject("categories").optBoolean(it) }, j.optString("source", "api"))
        } }
        runCatching { flagDefs = parseDefsLenient(File(dir, "flags.json").readText()) }
        triggers = config?.triggers ?: triggers
        if (lapsedChoice(atStart = true)) { stored = null; bg { dropLapsedData() } } // a pending choice (version 0) waits for the fresh config
        if (config != null && !persistent()) { File(dir, STATE_FILE).delete(); File(dir, FLAGS_FILE).delete() }
        else runCatching { File(dir, STATE_FILE).readText().let(::JSONObject).let { j ->
            anon = j.getString("anon"); sid = j.optString("sid").ifEmpty { null }
            lastActivity = j.optLong("last"); seq = j.optInt("seq"); persisted = true
            if (allowed("personalization")) { user = j.optString("user").ifEmpty { null }; traits = j.optJSONObject("traits")?.toMap() ?: emptyMap() } else user = null
        } }
        // server flags are only reused for the identity they were computed for
        if (persistent()) runCatching { File(dir, FLAGS_FILE).readText().let(::JSONObject).let { j ->
            if (j.getString("id") == (user ?: anon)) serverFlags.flags = parseServerFlags(j.getJSONObject("r").toString())
        } }
        app.registerActivityLifecycleCallbacks(Lifecycle())
        device.onNetworkAvailable { flush() }
        installCrashHandler()
        bg { loadCrashes(); fetchConfig(); fetchFlags(); flushNow() }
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
    fun allowed(cat: String): Boolean = granted(cat) || (cat == "analytics" && config?.exemptAnalytics == true)

    /** Identifiers/events may be written to disk only with a valid analytics choice (or when no consent is required). */
    fun persistent() = config?.let { !it.consentEnabled || validChoice()?.categories?.get("analytics") == true } == true

    /** The id and version of the choice in force: an expired or outdated one is not reported (the server would link the data to a choice that no longer holds). */
    fun consentState(): ConsentState { val s = validChoice(); return ConsentState(s?.id, s?.version, CATEGORIES.associateWith { allowed(it) }) }
    fun consentCategories() = CATEGORIES.associateWith { allowed(it) }
    fun hasValidChoice() = validChoice() != null || config?.consentEnabled == false

    /** The categories the project marks as required (plus "necessary"): "reject all" does not refuse them. */
    private fun requiredCategories(): Set<String> = (runCatching { config?.categories?.filter { it.second }?.map { it.first } }.getOrNull() ?: emptyList()).toSet() + "necessary"

    fun applyChoice(choices: Map<String, Boolean>, source: String) {
        val c = config
        val before = CATEGORIES.associateWith { granted(it) }
        val required = requiredCategories()
        val cats = CATEGORIES.associateWith { it in required || choices[it] == true }
        // Version and config are read together with the config swap in fetchConfig: a choice made while the config arrives is never left on version 0.
        val s = synchronized(lock) { Stored(stored?.id ?: uuid7(), config?.version ?: 0, System.currentTimeMillis(), cats, source).also { stored = it } }
        val withdrawn = cats.any { (k, v) -> !v && before[k] == true }
        val hadPersisted = persisted
        val forget = !cats.getValue("analytics") && (withdrawn || hadPersisted)
        var replaced = false
        // Everything that touches files is queued on the io thread, behind any state write already queued: deleting state.json from here
        // while a saveState() was still waiting there brought the file back.
        bg {
            dir.mkdirs()
            writeStored(stored ?: s) // the current one: the config may have given it its version while this task waited
            if (withdrawn || forget) { // FR-CMP-07: withdrawal deletes persistent ids and empties the queues
                if (!cats.getValue("analytics")) queue.purge { REPLAY_PATH !in it && it != OfflineQueue.CONSENT_PATH } // the consent receipts are not analytics data
                if (!cats.getValue("replay")) queue.purge { REPLAY_PATH in it }
            }
            if (!cats.getValue("analytics")) { File(dir, STATE_FILE).delete(); File(dir, FLAGS_FILE).delete(); File(dir, "crash").deleteRecursively() }
            // Without a config the policy version is unknown: the receipt is sent once it arrives (adoptPendingChoice), never with version 0.
            if (s.version != 0) queue.add(OfflineQueue.CONSENT_PATH, gzip(ConsentRecord(key, s.id, s.version, cats, if (withdrawn) "withdraw" else source).toJson().toString().toByteArray()))
            flushNow()
        }
        synchronized(lock) {
            if (!cats.getValue("analytics")) {
                // Nothing was persisted before and the exempt measurement goes on: keep its in-memory id, session and events.
                if (before.getValue("analytics") || hadPersisted || c?.exemptAnalytics != true) { buffer.clear(); anon = "anon_" + uuid7(); sid = null; persisted = false; epoch++; replaced = true }
            }
            // An identified user needs personalization AND the persistent measurement: the exempt measurement stays anonymous.
            if (!cats.getValue("personalization") || !cats.getValue("analytics")) {
                user = null; traits = emptyMap(); pendingIdentify = null
                val clean = anonymize(buffer, anon); buffer.clear(); buffer.addAll(clean) // what is already queued loses the user as well
                saveState()
            }
        }
        if (withdrawn || forget) refreshServerFlags()
        if (!cats.getValue("replay") || replaced) replay.discard() // a chunk of the session of the replaced id must not go out under the new one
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
        sid = uuid7(now); seq = 0; sessionRoll = Math.random(); flagCalled.clear(); triggers.reset(); lastActivity = now
        saveState()
    }

    private fun build(event: String, props: Map<String, Any?>?, session: String?, now: Long) = IngestEvent(
        uuid7(now), event, isoTs(now), user ?: anon, identified = user != null, sessionId = session, environment = env,
        props = device.context() + (props ?: emptyMap()),
    )

    /** Consent and sampling of the current session. Without a config nothing is known yet: kept, and decided when it arrives (see sampleBuffer). */
    private fun admitted(cfg: Config?) = cfg == null || (allowed("analytics") && sessionRoll < cfg.sampleSessions && Math.random() < cfg.sampleEvents)

    /** Events buffered before the config was known are sampled once it is: they used to bypass the sampling. */
    private fun sampleBuffer(c: Config) = synchronized(lock) {
        if (sessionRoll >= c.sampleSessions) buffer.removeAll { it.event != EV_IDENTIFY }
        else buffer.removeAll { it.event != EV_IDENTIFY && Math.random() >= c.sampleEvents }
    }

    private fun trigger(fired: Boolean) { if (fired) main.post { replay.refresh() } }

    fun emit(event: String, props: Map<String, Any?>? = null) {
        trigger(if (event == EV_ERROR) triggers.error() else triggers.event(event))
        val flushNow: Boolean
        synchronized(lock) {
            val now = System.currentTimeMillis()
            rotateSession(now)
            val cfg = config
            if (cfg != null && !admitted(cfg)) return
            // `$replay` on each screen, decided for the session it belongs to (after the rotation): whether it is recorded, and why not.
            val state = if (event == EV_SCREEN) runCatching { replay.state() }.getOrNull() else null
            buffer += build(event, sanitizeProps(if (state == null) props else props.orEmpty() + ("\$replay" to state)), sid, now)
            if (buffer.size > 500) buffer.removeAt(0) // pending-config / offline-exempt buffer stays bounded
            flushNow = buffer.size >= opt.flushAt && cfg != null
        }
        if (flushNow) flush()
    }

    fun screen(name: String) { bg { trigger(triggers.screen(name)) }; emit("\$screen", mapOf("screen" to name, "name" to name)); replay.onScreen(name) }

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
            user = userId; traits = userTraits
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
        synchronized(lock) { anon = "anon_" + uuid7(); user = null; traits = emptyMap(); pendingIdentify = null; sid = null; flagCalled.clear(); sticky.clear(); saveState() }
        refreshServerFlags()
    }

    private fun flushNow0() = bg { flushNow() }
    fun flush() = flushNow0()

    private fun saveState() {
        if (!persistent()) return
        persisted = true
        val j = JSONObject().put("anon", anon).put("sid", sid ?: "").put("last", lastActivity).put("seq", seq).put("user", user ?: "").put("traits", JSONObject(traits))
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
                Outcome.OK, Outcome.DROP -> f.deleteBestEffort() // other final 4xx: never retried (e.g. 403 replay without consent)
                Outcome.RETRY -> {
                    // 401 / 404: kept and counted (in the file name), dropped at the cap so that a revoked key does not block the queue for ever.
                    if ((r.code == 401 || r.code == 404) && queue.recordRejection(f)) continue
                    scheduleRetry(r.retryAfterSec); return // keep the file and back off
                }
            }
        }
        failures = 0
    }

    private fun fetchConfig() {
        if (!device.online()) return
        val r = transport.get("/i/v1/config")
        if (r.code !in 200..299) return
        val c = runCatching { Config(JSONObject(r.body)) }.getOrNull()?.takeIf { it.valid } ?: return
        dir.mkdirs(); File(dir, "config.json").writeText(r.body)
        val first = config == null // with a cached config, emit() has sampled every event already
        val pending = synchronized(lock) { config = c; adoptPendingChoice(c) }
        triggers = c.triggers
        if (pending != null) { writeStored(pending); queue.add(OfflineQueue.CONSENT_PATH, gzip(ConsentRecord(key, pending.id, pending.version, pending.categories, pending.source).toJson().toString().toByteArray())) }
        if (lapsedChoice()) { synchronized(lock) { stored = null }; dropLapsedData() }
        if (!persistent()) { File(dir, STATE_FILE).delete(); File(dir, FLAGS_FILE).delete() }
        if (first) sampleBuffer(c)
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
        val stack = redactText(e.stackTraceToString().take(16384)).take(8192)
        return mapOf("message" to redactText((e.message ?: e.javaClass.name).take(4096)), "stack" to stack, "type" to e.javaClass.name,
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
        if (!device.online()) return
        val r = transport.get("/i/v1/flags/definitions?env=$env")
        if (r.code !in 200..299) return
        val defs = runCatching { parseDefsLenient(r.body) }.getOrNull() ?: return
        flagDefs = defs
        dir.mkdirs(); File(dir, "flags.json").writeText(r.body)
        fetchServerFlags()
    }

    private fun fetchServerFlags() {
        val gen = serverFlags.generation()
        val (id, props) = synchronized(lock) { (user ?: anon) to device.flagProps(traits) }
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
        val (id, props) = synchronized(lock) { (user ?: anon) to device.flagProps(traits) }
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
            if (activities.start()) { main.removeCallbacks(tick); main.postDelayed(tick, opt.flushIntervalMs) } // after a rotation the previous tick may still be queued: never stack two
        }

        override fun onActivityStopped(a: Activity) {
            if (activities.stop() && !a.isChangingConfigurations) { main.removeCallbacks(tick); flush() } // background: seal + send
        }

        override fun onActivityResumed(a: Activity) {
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

private const val FLAGS_FILE = "flags-server.json"
private const val STATE_FILE = "state.json"
private const val REPLAY_PATH = "/replay/"
private const val EV_IDENTIFY = "\$identify"
private const val EV_ERROR = "\$error"
private const val EV_SCREEN = "\$screen"
