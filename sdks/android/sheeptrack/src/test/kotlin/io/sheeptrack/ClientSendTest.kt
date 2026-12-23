package io.sheeptrack

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** What happens to a request after the server's answer: kept and retried, or dropped. */
class ClientSendTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var backend: FakeBackend
    private var saved: Thread.UncaughtExceptionHandler? = null

    @Before fun up() { backend = FakeBackend(); saved = Thread.getDefaultUncaughtExceptionHandler(); Thread.setDefaultUncaughtExceptionHandler { _, _ -> } }
    @After fun down() { backend.stop(); Thread.setDefaultUncaughtExceptionHandler(saved) }

    @Test fun outcomeOfEachStatus() {
        for (c in listOf(200, 202, 204, 299)) assertEquals("$c", Outcome.OK, sendOutcome(c))
        for (c in listOf(400, 403, 405, 409, 410, 413, 415, 422, 451)) assertEquals("$c", Outcome.DROP, sendOutcome(c))
        for (c in listOf(401, 404, 408, 425, 429, 0, -1, 100, 301, 302, 500, 502, 503, 504, 599)) assertEquals("$c", Outcome.RETRY, sendOutcome(c))
        assertEquals(Outcome.OK, sendOutcome(200)); assertEquals(Outcome.DROP, sendOutcome(499)); assertEquals(Outcome.RETRY, sendOutcome(500)) // edges of the ranges
        assertEquals(Outcome.RETRY, sendOutcome(300)); assertEquals(Outcome.RETRY, sendOutcome(199)); assertEquals(Outcome.DROP, sendOutcome(400))
    }

    @Test fun theOfflineQueueKeepsWhatMayStillBeAccepted() {
        for (code in listOf(401, 404, 408, 425, 429, 500, 503)) assertTrue("$code kept", drained(code))
        for (code in listOf(400, 403, 413, 422)) assertFalse("$code dropped", drained(code))
        val dead = Sdk(tmp, backend, opts = { Options(host = "http://127.0.0.1:1", environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000) }) // network failure
        dead.client.queue.add("/i/v1/events", gzip("{}".toByteArray())); dead.client.flush(); dead.idle()
        assertTrue("a network failure keeps it", dead.queued().contains("/i/v1/events"))
    }

    /** true when the request is still queued after the server answered `code`. */
    private fun drained(code: Int): Boolean {
        backend.statuses = mapOf("/i/v1/events" to code)
        val s = Sdk(tmp, backend, ClientHarness.config(enabled = false))
        s.idle()
        s.client.queue.add("/i/v1/events", gzip("{}".toByteArray()))
        s.client.flush(); s.idle()
        return s.queued().contains("/i/v1/events")
    }

    private fun exempt(): Sdk { backend.config = ClientHarness.config(exempt = true); return Sdk(tmp, backend, backend.config).also { it.client.applyChoice(emptyMap(), "api"); it.idle(); backend.requests.clear() } }

    @Test fun nonPersistentEventsAreNotResentForEverAfterAFinalRefusal() {
        val s = exempt()
        backend.statuses = mapOf("/i/v1/events" to 400)
        s.send("\$screen") // the exempt measurement is strict: a screen, not a custom event
        assertEquals(1, backend.count("/i/v1/events"))
        backend.statuses = emptyMap()
        s.client.flush(); s.idle(); Thread.sleep(50); s.client.flush(); s.idle()
        assertEquals("dropped, not put back in the buffer", 1, backend.count("/i/v1/events"))
    }

    @Test fun nonPersistentEventsStayWhenTheServerIsUnavailableAndGoOutAfterTheBackoff() {
        val s = exempt()
        backend.statuses = mapOf("/i/v1/events" to 503)
        s.send("\$screen") // the exempt measurement is strict: a screen, not a custom event
        assertEquals(1, backend.count("/i/v1/events"))
        backend.statuses = emptyMap()
        s.client.flush(); s.idle()
        assertEquals("backing off: not sent again at once", 1, backend.count("/i/v1/events"))
        Thread.sleep(1_100)
        s.client.flush(); s.idle()
        assertEquals(2, backend.count("/i/v1/events"))
        assertEquals("\$screen", backend.events().last().getString("event"))
        s.client.flush(); s.idle()
        assertEquals("sent once accepted", 2, backend.count("/i/v1/events"))
    }

    @Test fun retryAfterIsHonouredForEventsToo() {
        val s = exempt()
        backend.statuses = mapOf("/i/v1/events" to 429); backend.retryAfter = "3600"
        s.send("\$screen") // the exempt measurement is strict: a screen, not a custom event
        backend.statuses = emptyMap(); backend.retryAfter = null
        for (i in 0 until 3) { s.client.flush(); s.idle() }
        assertEquals(1, backend.count("/i/v1/events"))
    }

    @Test fun aFullDiskLeavesTheEventsInTheBufferForTheNextFlush() {
        val s = Sdk(tmp, backend, ClientHarness.config(enabled = false))
        s.idle()
        s.queueDir.deleteRecursively(); s.queueDir.writeText("not a directory") // the queue cannot be written: what a full disk does
        s.client.emit("kept"); s.client.flush(); s.idle()
        assertEquals(0, backend.events().size)
        s.queueDir.delete(); s.queueDir.mkdirs() // space is back
        s.client.flush(); s.idle()
        assertEquals(listOf("kept"), backend.events().map { it.getString("event") }.filter { it == "kept" })
    }

    @Test fun activityCounterNeverGoesBelowZero() {
        val c = ActivityCounter()
        assertTrue(c.stop()) // an activity started before the SDK did: its stop arrives first, and counts as "background"
        assertTrue(c.stop())
        assertTrue(c.start()) // the next one is the first again (the flush timer restarts)
        assertFalse(c.start())
        assertFalse(c.stop()); assertTrue(c.stop())
    }

    @Test fun sanitizePropsTurnsNonFiniteNumbersIntoNull() {
        val p = sanitizeProps(mapOf("n" to Double.NaN, "i" to Double.POSITIVE_INFINITY, "f" to Float.NaN, "ok" to 2.5, "m" to mapOf("x" to Double.NEGATIVE_INFINITY), "l" to listOf(Double.NaN, 1), "a" to arrayOf(Float.POSITIVE_INFINITY)))!!
        assertEquals(mapOf("n" to null, "i" to null, "f" to null, "ok" to 2.5, "m" to mapOf("x" to null), "l" to listOf(null, 1), "a" to listOf(null)), p)
    }

    @Test fun propsHelpersKeepEverythingElse() {
        val p = sanitizeProps(mapOf("a" to 1, "s" to "x", "b" to true, "n" to null, "d" to 1.5, "l" to listOf(1, "y")))!!
        assertEquals(mapOf("a" to 1, "s" to "x", "b" to true, "n" to null, "d" to 1.5, "l" to listOf(1, "y")), p)
        assertEquals(null, sanitizeProps(null))
        val e = IngestEvent("i", "e", "t", "anon", identified = true)
        assertEquals(listOf(IngestEvent("i", "e", "t", "anon_x", identified = false)), anonymize(listOf(e, IngestEvent("j", "\$identify", "t", "u", identified = true)), "anon_x"))
    }
}

/** 401 and 404 are retried, counted in the queue file name, and dropped at the cap. */
class ClientRejectionTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var backend: FakeBackend
    private var saved: Thread.UncaughtExceptionHandler? = null
    @Before fun up() { backend = FakeBackend(); saved = Thread.getDefaultUncaughtExceptionHandler(); Thread.setDefaultUncaughtExceptionHandler { _, _ -> } }
    @After fun down() { backend.stop(); Thread.setDefaultUncaughtExceptionHandler(saved) }

    private val day = 24L * 3600 * 1000

    /** A queued request created `ageDays` ago and already refused `prior` times, as a previous run left it. */
    private fun sdkWith(path: String, ageDays: Long, prior: Int): Sdk = Sdk(tmp, backend, ClientHarness.config(enabled = false), seed = { d ->
        val q = OfflineQueue(java.io.File(d, "queue"))
        q.add(path, gzip("{}".toByteArray()), nowMs = System.currentTimeMillis() - ageDays * day)
        repeat(prior) { q.recordRejection(q.files().single(), 0) } // now = 0: far "before" creation, so the age rule never drops it while seeding
    })

    @Test fun aRejectionIsCountedAcrossARestartThenTheRequestIsDroppedAtTheCap() {
        backend.statuses = mapOf("/i/v1/events" to 401)
        val first = sdkWith("/i/v1/events", ageDays = 5, prior = OfflineQueue.MAX_REJECTIONS - 2)
        first.client.flush(); first.idle()
        assertEquals(1, backend.count("/i/v1/events"))
        val counted = java.io.File(first.dir, "queue").listFiles()!!.single { it.name.endsWith(".req") }
        assertEquals(OfflineQueue.MAX_REJECTIONS - 1, OfflineQueue(java.io.File(first.dir, "queue")).rejections(counted)) // kept, counted
        // the app restarts on the same directory: a new Client reads the count from the file
        val again = Client(FakeApp(first.files), "pk", Options(host = backend.host, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000), FakeDevice(FakeApp(first.files))).also { it.awaitLoaded(30_000) }
        again.idle()
        assertEquals("the restart's own flush is the 20th answer: dropped", emptyList<String>(), java.io.File(first.dir, "queue").listFiles()!!.filter { it.name.endsWith(".req") }.map { it.name })
        assertEquals(2, backend.count("/i/v1/events"))
    }

    @Test fun a404IsCountedToo_andANetworkOrServerErrorIsNot() {
        val s = sdkWith("/i/v1/events", ageDays = 5, prior = 3)
        val queueDir = java.io.File(s.dir, "queue")
        fun count() = OfflineQueue(queueDir).let { q -> q.files().single().let { q.rejections(it) } }
        backend.statuses = mapOf("/i/v1/events" to 503)
        s.client.flush(); s.idle()
        assertEquals("5xx is not counted", 3, count())
        Thread.sleep(1_100) // the backoff of the 503
        backend.statuses = mapOf("/i/v1/events" to 404)
        s.client.flush(); s.idle()
        assertEquals("404 is", 4, count())
    }

    @Test fun aYoungRequestIsNeverDroppedWhateverTheCount() {
        backend.statuses = mapOf("/i/v1/events" to 401)
        val s = sdkWith("/i/v1/events", ageDays = 1, prior = OfflineQueue.MAX_REJECTIONS + 5)
        s.client.flush(); s.idle()
        assertEquals(1, java.io.File(s.dir, "queue").listFiles()!!.count { it.name.endsWith(".req") })
    }

    @Test fun theConsentReceiptIsKeptUntilTheSameCapThenDropped() {
        backend.statuses = mapOf("/i/v1/consent" to 401)
        val kept = sdkWith(OfflineQueue.CONSENT_PATH, ageDays = 5, prior = 3)
        kept.client.flush(); kept.idle()
        assertTrue(kept.queued().contains(OfflineQueue.CONSENT_PATH))
        val last = sdkWith(OfflineQueue.CONSENT_PATH, ageDays = 5, prior = OfflineQueue.MAX_REJECTIONS - 1)
        last.client.flush(); last.idle()
        assertFalse(last.queued().contains(OfflineQueue.CONSENT_PATH))
    }
}
