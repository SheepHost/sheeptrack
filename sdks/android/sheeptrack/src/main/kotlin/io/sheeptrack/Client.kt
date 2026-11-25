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

private class Stored(val id: String, val version: Int, val ts: Long, val categories: Map<String, Boolean>)

internal class Client(val app: Application, val key: String, val opt: Options) {
    val io = Executors.newSingleThreadExecutor { Thread(it, "sheeptrack-io").apply { isDaemon = true } }
    val main = Handler(Looper.getMainLooper())
    val device = Device(app)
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
    private var started = 0

    val sessionId get() = sid
    val distinctId get() = synchronized(lock) { user ?: anon }

    init {
        runCatching { config = Config(JSONObject(File(dir, "config.json").readText())).takeIf { it.valid } }
        runCatching { stored = File(dir, "consent.json").readText().let(::JSONObject).let { j ->
            Stored(j.getString("id"), j.optInt("version"), j.optLong("ts"), CATEGORIES.associateWith { j.getJSONObject("categories").optBoolean(it) })
        } }
        runCatching { flagDefs = parseDefs(File(dir, "flags.json").readText()) }
        triggers = config?.triggers ?: triggers
        if (config != null && !persistent()) File(dir, "state.json").delete()
        else runCatching { File(dir, "state.json").readText().let(::JSONObject).let { j ->
            anon = j.getString("anon"); sid = j.optString("sid").ifEmpty { null }
            lastActivity = j.optLong("last"); seq = j.optInt("seq"); persisted = true
            if (allowed("personalization")) { user = j.optString("user").ifEmpty { null }; traits = j.optJSONObject("traits")?.toMap() ?: emptyMap() } else user = null
        } }
        // server flags are only reused for the identity they were computed for
        if (persistent()) runCatching { File(dir, "flags-server.json").readText().let(::JSONObject).let { j ->
            if (j.getString("id") == (user ?: anon)) serverFlags.flags = parseServerFlags(j.getJSONObject("r").toString())
        } }
        app.registerActivityLifecycleCallbacks(Lifecycle())
        device.onNetworkAvailable { flush() }
        installCrashHandler()
        io.execute { loadCrashes(); fetchConfig(); fetchFlags(); flushNow() }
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

    fun consentState() = ConsentState(stored?.id, stored?.version, CATEGORIES.associateWith { allowed(it) })
    fun consentCategories() = CATEGORIES.associateWith { allowed(it) }
    fun hasValidChoice() = validChoice() != null || config?.consentEnabled == false

    fun applyChoice(choices: Map<String, Boolean>, source: String) {
        val c = config
        val before = CATEGORIES.associateWith { granted(it) }
        val cats = CATEGORIES.associateWith { it == "necessary" || choices[it] == true }
        val s = Stored(stored?.id ?: uuid7(), c?.version ?: 0, System.currentTimeMillis(), cats)
        stored = s
        val withdrawn = cats.any { (k, v) -> !v && before[k] == true }
        val hadPersisted = persisted
        val forget = !cats.getValue("analytics") && (withdrawn || hadPersisted)
        io.execute {
            dir.mkdirs()
            File(dir, "consent.json").writeText(JSONObject().put("id", s.id).put("version", s.version).put("ts", s.ts).put("categories", JSONObject(s.categories)).toString())
            if (withdrawn || forget) { // FR-CMP-07: withdrawal deletes persistent ids and empties the queues
                if (!cats.getValue("analytics")) queue.purge { "/replay/" !in it && it != OfflineQueue.CONSENT_PATH } // the consent receipts are not analytics data
                if (!cats.getValue("replay")) queue.purge { "/replay/" in it }
            }
            queue.add(OfflineQueue.CONSENT_PATH, gzip(ConsentRecord(key, s.id, s.version, cats, if (withdrawn) "withdraw" else source).toJson().toString().toByteArray()))
            flushNow()
        }
        synchronized(lock) {
            if (!cats.getValue("analytics")) {
                File(dir, "state.json").delete(); File(dir, "crash").deleteRecursively()
                // Nothing was persisted before and the exempt measurement goes on: keep its in-memory id, session and events.
                if (before.getValue("analytics") || hadPersisted || c?.exemptAnalytics != true) { buffer.clear(); anon = "anon_" + uuid7(); sid = null; persisted = false; epoch++ }
            }
            if (!cats.getValue("personalization")) { user = null; traits = emptyMap(); saveState() }
        }
        if (withdrawn) refreshServerFlags()
        if (!cats.getValue("replay")) replay.discard()
        replay.refresh()
    }

    // ---- events --------------------------------------------------------------------------------------------------

    private fun rotateSession(now: Long) {
        if (sid != null && now - lastActivity <= opt.sessionTimeoutMs) { lastActivity = now; return }
        val old = sid
        if (old != null) buffer += build("\$session_end", null, old, now)
        replay.flushChunk()
        sid = uuid7(now); seq = 0; sessionRoll = Math.random(); flagCalled.clear(); triggers.reset(); lastActivity = now
        saveState()
    }

    private fun build(event: String, props: Map<String, Any?>?, session: String?, now: Long) = IngestEvent(
        uuid7(now), event, isoTs(now), user ?: anon, identified = user != null, sessionId = session, environment = env,
        props = device.context() + (props ?: emptyMap()),
    )

    private fun trigger(fired: Boolean) { if (fired) main.post { replay.refresh() } }

    fun emit(event: String, props: Map<String, Any?>? = null) {
        trigger(if (event == "\$error") triggers.error() else triggers.event(event))
        val flushNow: Boolean
        synchronized(lock) {
            val now = System.currentTimeMillis()
            rotateSession(now)
            val cfg = config
            if (cfg != null && (!allowed("analytics") || sessionRoll >= cfg.sampleSessions || Math.random() >= cfg.sampleEvents)) return
            buffer += build(event, props, sid, now)
            if (buffer.size > 500) buffer.removeAt(0) // pending-config / offline-exempt buffer stays bounded
            flushNow = buffer.size >= opt.flushAt && cfg != null
        }
        if (flushNow) flush()
    }

    fun screen(name: String) { io.execute { trigger(triggers.screen(name)) }; emit("\$screen", mapOf("screen" to name, "name" to name)); replay.onScreen(name) }

    fun identify(userId: String, userTraits: Map<String, Any?>) {
        if (!allowed("personalization") || config == null) return
        synchronized(lock) {
            val previous = anon
            user = userId; traits = userTraits
            val now = System.currentTimeMillis()
            rotateSession(now)
            buffer += build("\$identify", null, sid, now).copy(anonymousId = previous, traits = userTraits)
            saveState()
        }
        flush()
        refreshServerFlags() // new distinct_id; already evaluated flags stay sticky
    }

    fun reset() {
        flushNow0()
        synchronized(lock) { anon = "anon_" + uuid7(); user = null; traits = emptyMap(); sid = null; flagCalled.clear(); sticky.clear(); saveState() }
        refreshServerFlags()
    }

    private fun flushNow0() = io.execute { flushNow() }
    fun flush() = flushNow0()

    private fun saveState() {
        if (!persistent()) return
        persisted = true
        val j = JSONObject().put("anon", anon).put("sid", sid ?: "").put("last", lastActivity).put("seq", seq).put("user", user ?: "").put("traits", JSONObject(traits))
        io.execute { dir.mkdirs(); File(dir, "state.json").writeText(j.toString()) }
    }

    fun nextSeq(): Int = synchronized(lock) { seq++.also { saveState() } }

    // ---- sending -------------------------------------------------------------------------------------------------

    private fun flushNow() {
        replay.flushChunk(sync = true)
        val cfg = config
        if (cfg == null) { fetchConfig(); if (config == null) return }
        var batchEpoch = 0
        val events = synchronized(lock) { batchEpoch = epoch; ArrayList(buffer).also { buffer.clear() } }
        val toSend = events.filter { allowed("analytics") }
        // A refusal that landed meanwhile replaced the id these events carry: they are dropped, not sent or put back.
        if (toSend.isNotEmpty() && synchronized(lock) { epoch == batchEpoch }) {
            val body = gzip(EventBatch(key, isoTs(), consentState(), toSend).toJson().toString().toByteArray())
            if (persistent()) queue.add(EVENTS, body)
            else if (!sendOnce(EVENTS, body)) synchronized(lock) { if (epoch == batchEpoch) buffer.addAll(0, toSend) }
        }
        drain()
    }

    private fun sendOnce(path: String, body: ByteArray) = device.online() && transport.post(path, body).code in 200..299

    private fun drain() {
        if (!device.online() || System.currentTimeMillis() < retryAt) return
        for (f in queue.files()) {
            val item = queue.read(f) ?: continue
            if ("/replay/" in item.path && (opt.replay.wifiOnly || config?.wifiOnly == true) && !device.unmetered()) continue
            val r = transport.post(item.path, item.body)
            when {
                r.code in 200..299 -> f.delete()
                r.code == 0 || r.code == 429 || r.code >= 500 -> { // retryable: keep the file and back off
                    val delay = backoffMs(failures++, r.retryAfterSec)
                    retryAt = System.currentTimeMillis() + delay
                    synchronized(lock) { if (retryScheduled) return; retryScheduled = true }
                    main.postDelayed({ retryScheduled = false; retryAt = 0; flush() }, delay)
                    return
                }
                else -> f.delete() // other 4xx: never retried (e.g. 403 replay without consent)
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
        config = c; triggers = c.triggers
        if (!persistent()) File(dir, "state.json").delete()
        main.post { replay.refresh() }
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
                val ev = synchronized(lock) { build("\$error", errorProps(e), sid, System.currentTimeMillis()) }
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
        val stack = e.stackTraceToString().take(8192)
        return mapOf("message" to (e.message ?: e.javaClass.name), "stack" to stack, "type" to e.javaClass.name,
            "fingerprint" to murmur3(e.javaClass.name + (e.stackTrace.firstOrNull() ?: "")).toString(16), "release" to release(device.appVersion, device.appBuild))
    }

    // Persisted crash events go out on the next launch, if analytics is (still) allowed.
    private fun loadCrashes() {
        val files = File(dir, "crash").listFiles() ?: return
        for (f in files) {
            val ok = allowed("analytics") && config != null
            if (ok) runCatching { f.readText().let(::JSONObject).let { j ->
                synchronized(lock) { buffer += IngestEvent(j.getString("id"), "\$error", j.getString("ts"), j.getString("distinct_id"), j.optBoolean("identified"),
                    sessionId = j.optString("session_id").ifEmpty { null }, environment = env, props = j.getJSONObject("props").toMap()) }
            } }
            f.delete()
        }
    }

    // ---- flags ---------------------------------------------------------------------------------------------------

    private fun parseDefs(body: String): Map<String, FlagDefinition> =
        JSONObject(body).getJSONArray("flags").let { a -> (0 until a.length()).map { parseFlag(a.getJSONObject(it)) }.filter { !it.serverOnly }.associateBy { it.key } }

    fun fetchFlags() {
        if (!device.online()) return
        val r = transport.get("/i/v1/flags/definitions?env=$env")
        if (r.code !in 200..299) return
        val defs = runCatching { parseDefs(r.body) }.getOrNull() ?: return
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
        if (persistent()) File(dir, "flags-server.json").writeText(JSONObject().put("id", id).put("r", JSONObject(r.body)).toString())
    }

    /** Identity or consent changed: drop server-computed flags (memory + disk) and fetch for the current identity. */
    private fun refreshServerFlags() {
        synchronized(lock) { serverFlags.invalidate(); sticky.keys.retainAll { it in flagDefs } } // sticky server values go too
        io.execute { File(dir, "flags-server.json").delete(); fetchFlags() }
    }

    fun reloadFlags() { synchronized(lock) { sticky.clear() }; io.execute { fetchFlags() } }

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
            if (started++ == 0) { main.removeCallbacks(tick); main.postDelayed(tick, opt.flushIntervalMs) } // after a rotation the previous tick may still be queued: never stack two
        }

        override fun onActivityStopped(a: Activity) {
            if (--started == 0 && !a.isChangingConfigurations) { main.removeCallbacks(tick); flush() } // background: seal + send
        }

        override fun onActivityResumed(a: Activity) {
            if (opt.autoScreens) screen(a.javaClass.simpleName)
            replay.onResume(a)
        }

        override fun onActivityPaused(a: Activity) = replay.onPause(a)
        override fun onActivityCreated(a: Activity, b: Bundle?) {}
        override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
        override fun onActivityDestroyed(a: Activity) {}
    }

    companion object { const val EVENTS = "/i/v1/events" }
}

internal fun JSONObject.toMap(): Map<String, Any?> = keys().asSequence().associateWith { get(it).takeIf { v -> v !== JSONObject.NULL } }
