package io.sheeptrack

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Where the Android SDK follows the web SDK and the protocol: replay start rules, flag properties, traits, the `screen` field, flag freshness. */
class AlignmentTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var backend: FakeBackend
    private val all = CATEGORIES.associateWith { true }
    private var saved: Thread.UncaughtExceptionHandler? = null

    @Before fun up() { backend = FakeBackend(); saved = Thread.getDefaultUncaughtExceptionHandler(); Thread.setDefaultUncaughtExceptionHandler { _, _ -> } }
    @After fun down() { backend.stop(); Thread.setDefaultUncaughtExceptionHandler(saved) }

    private fun replayConfig(sampleRate: Double, sessions: Double = 1.0, triggers: String? = null): JSONObject = ClientHarness.config(sessions = sessions).apply {
        getJSONObject("replay").put("enabled", true).put("sample_rate", sampleRate).also { r -> triggers?.let { r.put("triggers", JSONObject(it)) } }
    }

    private fun sdk(config: JSONObject = ClientHarness.config(), opts: ((String) -> Options)? = null, seed: (File) -> Unit = { seedConsent(it, all) }): Sdk {
        backend.config = config
        return if (opts == null) Sdk(tmp, backend, config, seed) else Sdk(tmp, backend, config, seed, opts)
    }

    // ---- replay start rules -----------------------------------------------------------------------------------------

    @Test fun aTriggerStartsReplayOutsideTheSampleRate_andTheSampleRateStillWorksWhenTriggersAreSet() {
        val outside = sdk(replayConfig(sampleRate = 0.0, triggers = """{"events":["checkout"]}"""))
        outside.client.emit("browse")
        assertFalse("outside the sample rate, no trigger yet", outside.client.mayRecord())
        outside.client.emit("checkout")
        assertTrue("the trigger fired", outside.client.mayRecord())

        // Web rule: triggers add sessions, they do not replace the sample rate (the old Android code recorded only triggered sessions).
        val inside = sdk(replayConfig(sampleRate = 1.0, triggers = """{"events":["checkout"]}"""))
        inside.client.emit("browse")
        assertTrue(inside.client.mayRecord())
    }

    @Test fun theEventThatOpensASessionCanFireATrigger() {
        val s = sdk(replayConfig(sampleRate = 0.0, triggers = """{"events":["checkout"],"url_patterns":["Pay*"]}"""))
        s.client.emit("checkout") // the very first event: it creates the session, which resets the triggers
        assertTrue(s.client.mayRecord())
        val t = sdk(replayConfig(sampleRate = 0.0, triggers = """{"url_patterns":["Pay*"]}"""))
        t.client.screen("PayActivity")
        assertTrue("a first screen too", t.client.mayRecord())
    }

    @Test fun aTriggerCountsEvenWhenItsEventIsSampledOut() {
        val s = sdk(replayConfig(sampleRate = 0.0, triggers = """{"events":["checkout"]}""").apply { getJSONObject("sampling").put("events", 0.0) })
        s.client.emit("checkout")
        assertTrue(s.client.mayRecord())
    }

    @Test fun aSessionOutsideTheSessionSamplingIsNeverRecorded_evenWhenATriggerFires() {
        val s = sdk(replayConfig(sampleRate = 1.0, sessions = 0.0, triggers = """{"on_error":true}"""))
        s.client.emit("\$error")
        assertFalse(s.client.mayRecord())
    }

    @Test fun replayNeedsTheAnalyticsConsentToo() {
        val s = sdk(replayConfig(sampleRate = 1.0), seed = { seedConsent(it, mapOf("replay" to true)) })
        assertFalse(s.client.replayConsented()); assertFalse(s.client.mayRecord())
        s.client.applyChoice(mapOf("replay" to true, "analytics" to true), "api"); s.idle()
        assertTrue(s.client.replayConsented()); assertTrue(s.client.mayRecord())
    }

    @Test fun withdrawingAnalyticsPurgesQueuedReplayChunks() {
        backend.statuses = mapOf("/i/v1" to 503) // nothing leaves: the queue is what it is
        val s = sdk(replayConfig(sampleRate = 1.0))
        s.client.queue.add("/i/v1/replay/s1/frames?seq=0", gzip("{}".toByteArray())); s.idle()
        s.client.applyChoice(mapOf("replay" to true), "api"); s.idle()
        assertEquals(listOf(OfflineQueue.CONSENT_PATH), s.queued())
    }

    @Test fun a403OnAReplayChunkDropsTheOtherQueuedChunksButNotTheEvents() {
        val s = sdk(replayConfig(sampleRate = 1.0))
        s.idle(); backend.requests.clear()
        backend.statuses = mapOf("/i/v1/replay" to 403)
        s.client.queue.add("/i/v1/replay/s1/frames?seq=0", gzip("{}".toByteArray()))
        s.client.queue.add("/i/v1/replay/s1/frames?seq=1", gzip("{}".toByteArray()))
        s.client.queue.add(Client.EVENTS, gzip("""{"batch":[]}""".toByteArray()))
        s.client.flush(); s.idle()
        assertEquals("one refusal is enough", 1, backend.requests.count { it.path.startsWith("/i/v1/replay/") })
        assertEquals(1, backend.count(Client.EVENTS))
        assertEquals(emptyList<String>(), s.queued())
    }

    // ---- flags ------------------------------------------------------------------------------------------------------

    private fun flag(key: String, vararg conds: Triple<String, String, Any?>) = JSONObject().put("key", key).put("active", true).put("rollout_percent", 100)
        .put("groups", JSONArray().put(JSONObject().put("conditions", JSONArray().apply { conds.forEach { (p, o, v) -> put(JSONObject().put("property", p).put("operator", o).put("value", v)) } })))

    private fun defs(vararg f: JSONObject) = JSONObject().put("flags", JSONArray().apply { f.forEach { put(it) } }).toString()

    @Test fun flagRulesSeeTheContextThePlatformAndTheScreen_traitsWin() {
        backend.flagDefs = defs(
            flag("platform", Triple("\$platform", "eq", "android")),
            flag("checkout-screen", Triple("screen", "eq", "Checkout")),
            flag("trait-wins", Triple("\$platform", "eq", "tv")),
        )
        val s = sdk()
        s.idle() // the definitions of the backend
        assertTrue(s.client.evaluate("platform")!!.enabled)
        s.client.screen("Checkout")
        assertTrue(s.client.evaluate("checkout-screen")!!.enabled)
        assertFalse(s.client.evaluate("trait-wins")!!.enabled)
        s.client.identify("u1", mapOf("\$platform" to "tv")); s.idle()
        s.client.reloadFlags(); s.idle()
        assertTrue("a trait overrides the context, as on the web and the server", s.client.evaluate("trait-wins")!!.enabled)
    }

    @Test fun theSameUserMergesTraits_anotherUserStartsFromHisOwn() {
        backend.flagDefs = defs(flag("both", Triple("plan", "eq", "pro"), Triple("team", "eq", "a")))
        val s = sdk()
        s.idle()
        s.client.identify("u1", mapOf("plan" to "pro")); s.client.identify("u1", mapOf("team" to "a")); s.idle()
        assertTrue(s.client.evaluate("both")!!.enabled)
        s.client.identify("u2", mapOf("team" to "a")); s.client.reloadFlags(); s.idle()
        assertFalse("u1's plan is not u2's", s.client.evaluate("both")!!.enabled)
        s.client.flush(); s.idle()
        val identifies = backend.events().filter { it.getString("event") == "\$identify" }.map { it.getJSONObject("traits").toString() }
        assertEquals("each \$identify carries only its own traits", listOf("""{"plan":"pro"}""", """{"team":"a"}""", """{"team":"a"}"""), identifies)
    }

    @Test fun flagValuesLastOneSession() {
        backend.flagDefs = defs(flag("f"))
        val s = sdk(opts = { Options(host = it, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000, sessionTimeoutMs = 3_000) })
        s.idle()
        s.client.emit("start")
        assertTrue(s.client.evaluate("f")!!.enabled)
        backend.flagDefs = defs(flag("f").put("active", false))
        s.client.fetchFlags()
        assertTrue("same session: the value is kept", s.client.evaluate("f")!!.enabled)
        Thread.sleep(3_300)
        s.client.emit("next") // a new session
        assertFalse("a new session evaluates again", s.client.evaluate("f")!!.enabled)
    }

    @Test fun aFlagCallDroppedBeforeTheConsentIsSentAgainOnceItIsGiven() {
        backend.flagDefs = defs(flag("f"))
        val s = sdk(seed = {}) // no choice yet
        s.idle()
        s.client.evaluate("f"); s.client.flush(); s.idle()
        assertEquals(0, backend.events().count { it.getString("event") == "\$feature_flag_called" })
        s.client.applyChoice(all, "api"); s.idle()
        s.client.evaluate("f"); s.client.flush(); s.idle()
        assertEquals(1, backend.events().count { it.getString("event") == "\$feature_flag_called" })
    }

    @Test fun payloadsComeOutAsPlainKotlinValues() {
        val p = plainJson(JSONObject("""{"a":[1,{"b":null}],"c":"x","d":null}""")) as Map<*, *>
        assertEquals(listOf(1, mapOf("b" to null)), p["a"]); assertEquals("x", p["c"]); assertTrue(p.containsKey("d")); assertNull(p["d"])
        assertNull(plainJson(JSONObject.NULL)); assertNull(plainJson(null)); assertEquals(3, plainJson(3))
        val server = parseServerFlags("""{"flags":{"a":{"enabled":true,"variant":null},"b":{"enabled":true,"variant":""}}}""")
        assertNull("a JSON null variant is no variant", server.getValue("a").variant); assertNull(server.getValue("b").variant)
    }

    // ---- protocol fields --------------------------------------------------------------------------------------------

    @Test fun everyEventCarriesTheCurrentScreen() {
        val s = sdk()
        s.idle()
        s.client.emit("before")
        s.client.screen("Home")
        s.client.emit("after")
        s.client.flush(); s.idle()
        val byName = backend.events().associateBy { it.getString("event") }
        assertFalse(byName.getValue("before").getJSONObject("props").has("screen"))
        assertEquals("Home", byName.getValue("\$screen").getJSONObject("props").getString("screen"))
        assertEquals("Home", byName.getValue("after").getJSONObject("props").getString("screen"))
        s.client.emit("own", mapOf("screen" to "Mine")); s.client.flush(); s.idle()
        assertEquals("the app's own value wins", "Mine", backend.events().last().getJSONObject("props").getString("screen"))
    }

    @Test fun theSessionSamplingDrawIsSavedWithTheSession() {
        val s = sdk()
        s.client.emit("x"); s.idle()
        val roll = JSONObject(File(s.dir, "state.json").readText()).getDouble("roll")
        assertTrue(roll >= 0.0 && roll < 1.0)
        // the same folder after a restart, with a draw inside or outside a 50 % sampling: the saved draw decides, not a new one
        backend.config = replayConfig(sampleRate = 1.0, sessions = 0.5)
        File(s.dir, "config.json").writeText(backend.config.toString())
        for ((saved, expected) in listOf(0.75 to false, 0.25 to true, 0.75 to false)) {
            File(s.dir, "state.json").writeText(JSONObject(File(s.dir, "state.json").readText()).put("roll", saved).put("last", System.currentTimeMillis()).toString())
            val again = Client(FakeApp(s.files), "pk", Options(host = backend.host, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000), FakeDevice(FakeApp(s.files))).also { it.awaitLoaded(30_000) }
            again.idle()
            assertEquals("draw $saved against 0.5", expected, again.mayRecord())
        }
    }

    // ---- main thread: the saved state is loaded on the io thread --------------------------------------------------

    /** An Application whose no-backup folder takes as long as the test wants: the load (the io thread's first task) waits on it. */
    private class SlowApp(files: File, val gate: CountDownLatch) : android.app.Application() {
        private val inner = FakeApp(files)
        override fun getFilesDir(): File = inner.filesDir
        override fun getNoBackupFilesDir(): File { gate.await(10, TimeUnit.SECONDS); return inner.noBackupFilesDir }
        override fun getPackageName(): String = inner.packageName
    }

    @Test fun theConstructorDoesNotTouchTheDisk_andTheApiWaitsForTheSavedState() {
        val files = tmp.newFolder()
        val dir = File(files, "nobackup/sheeptrack").apply { mkdirs() }
        File(dir, "config.json").writeText(ClientHarness.config().toString())
        seedConsent(dir, all)
        File(dir, "state.json").writeText(JSONObject().put("anon", "anon_saved").put("sid", "").put("last", 0).put("seq", 0).toString())
        val gate = CountDownLatch(1)
        val t0 = System.currentTimeMillis()
        val c = Client(SlowApp(files, gate), "pk", Options(host = backend.host, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000), FakeDevice(FakeApp(files)))
        assertTrue("the constructor returned while the folder was blocked", System.currentTimeMillis() - t0 < 1_000)
        Thread { Thread.sleep(150); gate.countDown() }.start()
        c.awaitLoaded(30_000)
        assertEquals("the API sees the saved id, never a throw-away one", "anon_saved", c.distinctId)
        assertTrue(c.hasValidChoice())
        c.io.submit { c.awaitLoaded() }.get(30, TimeUnit.SECONDS) // the io thread itself never waits on its own load (30 s: a busy CI runner can be slow to schedule it)
    }

    @Test fun aStuckDiskMakesTheApiWaitOnceThenGoOn() {
        val files = tmp.newFolder()
        val gate = CountDownLatch(1)
        val c = Client(SlowApp(files, gate), "pk", Options(host = backend.host, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000), FakeDevice(FakeApp(files)))
        val t0 = System.currentTimeMillis()
        c.awaitLoaded(100)
        assertTrue(System.currentTimeMillis() - t0 >= 90)
        val t1 = System.currentTimeMillis()
        c.awaitLoaded(5_000)
        assertTrue("later calls do not wait again", System.currentTimeMillis() - t1 < 50)
        gate.countDown(); c.idle()
    }

    @Test fun aChoiceMadeWhileTheDiskWasStuckIsNotOverwrittenByTheLateLoad() {
        val files = tmp.newFolder()
        val dir = File(files, "nobackup/sheeptrack").apply { mkdirs() }
        File(dir, "config.json").writeText(ClientHarness.config().toString())
        seedConsent(dir, emptyMap()) // a refusal on disk
        File(dir, "state.json").writeText(JSONObject().put("anon", "anon_saved").put("sid", "").put("last", 0).put("seq", 0).toString())
        val gate = CountDownLatch(1)
        val c = Client(SlowApp(files, gate), "pk", Options(host = backend.host, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000), FakeDevice(FakeApp(files)))
        c.awaitLoaded(100) // gave up
        c.applyChoice(all, "api")
        c.emit("meanwhile")
        val id = c.distinctId
        gate.countDown(); c.idle()
        assertTrue("the choice made meanwhile holds", c.consentState().categories.getValue("analytics"))
        assertEquals("the session started meanwhile keeps its id", id, c.distinctId)
        assertEquals(true, JSONObject(File(dir, "consent.json").readText()).getJSONObject("categories").getBoolean("analytics"))
    }

    /** A saved state on disk (grant, user u1, a queued batch, a crash) behind a load that stays stuck until [StuckLoad.release]. */
    private inner class StuckLoad(consent: (File) -> Unit = { seedConsent(it, all) }) {
        val files: File = tmp.newFolder()
        val dir = File(files, "nobackup/sheeptrack").apply { mkdirs() }
        private val gate = CountDownLatch(1)
        init {
            File(dir, "config.json").writeText(ClientHarness.config().toString())
            consent(dir)
            File(dir, "state.json").writeText(JSONObject().put("anon", "anon_saved").put("sid", "").put("last", 0).put("seq", 0).put("user", "u1").toString())
            OfflineQueue(File(dir, "queue")).add(Client.EVENTS, gzip("""{"batch":[{"event":"queued_before"}]}""".toByteArray()))
            File(dir, "crash").mkdirs(); File(dir, "crash/c.json").writeText("""{"id":"e1","ts":"2026-12-01T00:00:00.000Z","distinct_id":"anon_saved","props":{"message":"boom"}}""")
        }
        val c = Client(SlowApp(files, gate), "pk", Options(host = backend.host, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000), FakeDevice(FakeApp(files)))
            .also { it.awaitLoaded(100) } // gave up: the load is stuck
        /** Lets the load finish, then waits for what it queued (one more round: the load queues writes of its own). */
        fun release() { gate.countDown(); c.idle(); c.idle(); c.idle() }
        fun sent(event: String) = backend.events().any { it.optString("event") == event }
    }

    @Test fun aRefusalMadeWhileTheDiskWasStuckBeatsTheGrantOnDisk_andWithdrawsWhatWasQueued() {
        val s = StuckLoad()
        s.c.applyChoice(emptyMap(), "api") // the visitor refuses
        s.release()
        assertFalse("the refusal made meanwhile holds", s.c.persistent())
        assertFalse(s.c.consentState().categories.getValue("analytics"))
        assertEquals(false, JSONObject(File(s.dir, "consent.json").readText()).getJSONObject("categories").getBoolean("analytics"))
        assertFalse("nothing queued under the old grant went out", s.sent("queued_before"))
        assertFalse("nor the saved crash", s.sent("\$error"))
        assertFalse("the saved identity is not restored", s.c.distinctId == "u1" || s.c.distinctId == "anon_saved")
        assertFalse(File(s.dir, "state.json").exists()); assertFalse(File(s.dir, "crash").exists())
    }

    @Test fun aGrantMadeWhileTheDiskWasStuckDoesNotSendWhatWasQueuedUnderALapsedChoice() {
        val old = System.currentTimeMillis() - 200L * 86_400_000L
        for ((label, consent) in listOf<Pair<String, (File) -> Unit>>("expired" to { d -> seedConsent(d, all, ts = old) }, "other version" to { d -> seedConsent(d, all, version = 7) })) {
            val s = StuckLoad(consent)
            s.c.applyChoice(all, "api")
            s.release()
            assertFalse(label, s.sent("queued_before")); assertFalse(label, s.sent("\$error"))
            assertTrue(label, s.c.persistent()) // the fresh config gave the new choice its version
            assertFalse(label, s.c.distinctId == "u1")
        }
    }

    @Test fun aResetMadeWhileTheDiskWasStuckIsNotUndoneByTheLateLoad() {
        val s = StuckLoad()
        s.c.reset()
        val id = s.c.distinctId
        s.release()
        assertTrue("the consent on disk still applies: no choice was made meanwhile", s.c.hasValidChoice())
        assertEquals("the reset holds", id, s.c.distinctId)
        val saved = JSONObject(File(s.dir, "state.json").readText())
        assertEquals("the stale file is replaced, so the next launch does not bring the old user back", id, saved.getString("anon"))
        assertEquals("", saved.getString("user"))
    }

    @Test fun anIdentifyMadeWhileTheDiskWasStuckIsAppliedOnceTheStateIsThere() {
        val s = StuckLoad()
        s.c.identify("u2", mapOf("plan" to "pro"))
        s.release()
        assertEquals("u2", s.c.distinctId)
        val ev = backend.events().single { it.getString("event") == "\$identify" }
        assertEquals("the saved anonymous id is the one linked", "anon_saved", ev.getString("anonymous_id"))
        assertEquals("u2", JSONObject(File(s.dir, "state.json").readText()).getString("user"))
    }

    @Test fun anEventAfterAPendingIdentifyIsNotGivenToTheSavedUser() {
        val s = StuckLoad()
        s.c.identify("u2", emptyMap())
        s.c.emit("x")
        s.release()
        assertEquals("u2", s.c.distinctId)
        s.c.flush(); s.c.idle()
        val x = backend.events().single { it.getString("event") == "x" }
        assertEquals("never under the saved user u1", "anon_saved", x.getString("distinct_id"))
        assertFalse(x.optBoolean("identified"))
        assertEquals("its \$identify links it to u2", "anon_saved", backend.events().single { it.getString("event") == "\$identify" }.getString("anonymous_id"))
    }

    @Test fun aSessionStartedWhileTheDiskWasStuckKeepsTheSavedUser() {
        val s = StuckLoad()
        s.c.emit("x") // starts a session on a throw-away id
        s.c.evaluate("some-flag")
        s.release()
        assertTrue(s.c.hasValidChoice())
        assertEquals("the saved user is restored", "u1", s.c.distinctId)
        val saved = JSONObject(File(s.dir, "state.json").readText())
        assertEquals("u1", saved.getString("user")); assertEquals("anon_saved", saved.getString("anon"))
        s.c.flush(); s.c.idle()
        val x = backend.events().single { it.getString("event") == "x" }
        assertEquals("what was built meanwhile takes the saved id", "u1", x.getString("distinct_id"))
        assertTrue(x.getBoolean("identified"))
        assertTrue("the queue under the valid grant still goes out", s.sent("queued_before"))
    }

    @Test fun aGrantRepeatedWhileTheDiskWasStuckCountsAtOnceAndKeepsTheSavedIds() {
        val s = StuckLoad()
        s.c.applyChoice(all, "api") // the same grant, confirmed again from a settings screen
        s.release()
        assertTrue("the cached config gave the choice its version", s.c.persistent())
        assertEquals(1, s.c.consentState().version)
        assertEquals(1, JSONObject(File(s.dir, "consent.json").readText()).getInt("version"))
        assertEquals("u1", s.c.distinctId)
        assertEquals("anon_saved", JSONObject(File(s.dir, "state.json").readText()).getString("anon"))
        s.c.flush(); s.c.idle()
        val receipts = backend.requests.filter { it.path == OfflineQueue.CONSENT_PATH }
        assertEquals("one receipt, with the policy version", 1, receipts.size)
        assertEquals(1, receipts.single().json!!.getInt("policy_version"))
    }

    @Test fun aLapsedChoiceOnDiskIsPurgedBeforeTheFirstSend() {
        val old = System.currentTimeMillis() - 200L * 86_400_000L
        val s = sdk(ClientHarness.config()) { d -> seedConsent(d, all, ts = old); OfflineQueue(File(d, "queue")).add(Client.EVENTS, gzip("""{"batch":[{"event":"queued_before"}]}""".toByteArray())) }
        s.idle(); s.idle()
        assertTrue(backend.events().none { it.optString("event") == "queued_before" })
        assertEquals(emptyList<String>(), s.queued())
    }

    // ---- backup: the state lives outside Auto Backup ----------------------------------------------------------------

    private fun legacy(files: File) = File(files, DIR_NAME).apply { mkdirs() }

    @Test fun stateLeftInFilesDirByAnOlderVersionIsMovedAndUsed() {
        val files = tmp.newFolder()
        val old = legacy(files)
        File(old, "config.json").writeText(ClientHarness.config().toString())
        seedConsent(old, all)
        File(old, "state.json").writeText(JSONObject().put("anon", "anon_old").put("sid", "").put("last", 0).put("seq", 0).toString())
        File(old, "queue").mkdirs(); File(old, "queue/0000000000001-000000.req").writeText("/i/v1/consent\n{}")
        val c = Client(FakeApp(files), "pk", Options(host = "http://127.0.0.1:1", environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000), FakeDevice(FakeApp(files))).also { it.awaitLoaded(30_000) }
        assertEquals("anon_old", c.distinctId); assertTrue(c.hasValidChoice())
        assertFalse("nothing left where backup looks", old.exists())
        assertTrue(File(files, "nobackup/sheeptrack/queue/0000000000001-000000.req").exists())
    }

    @Test fun migrationEdges() {
        // both present: the new folder wins, the old one (a leftover, or a restored backup) goes
        val a = tmp.newFolder()
        File(legacy(a), "state.json").writeText("old")
        val target = File(a, "nobackup/sheeptrack").apply { mkdirs() }; File(target, "state.json").writeText("new")
        migrateLegacyDir(File(a, DIR_NAME), target)
        assertEquals("new", File(target, "state.json").readText()); assertFalse(File(a, DIR_NAME).exists())

        // a rename refused: copied through a staging folder; a staging folder left by an interrupted copy is never taken for the state
        val b = tmp.newFolder()
        File(legacy(b), "state.json").writeText("old")
        val tb = File(b, "nobackup/sheeptrack")
        File(b, "nobackup/sheeptrack.moving").apply { mkdirs() }.let { File(it, "half").writeText("x") }
        var calls = 0
        migrateLegacyDir(File(b, DIR_NAME), tb) { from, to -> if (calls++ == 0) false else from.renameTo(to) }
        assertEquals("old", File(tb, "state.json").readText()); assertFalse(File(tb, "half").exists())
        assertFalse(File(b, "nobackup/sheeptrack.moving").exists()); assertFalse(File(b, DIR_NAME).exists())

        // every rename refused: no half state, nothing left in the backed-up folder; the SDK starts afresh
        val c = tmp.newFolder()
        File(legacy(c), "state.json").writeText("old")
        val tc = File(c, "nobackup/sheeptrack")
        migrateLegacyDir(File(c, DIR_NAME), tc) { _, _ -> false }
        assertFalse(tc.exists()); assertFalse(File(c, "nobackup/sheeptrack.moving").exists()); assertFalse(File(c, DIR_NAME).exists())

        // nothing to move: nothing happens
        val d = tmp.newFolder()
        migrateLegacyDir(File(d, DIR_NAME), File(d, "nobackup/sheeptrack"))
        assertFalse(File(d, "nobackup/sheeptrack").exists())

        // the same folder under two names (a platform that would hand back filesDir): nothing is moved nor deleted
        val e = tmp.newFolder()
        File(legacy(e), "state.json").writeText("kept")
        migrateLegacyDir(File(e, DIR_NAME), File(e, "x/../$DIR_NAME"))
        assertEquals("kept", File(e, "$DIR_NAME/state.json").readText())
    }
}
