package io.sheeptrack

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** Consent logic of the Client (allowed / granted / persistent, applyChoice, epoch, crash persistence) against a local backend. */
class ClientConsentTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var backend: FakeBackend
    private val all = CATEGORIES.associateWith { true }
    private var savedHandler: Thread.UncaughtExceptionHandler? = null

    @Before fun up() { backend = FakeBackend(); savedHandler = Thread.getDefaultUncaughtExceptionHandler(); Thread.setDefaultUncaughtExceptionHandler { _, _ -> } } // the crash handler of the SDK calls the previous one: not the test worker's
    @After fun down() { backend.stop(); Thread.setDefaultUncaughtExceptionHandler(savedHandler) }

    private fun sdk(config: JSONObject = ClientHarness.config(), seed: (File) -> Unit = {}): Sdk { backend.config = config; return Sdk(tmp, backend, config, seed) }

    // ---- allowed / granted / persistent -----------------------------------------------------------------------------

    @Test fun exemptMeasurementSurvivesARefusalButNothingElseDoes() {
        val s = sdk(ClientHarness.config(exempt = true))
        s.client.applyChoice(emptyMap(), "banner"); s.idle()
        assertTrue(s.client.allowed("analytics")) // the anonymous in-memory measurement needs no consent
        assertFalse(s.client.allowed("replay")); assertFalse(s.client.allowed("personalization")); assertFalse(s.client.allowed("marketing"))
        assertFalse(s.client.persistent()) // nothing may be written for it
        assertTrue(s.client.consentState().categories.getValue("analytics")) // and it says so, the receipt keeps the refusal
        s.send("exempt-event") // strict: a custom event is dropped
        s.send("\$screen")
        assertEquals(listOf("\$screen"), backend.events().map { it.getString("event") })
        assertTrue(backend.events().all { it.getJSONObject("props").optBoolean("\$strict") })
        assertTrue(backend.events().all { it.getString("distinct_id").startsWith("anon_") && !it.has("identified") })
        assertFalse(File(s.dir, "state.json").exists()); assertEquals(emptyList<String>(), s.queued().filter { it != OfflineQueue.CONSENT_PATH })
    }

    @Test fun withoutTheExemptionARefusalStopsTheMeasurement() {
        val s = sdk(ClientHarness.config(exempt = false))
        s.client.applyChoice(emptyMap(), "banner"); s.idle()
        assertFalse(s.client.allowed("analytics")); assertFalse(s.client.persistent())
        s.send("refused")
        assertEquals(0, backend.events().size)
    }

    @Test fun noBannerMeansEverythingGrantedAndPersistent() {
        val s = sdk(ClientHarness.config(enabled = false))
        assertTrue(s.client.allowed("personalization")); assertTrue(s.client.persistent()); assertTrue(s.client.hasValidChoice())
    }

    @Test fun anExpiredOrOutdatedChoiceCountsForNothingAndIsNotReported() {
        val old = System.currentTimeMillis() - 200L * 86_400_000L
        for ((label, seed) in listOf<Pair<String, (File) -> Unit>>("expired" to { d -> seedConsent(d, all, ts = old) }, "other version" to { d -> seedConsent(d, all, version = 7) })) {
            val s = sdk(ClientHarness.config(exempt = false), seed)
            assertFalse(label, s.client.allowed("analytics")); assertFalse(label, s.client.persistent())
            val st = s.client.consentState()
            assertNull(label, st.id); assertNull(label, st.version) // the id and version of a choice that no longer holds are not sent
        }
        val ok = sdk(ClientHarness.config(), { d -> seedConsent(d, all) })
        assertEquals("stored-consent", ok.client.consentState().id)
    }

    @Test fun rejectAllDoesNotRefuseARequiredCategory() {
        val s = sdk(ClientHarness.config(required = setOf("necessary", "analytics")))
        s.client.applyChoice(emptyMap(), "api"); s.idle()
        assertTrue(s.client.allowed("analytics")); assertTrue(s.client.persistent())
        assertFalse(s.client.allowed("replay"))
        assertEquals(true, JSONObject(File(s.dir, "consent.json").readText()).getJSONObject("categories").getBoolean("analytics"))
    }

    // ---- refusal after a persistent grant ---------------------------------------------------------------------------

    @Test fun refusalAfterPersistenceReplacesTheIdAndForgetsEverythingButTheReceipts() {
        backend.statuses = mapOf("/i/v1" to 503) // nothing can be sent: the queue stays as it is
        val s = sdk(ClientHarness.config(exempt = false))
        s.client.applyChoice(all, "api"); s.idle()
        s.send("while-granted")
        val before = s.client.distinctId
        File(s.dir, "crash").mkdirs(); File(s.dir, "crash/c1.json").writeText("{}")
        s.client.queue.add("/i/v1/replay/s/frames?seq=0", ByteArray(10)); s.client.queue.add(OfflineQueue.CONSENT_PATH, ByteArray(10))
        assertTrue(File(s.dir, "state.json").exists())
        assertTrue(s.queued().contains("/i/v1/events"))
        s.client.applyChoice(emptyMap(), "api"); s.idle()
        assertNotEquals(before, s.client.distinctId) // a new anonymous id
        assertFalse(File(s.dir, "state.json").exists()); assertFalse(File(s.dir, "crash").exists())
        assertFalse(File(s.dir, "flags-server.json").exists())
        assertTrue(s.queued().isNotEmpty() && s.queued().all { it == OfflineQueue.CONSENT_PATH }) // events and replay purged, the receipts kept
    }

    @Test fun aRefusalAfterAnExpiredGrantStillForgetsWhatThatGrantPersisted() {
        val old = System.currentTimeMillis() - 200L * 86_400_000L
        val s = sdk(ClientHarness.config(exempt = false)) { d ->
            seedConsent(d, all, ts = old)
            File(d, "state.json").writeText(JSONObject().put("anon", "anon_old").put("sid", "").put("last", 0).put("seq", 0).put("user", "").put("traits", JSONObject()).toString())
            File(d, "flags-server.json").writeText("""{"id":"anon_old","r":{"flags":{}}}""")
        }
        s.idle()
        s.client.applyChoice(emptyMap(), "banner"); s.idle()
        assertNotEquals("anon_old", s.client.distinctId)
        assertFalse(File(s.dir, "state.json").exists()); assertFalse(File(s.dir, "flags-server.json").exists())
    }

    @Test fun aSavedStateQueuedBeforeARefusalDoesNotComeBack() {
        val s = sdk(ClientHarness.config(exempt = false))
        s.client.applyChoice(all, "api"); s.idle()
        s.client.emit("e") // queues a state write on the io thread
        s.client.applyChoice(emptyMap(), "api") // and the refusal right behind it
        s.idle()
        assertFalse(File(s.dir, "state.json").exists())
    }

    @Test fun anInFlightBatchIsNeitherSentNorPutBackWhenAChoiceReplacesTheId() {
        for (exempt in listOf(false, true)) {
            backend.requests.clear()
            val s = sdk(ClientHarness.config(exempt = exempt))
            s.client.applyChoice(all, "api"); s.idle(); backend.requests.clear()
            s.client.emit("in-flight")
            s.client.onBatchTaken = { s.client.onBatchTaken = null; s.client.applyChoice(emptyMap(), "api") } // the refusal lands between the buffer and the network
            s.client.flush(); s.idle()
            assertEquals("exempt=$exempt: not sent", 0, backend.events().size)
            s.client.flush(); s.idle()
            assertEquals("exempt=$exempt: not put back either", 0, backend.events().size)
        }
    }

    // ---- crash persistence ------------------------------------------------------------------------------------------

    @Test fun aCrashPersistsTheBufferAndTheErrorOnlyWhenPersistenceIsAllowed() {
        backend.statuses = mapOf("/i/v1" to 503)
        val s = sdk(ClientHarness.config(exempt = false))
        s.client.applyChoice(all, "api"); s.idle()
        s.client.emit("buffered")
        Thread.getDefaultUncaughtExceptionHandler().uncaughtException(Thread.currentThread(), IllegalStateException("boom"))
        assertTrue(File(s.dir, "crash").listFiles().orEmpty().isNotEmpty())
        assertTrue(s.queued().contains("/i/v1/events")) // the buffered events were written to the queue, synchronously

        val exempt = sdk(ClientHarness.config(exempt = true))
        exempt.client.applyChoice(emptyMap(), "api"); exempt.idle()
        exempt.client.emit("\$screen")
        Thread.getDefaultUncaughtExceptionHandler().uncaughtException(Thread.currentThread(), IllegalStateException("boom"))
        assertFalse(File(exempt.dir, "crash").exists()) // nothing is written for the exempt measurement
        assertTrue(exempt.queued().none { it == "/i/v1/events" })
    }

    @Test fun aCrashFileIsDeletedOnlyOnceItsEventIsInTheQueue() {
        backend.statuses = mapOf("/i/v1" to 503)
        val ev = IngestEvent("0194b3a0-0000-7000-8000-000000000001", "\$error", "2026-01-01T00:00:00.000Z", "anon_x", props = mapOf("message" to "boom"))
        val s = sdk(ClientHarness.config(), { d ->
            seedConsent(d, all)
            File(d, "crash").mkdirs(); File(d, "crash/${ev.id}.json").writeText(ev.toJson().toString())
        })
        s.idle()
        assertTrue(s.queued().contains("/i/v1/events"))
        assertFalse(File(s.dir, "crash/${ev.id}.json").exists())
    }

    @Test fun aCrashFileSurvivesAQueueThatCannotBeWritten() {
        val ev = IngestEvent("0194b3a0-0000-7000-8000-000000000003", "\$error", "2026-01-01T00:00:00.000Z", "anon_x", props = mapOf("message" to "boom"))
        val s = sdk(ClientHarness.config(), { d ->
            seedConsent(d, all)
            File(d, "queue").writeText("not a directory") // a full disk
            File(d, "crash").mkdirs(); File(d, "crash/${ev.id}.json").writeText(ev.toJson().toString())
        })
        s.idle()
        assertTrue("kept for the next launch", File(s.dir, "crash/${ev.id}.json").exists())
    }

    @Test fun crashFilesOfAConsentThatIsGoneAreDiscardedNotSent() {
        val ev = IngestEvent("0194b3a0-0000-7000-8000-000000000002", "\$error", "2026-01-01T00:00:00.000Z", "anon_x", props = mapOf("message" to "boom"))
        val s = sdk(ClientHarness.config(exempt = true), { d -> File(d, "crash").mkdirs(); File(d, "crash/${ev.id}.json").writeText(ev.toJson().toString()) }) // no choice stored
        s.idle()
        assertEquals(0, backend.events().size)
        assertFalse(File(s.dir, "crash/${ev.id}.json").exists())
    }

    // ---- identify ---------------------------------------------------------------------------------------------------

    @Test fun identifyWaitsForTheConsentInsteadOfBeingLost() {
        val s = sdk(ClientHarness.config(exempt = false))
        s.client.identify("user-1", mapOf("plan" to "pro")); s.idle()
        assertEquals(0, backend.events().size)
        s.client.applyChoice(all, "banner"); s.idle()
        s.client.flush(); s.idle()
        val id = backend.events().first { it.getString("event") == "\$identify" }
        assertEquals("user-1", id.getString("distinct_id")); assertEquals("pro", id.getJSONObject("traits").getString("plan"))
    }

    @Test fun identifyWaitsForTheConfigToo() {
        backend.configGate = java.util.concurrent.CountDownLatch(1)
        val s = Sdk(tmp, backend, config = null) // no cached config: the config arrives later
        s.client.identify("user-2", emptyMap())
        assertEquals(0, backend.events().size)
        backend.configGate!!.countDown()
        s.idle(); s.client.applyChoice(all, "api"); s.idle(); s.client.flush(); s.idle()
        assertTrue(backend.events().any { it.getString("event") == "\$identify" && it.getString("distinct_id") == "user-2" })
    }

    @Test fun theExemptMeasurementNeverCarriesAUser() {
        val s = sdk(ClientHarness.config(exempt = true))
        s.client.applyChoice(mapOf("personalization" to true), "api"); s.idle() // personalization granted, analytics refused
        s.client.identify("user-3", emptyMap())
        s.send("\$screen")
        val ev = backend.events()
        assertEquals(1, ev.size) // not vacuous: the screen went out
        assertTrue(ev.toString(), ev.none { it.getString("event") == "\$identify" })
        assertTrue(ev.all { it.getString("distinct_id").startsWith("anon_") && !it.has("identified") })
    }

    @Test fun anEmptyUserIdIsIgnoredAndWithdrawingPersonalizationCleansTheBuffer() {
        val s = sdk(ClientHarness.config(exempt = false))
        s.client.applyChoice(all, "api"); s.idle()
        val hold = java.util.concurrent.CountDownLatch(1)
        s.client.io.execute { hold.await() } // the io thread is busy: nothing is flushed until the choices below are made
        s.client.identify("", emptyMap())
        s.client.identify("user-4", mapOf("a" to 1))
        s.client.emit("as-user")
        s.client.applyChoice(all - ("personalization") + ("personalization" to false), "api") // personalization withdrawn, analytics kept
        hold.countDown()
        s.client.flush(); s.idle()
        val ev = backend.events()
        assertTrue(ev.toString(), ev.none { it.getString("event") == "\$identify" })
        assertTrue(ev.all { it.getString("distinct_id").startsWith("anon_") && !it.has("identified") })
        assertEquals(listOf("as-user"), ev.map { it.getString("event") }.filter { it == "as-user" })
    }

    // ---- receipts shared with the server tests -------------------------------------------------------------------------

    /** Receipts of packages/protocol/test-vectors/consent-receipts.json: the server tests run the same ones against its validation rules. */
    @Test fun consentReceiptsMatchTheSharedFixture() {
        val fixture = JSONObject(File("../../../packages/protocol/test-vectors/consent-receipts.json").readText()).getJSONArray("cases")
        val cases = (0 until fixture.length()).map { fixture.getJSONObject(it) }.filter { c -> (0 until c.getJSONArray("sdk").length()).any { c.getJSONArray("sdk").getString(it) == "android" } }
        assertEquals(3, cases.size)
        for (c in cases) {
            val expected = c.getJSONObject("receipt")
            val prev = c.optJSONObject("previous")
            val s = sdk(ClientHarness.config()) { dir -> if (prev != null) seedConsent(dir, CATEGORIES.associateWith { prev.optBoolean(it, false) }, id = expected.getString("consent_id")) }
            val choices = expected.getJSONObject("choices")
            s.client.applyChoice(CATEGORIES.associateWith { choices.optBoolean(it, false) }, if (expected.getString("source") == "withdraw") "api" else expected.getString("source")); s.idle()
            val sent = backend.requests.last { it.path == "/i/v1/consent" }.json!!
            sent.put("api_key", expected.getString("api_key")); sent.put("consent_id", expected.getString("consent_id"))
            for (k in listOf("api_key", "consent_id", "policy_version", "source")) assertEquals(c.getString("name") + " " + k, expected.get(k), sent.get(k))
            for (k in CATEGORIES) assertEquals(c.getString("name") + " " + k, expected.getJSONObject("choices").optBoolean(k, false), sent.getJSONObject("choices").optBoolean(k, false))
            assertEquals(c.getString("name"), expected.getJSONObject("choices").length(), sent.getJSONObject("choices").length())
        }
    }

    // ---- sampling, session end, props ---------------------------------------------------------------------------------

    @Test fun eventsBufferedBeforeTheConfigAreSampledWhenItArrives() {
        backend.configGate = java.util.concurrent.CountDownLatch(1)
        val cfg = ClientHarness.config(enabled = false, events = 0.0)
        backend.config = cfg
        val s = Sdk(tmp, backend, config = null)
        s.client.emit("early")
        backend.configGate!!.countDown()
        s.idle(); s.client.flush(); s.idle()
        assertEquals(0, backend.events().size)
    }

    @Test fun aCachedConfigMeansEventsAreNotSampledASecondTimeWhenTheFreshOneArrives() {
        backend.configGate = java.util.concurrent.CountDownLatch(1)
        backend.config = ClientHarness.config(enabled = false, events = 0.0) // the fresh config samples everything out, the cached one nothing
        val s = Sdk(tmp, backend, ClientHarness.config(enabled = false, events = 1.0)).also { backend.config = ClientHarness.config(enabled = false, events = 0.0) }
        s.client.emit("kept") // sampled with the cached config (events: 1): in
        backend.configGate!!.countDown()
        s.idle(); s.client.flush(); s.idle()
        assertEquals(listOf("kept"), backend.events().map { it.getString("event") }.filter { it == "kept" })
    }

    @Test fun sessionEndIsDatedAtTheLastActivityAndFollowsTheSampling() {
        val opts = { h: String -> Options(host = h, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000, sessionTimeoutMs = 50) }
        backend.config = ClientHarness.config(enabled = false)
        val s = Sdk(tmp, backend, backend.config, opts = opts)
        s.client.emit("a"); s.client.flush(); s.idle()
        Thread.sleep(120)
        s.client.emit("b"); s.client.flush(); s.idle()
        val ev = backend.events()
        val a = ev.first { it.getString("event") == "a" }; val end = ev.first { it.getString("event") == "\$session_end" }
        assertEquals(a.getString("ts"), end.getString("ts")) // not the time of the activity that woke the next session up
        assertEquals(a.getString("session_id"), end.getString("session_id"))

        backend.requests.clear()
        backend.config = ClientHarness.config(enabled = false, sessions = 0.0)
        val out = Sdk(tmp, backend, backend.config, opts = opts)
        out.client.emit("a"); out.client.flush(); out.idle()
        Thread.sleep(120)
        out.client.emit("b"); out.client.flush(); out.idle()
        assertEquals("a session outside the sample sends nothing, \$session_end included", 0, backend.events().size)
    }

    @Test fun nanAndInfinityInPropsDoNotKillTheBackgroundTask() {
        val s = sdk(ClientHarness.config(enabled = false))
        s.client.emit("bad", mapOf("nan" to Double.NaN, "inf" to Double.POSITIVE_INFINITY, "f" to Float.NEGATIVE_INFINITY, "ok" to 1, "nested" to mapOf("x" to Double.NaN, "list" to listOf(1.0, Double.NaN))))
        s.client.emit("good")
        s.client.flush(); s.idle()
        val ev = backend.events().filter { it.getString("event") in setOf("bad", "good") }
        assertEquals(listOf("bad", "good"), ev.map { it.getString("event") })
        val p = ev[0].getJSONObject("props")
        assertEquals(1, p.getInt("ok")); assertFalse(p.has("nan") && !p.isNull("nan")); assertFalse(p.has("inf") && !p.isNull("inf"))
    }

    @Test fun anExceptionInABackgroundTaskDoesNotReachTheUncaughtHandler() {
        val seen = java.util.concurrent.CopyOnWriteArrayList<Throwable>()
        Thread.setDefaultUncaughtExceptionHandler { _, e -> seen += e }
        val s = sdk(ClientHarness.config(enabled = false))
        s.client.onBatchTaken = { s.client.onBatchTaken = null; throw IllegalStateException("disk full") } // fails on the io thread, inside flushNow
        s.client.emit("x"); s.client.flush(); s.idle()
        s.client.flush(); s.idle() // the executor still works, and the event was not lost
        Thread.sleep(300) // a dying worker reports to the handler after the task, from its own thread
        assertTrue(seen.toString(), seen.none { it.message == "disk full" })
        assertEquals(listOf("x"), backend.events().map { it.getString("event") }.filter { it == "x" })
    }

    // ---- choice made before the config, and choices that lapse -----------------------------------------------------------

    @Test fun aChoiceMadeBeforeTheConfigTakesItsVersionAndSendsItsReceiptWithIt() {
        backend.configGate = java.util.concurrent.CountDownLatch(1)
        val s = Sdk(tmp, backend, null)
        s.client.applyChoice(all, "sheet") // the io thread is blocked on the config until the gate opens
        backend.configGate!!.countDown(); s.idle()
        assertEquals(1, JSONObject(File(s.dir, "consent.json").readText()).getInt("version"))
        assertTrue(s.client.hasValidChoice()); assertTrue(s.client.allowed("analytics")); assertEquals(1, s.client.consentState().version)
        s.client.flush(); s.idle()
        val receipts = backend.requests.filter { it.path == OfflineQueue.CONSENT_PATH }
        assertEquals(1, receipts.size) // no receipt with version 0 went out first
        assertEquals(1, receipts[0].json!!.getInt("policy_version")); assertEquals("sheet", receipts[0].json!!.getString("source"))
    }

    @Test fun aPendingChoiceSurvivesARestartBeforeTheConfigArrives() {
        backend.statuses = mapOf("/i/v1/config" to 503)
        val s = Sdk(tmp, backend, null)
        s.client.applyChoice(all, "api"); s.idle()
        assertEquals(0, JSONObject(File(s.dir, "consent.json").readText()).getInt("version"))
        assertEquals(emptyList<String>(), s.queued()) // nothing is queued with an unknown version
        backend.statuses = emptyMap()
        val again = Client(FakeApp(s.files), "pk", Options(host = backend.host, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000), FakeDevice(FakeApp(s.files))).also { it.awaitLoaded(30_000) }
        again.idle()
        assertTrue(again.hasValidChoice()); assertEquals(1, again.consentState().version)
        again.flush(); again.idle()
        assertEquals(listOf(1), backend.requests.filter { it.path == OfflineQueue.CONSENT_PATH }.map { it.json!!.getInt("policy_version") })
    }

    @Test fun anExpiredPendingChoiceIsNotAdopted() {
        val old = System.currentTimeMillis() - 200L * 86_400_000L
        val s = Sdk(tmp, backend, null, seed = { d -> seedConsent(d, all, version = 0, ts = old) }); s.idle()
        assertFalse(s.client.hasValidChoice()); assertFalse(File(s.dir, "consent.json").exists())
    }

    private fun seedQueue(d: File) { OfflineQueue(File(d, "queue"), 1_000_000).apply { add("/i/v1/events", byteArrayOf(1)); add("/i/v1/replay/chunk", byteArrayOf(2)); add(OfflineQueue.CONSENT_PATH, byteArrayOf(3)) } }

    @Test fun anExpiredOrOutdatedChoiceDropsWhatWasQueuedUnderIt() {
        val old = System.currentTimeMillis() - 200L * 86_400_000L
        backend.statuses = mapOf("/i/v1" to 503) // nothing leaves the queue by itself
        for ((label, seedC) in listOf<Pair<String, (File) -> Unit>>("expired" to { d -> seedConsent(d, all, ts = old) }, "other version" to { d -> seedConsent(d, all, version = 7) })) {
            val s = sdk(ClientHarness.config()) { d -> seedConsent(d, all, version = 1); seedC(d); seedQueue(d); File(d, "state.json").writeText("{}"); File(d, "crash").mkdirs(); File(d, "crash/c.json").writeText("{}") }
            s.idle()
            assertEquals(label, listOf(OfflineQueue.CONSENT_PATH), s.queued())
            assertFalse(label, File(s.dir, "state.json").exists()); assertFalse(label, File(s.dir, "crash").exists())
            assertNull(label, s.client.consentState().id)
        }
    }

    @Test fun aNewPolicyVersionFetchedLaterDropsTheQueueAndTheLoadedIdentity() {
        backend.statuses = mapOf("/i/v1/events" to 503, "/i/v1/replay" to 503, "/i/v1/consent" to 503)
        val s = Sdk(tmp, backend, null, seed = { d -> seedConsent(d, all, version = 7); seedQueue(d); File(d, "state.json").writeText("""{"anon":"anon_old","sid":"","last":0,"seq":0,"user":"u1","traits":{}}""") })
        s.idle()
        assertEquals(listOf(OfflineQueue.CONSENT_PATH), s.queued())
        assertNotEquals("anon_old", s.client.distinctId)
        assertFalse(s.client.hasValidChoice())
    }

    @Test fun aValidChoiceKeepsItsQueue() {
        backend.statuses = mapOf("/i/v1" to 503)
        val s = sdk(ClientHarness.config()) { d -> seedConsent(d, all); seedQueue(d) }
        s.idle()
        assertEquals(3, s.queued().size)
    }

    @Test fun errorMessagesAndStackTracesAreRedactedLikeOnTheWeb() {
        val s = sdk(ClientHarness.config(enabled = false))
        val jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJl"
        val p = s.client.errorProps(IllegalStateException("fail for jane.doe+x@example.co.uk with Bearer abc.DEF-123= and $jwt"))
        val m = p["message"] as String; val st = p["stack"] as String
        assertEquals("fail for [email] with Bearer [redacted] and [jwt]", m)
        assertFalse(st.contains("jane.doe")); assertFalse(st.contains("eyJ")); assertTrue(st.contains("[email]"))
        assertEquals("type is kept", "java.lang.IllegalStateException", p["type"])
    }

    @Test fun redactionStaysLinearOnLongInputAndKeepsPlainText() {
        assertEquals("", redactText("")); assertEquals("a@b", redactText("a@b")); assertEquals("[email]", redactText("a@b.c"))
        val long = "a".repeat(200_000) + "@" + "b".repeat(200_000)
        val t0 = System.nanoTime(); redactText(long); assertTrue(System.nanoTime() - t0 < 2_000_000_000L)
        val err = s0().client.errorProps(RuntimeException("x".repeat(100_000)))
        assertTrue((err["message"] as String).length <= 500); assertTrue((err["stack"] as String).length <= 4000)
    }
    private fun s0() = sdk(ClientHarness.config(enabled = false))

    // ---- strict exempt measurement --------------------------------------------------------------------------------

    @Test fun strictMeasurementSendsOnlyScreensMarkedAndNoFlagCall() {
        backend.flagDefs = """{"flags":[{"key":"f","enabled":true,"rollout":100,"groups":[{"conditions":[],"rollout":100}]}]}"""
        val s = sdk(ClientHarness.config(exempt = true)); s.idle()
        assertTrue(s.client.strict())
        s.send("signup"); s.client.emit("\$error", mapOf("message" to "x")); s.send("\$screen", mapOf("name" to "Home"))
        assertEquals(listOf("\$screen"), backend.events().map { it.getString("event") })
        assertTrue(backend.events().single().getJSONObject("props").getBoolean("\$strict"))
        assertNull("flags give the caller's default", s.client.evaluate("f"))
        s.client.reloadFlags(); s.idle()
        assertEquals("no flag call at all", 0, backend.hitCount("/i/v1/flags/definitions"))
        assertFalse(backend.events().any { it.getString("event") == "\$feature_flag_called" })
        // Accepted: the full measurement, flags fetched and evaluated, custom events go out unmarked.
        s.client.applyChoice(all, "banner"); s.idle()
        assertFalse(s.client.strict())
        assertTrue(backend.hitCount("/i/v1/flags/definitions") >= 1)
        backend.requests.clear()
        s.send("signup")
        val e = backend.events().single { it.getString("event") == "signup" }
        assertFalse(e.getJSONObject("props").has("\$strict"))
        // Withdrawn: strict again, flags back to their default.
        s.client.applyChoice(emptyMap(), "banner"); s.idle()
        assertTrue(s.client.strict()); assertNull(s.client.evaluate("f"))
    }

    @Test fun eventsKeptBeforeTheConfigAreCutToStrictOnceItArrives() {
        backend.config = ClientHarness.config(exempt = true)
        backend.configGate = java.util.concurrent.CountDownLatch(1)
        val s = Sdk(tmp, backend, config = null) // nothing cached: the config comes from the network, later
        s.client.emit("signup"); s.client.emit("\$screen", mapOf("name" to "Home"))
        backend.configGate!!.countDown()
        s.idle(); s.client.flush(); s.idle()
        assertEquals(listOf("\$screen"), backend.events().map { it.getString("event") })
        assertTrue(backend.events().single().getJSONObject("props").getBoolean("\$strict"))
    }

    @Test fun optOutStopsTheExemptMeasurementTooAndOutlivesANewVersionNotTheValidity() {
        val s = sdk(ClientHarness.config(exempt = true)); s.idle()
        s.send("\$screen")
        assertEquals(1, backend.events().size)
        s.client.applyChoice(emptyMap(), "api", refuseExempt = true); s.idle()
        assertFalse(s.client.allowed("analytics")); assertFalse(s.client.strict())
        backend.requests.clear()
        s.send("\$screen")
        assertEquals("nothing at all", 0, backend.events().size)
        assertTrue(File(s.dir, "exempt_refused").exists())
        // A new banner version: the refusal still holds (a fresh SDK reading the same files).
        val v2 = ClientHarness.config(exempt = true, version = 2)
        val s2 = Sdk(tmp, backend, v2, seed = { d -> File(s.dir, "exempt_refused").copyTo(File(d, "exempt_refused")) })
        assertFalse(s2.client.allowed("analytics"))
        // Past the validity (180 days): the exempt measurement is back.
        val old = (System.currentTimeMillis() - 181L * 86_400_000L).toString()
        val s3 = Sdk(tmp, backend, v2, seed = { d -> File(d, "exempt_refused").writeText(old) })
        assertTrue(s3.client.strict())
        // Accepting clears it for good.
        s2.client.applyChoice(all, "api"); s2.idle()
        assertTrue(s2.client.allowed("analytics")); assertFalse(File(s2.dir, "exempt_refused").exists())
        s2.client.applyChoice(emptyMap(), "api"); s2.idle()
        assertTrue("a plain refusal keeps the exempt measurement", s2.client.strict())
    }

    @Test fun aProjectWithoutBannerFollowsItsMeasurementSettings() {
        val noBanner = ClientHarness.config(exempt = false).apply { put("consent", JSONObject.NULL); put("measurement", JSONObject("""{"exempt_analytics":true,"respect_gpc":true,"validity_days":30}""")) }
        val s = sdk(noBanner); s.idle()
        assertTrue(s.client.strict())
        s.send("signup"); s.send("\$screen")
        assertEquals(listOf("\$screen"), backend.events().map { it.getString("event") })
        // Without exempt measurement and without a banner: unchanged, the SDK waits for a choice made by the app.
        val off = ClientHarness.config().apply { put("consent", JSONObject.NULL); put("measurement", JSONObject("""{"exempt_analytics":false,"respect_gpc":true,"validity_days":30}""")) }
        val s2 = sdk(off); s2.idle()
        assertFalse(s2.client.allowed("analytics")); assertFalse(s2.client.strict())
    }
}

class ConsentLanguageTest {
    private val keys = listOf("fr", "en", "pt", "pt-BR", "es-mx")
    private fun key(tag: String) = ConsentSheet.textsKey(keys, java.util.Locale.forLanguageTag(tag))

    @Test fun exactThenBaseThenAnotherRegionThenEnglish() {
        assertEquals("pt-BR", key("pt-BR"))
        assertEquals("pt", key("pt-PT"))
        assertEquals("es-mx", key("es-ES"))
        assertEquals("fr", key("fr-CA"))
        assertEquals("en", key("de-DE"))
    }
}
