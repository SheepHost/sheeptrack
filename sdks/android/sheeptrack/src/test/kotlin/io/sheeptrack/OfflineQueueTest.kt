package io.sheeptrack

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OfflineQueueTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun dropsOldestBeyondCapAndKeepsOrder() {
        val q = OfflineQueue(tmp.newFolder("q"), maxBytes = 3_500)
        for (i in 0 until 5) q.add("/p$i", ByteArray(1000), nowMs = 1000L + i)
        val paths = q.files().map { q.read(it)!!.path }
        assertEquals(listOf("/p2", "/p3", "/p4"), paths) // 3 x ~1000 B fit under 3500, p0 and p1 purged
        assertTrue(q.files().sumOf { it.length() } <= 3_500)
    }

    @Test fun consentReceiptSurvivesEvictionOfNewerData() {
        val q = OfflineQueue(tmp.newFolder("q3"), maxBytes = 3_500)
        q.add(OfflineQueue.CONSENT_PATH, ByteArray(200), nowMs = 1) // oldest of all
        for (i in 0 until 8) q.add("/i/v1/replay/s/frames?seq=$i", ByteArray(1000), nowMs = 10L + i)
        val paths = q.files().map { q.read(it)!!.path }
        assertEquals(OfflineQueue.CONSENT_PATH, paths.first())
        assertEquals(listOf("/i/v1/replay/s/frames?seq=5", "/i/v1/replay/s/frames?seq=6", "/i/v1/replay/s/frames?seq=7"), paths.drop(1)) // replay still evicted oldest first
        assertTrue(q.files().sumOf { it.length() } <= 3_500)
    }

    @Test fun consentReceiptIsDroppedOnlyWhenNothingElseIsLeft() {
        val q = OfflineQueue(tmp.newFolder("q4"), maxBytes = 500)
        q.add(OfflineQueue.CONSENT_PATH, ByteArray(300), nowMs = 1)
        q.add(OfflineQueue.CONSENT_PATH, ByteArray(300), nowMs = 2) // receipts alone exceed the cap: hard bound still holds
        assertEquals(1, q.files().size)
        assertTrue(q.files().sumOf { it.length() } <= 500)
        q.add("/i/v1/events", ByteArray(100), nowMs = 3)
        assertEquals(listOf(OfflineQueue.CONSENT_PATH, "/i/v1/events"), q.files().map { q.read(it)!!.path })
    }

    @Test fun headerPeekSurvivesShortReadsAndLongPaths() {
        // a stream that hands out one byte per read(buf): the receipt header must still be recognised
        val trickle = object : java.io.ByteArrayInputStream("${OfflineQueue.CONSENT_PATH}\nbody".toByteArray()) {
            override fun read(b: ByteArray, off: Int, len: Int) = super.read(b, off, minOf(len, 1))
        }
        assertEquals(OfflineQueue.CONSENT_PATH, readHeaderPath(trickle))
        assertEquals(null, readHeaderPath(java.io.ByteArrayInputStream("no newline".toByteArray())))
        assertEquals(null, readHeaderPath(java.io.ByteArrayInputStream("/".repeat(2000).toByteArray() + "\n".toByteArray()))) // beyond 1024 B
        assertEquals("/".repeat(1023), readHeaderPath(java.io.ByteArrayInputStream("/".repeat(1023).toByteArray() + "\n".toByteArray()))) // just under
    }

    @Test fun longPathIsEvictedBeforeAReceipt() {
        val dir = tmp.newFolder("q5")
        val q = OfflineQueue(dir, maxBytes = 2_000)
        // oldest first: a receipt, then a request whose path is longer than the 1024 B header peek, then data
        q.add(OfflineQueue.CONSENT_PATH, ByteArray(500), nowMs = 2)
        val longPath = "/i/v1/replay/" + "x".repeat(2000)
        q.add(longPath, ByteArray(500), nowMs = 3)
        q.add("/i/v1/events", ByteArray(500), nowMs = 4)
        q.add("/i/v1/events", ByteArray(500), nowMs = 5) // over the cap: the oldest evictable goes first
        val left = q.files().map { it.name }
        assertTrue("receipt kept", left.any { it.startsWith("0000000000002") })
        assertTrue("the long path (its header cannot be read in full) goes before the receipt, which is older", left.none { it.startsWith("0000000000003") })
        assertTrue(q.files().filter { it.isFile }.sumOf { it.length() } <= 2_000)
    }

    @Test fun headerlessFileIsTreatedAsNotEvictableFirst() {
        val dir = tmp.newFolder("q6")
        val q = OfflineQueue(dir, maxBytes = 1_500)
        java.io.File(dir, "0000000000001-000000.req").writeBytes(ByteArray(600) { 'a'.code.toByte() }) // no newline at all: path unknown
        q.add("/i/v1/events", ByteArray(500), nowMs = 2)
        q.add("/i/v1/events", ByteArray(500), nowMs = 3)
        val left = q.files().map { it.name }
        assertTrue("headerless oldest file survives", "0000000000001-000000.req" in left)
        assertEquals(2, left.size) // the oldest known event was evicted instead
        assertTrue(left.none { it.startsWith("0000000000002") })
    }

    @Test fun roundTripsBodyAndPurgesByPath() {
        val q = OfflineQueue(tmp.newFolder("q2"))
        q.add("/i/v1/events", byteArrayOf(1, 10, 2), 1); q.add("/i/v1/replay/s/frames?seq=0", byteArrayOf(3), 2)
        assertEquals(listOf<Byte>(1, 10, 2), q.read(q.files()[0])!!.body.toList()) // a 0x0a byte in the body survives
        q.purge { "/replay/" in it }
        assertEquals(1, q.files().size)
        q.purge()
        assertEquals(0, q.files().size)
    }

    @Test fun backoffGrowsAndIsCapped() {
        assertEquals(1000, backoffMs(0)); assertEquals(4000, backoffMs(2))
        assertEquals(300_000, backoffMs(20)); assertEquals(60_000, backoffMs(0, 60))
    }
}

class OfflineQueueRobustnessTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun fileNamesAreAsciiWhateverTheDefaultLocale() {
        val saved = java.util.Locale.getDefault()
        try {
            java.util.Locale.setDefault(java.util.Locale.forLanguageTag("ar-SA-u-nu-arab"))
            assertTrue("test premise: this locale prints Arabic-Indic digits", String.format("%d", 12).any { it !in '0'..'9' })
            val q = OfflineQueue(tmp.newFolder("q"))
            q.add("/a", ByteArray(10), nowMs = 1_700_000_000_000L); q.add("/b", ByteArray(10), nowMs = 1_700_000_000_001L)
            val names = q.files().map { it.name }
            assertEquals(2, names.size)
            assertTrue(names.toString(), names.all { Regex("^\\d{13}-\\d{6}\\.req$").matches(it) })
            assertEquals(listOf("/a", "/b"), q.files().map { q.read(it)!!.path }) // still in order
        } finally { java.util.Locale.setDefault(saved) }
    }

    @Test fun aBodyLargerThanTheCapIsRefusedAloneAndEmptiesNothing() {
        val q = OfflineQueue(tmp.newFolder("q2"), maxBytes = 2_000)
        assertTrue(q.add(OfflineQueue.CONSENT_PATH, ByteArray(300), nowMs = 1))
        assertTrue(q.add("/i/v1/events", ByteArray(500), nowMs = 2))
        assertFalse(q.add("/i/v1/replay/s/frames?seq=0", ByteArray(5_000), nowMs = 3)) // cannot fit, whatever is evicted
        assertEquals(listOf(OfflineQueue.CONSENT_PATH, "/i/v1/events"), q.files().map { q.read(it)!!.path })
    }

    @Test fun capEdges() {
        val q = OfflineQueue(tmp.newFolder("q3"), maxBytes = 1_000)
        val header = "/p".length + 1
        assertTrue(q.add("/p", ByteArray(1_000 - header), nowMs = 1)) // exactly the cap
        assertFalse(q.add("/p", ByteArray(1_000 - header + 1), nowMs = 2)) // one byte over
        assertEquals(1, q.files().size)
    }
}

class OfflineQueueRejectionTest {
    @get:Rule val tmp = TemporaryFolder()
    private val day = 24L * 3600 * 1000
    private val now = 1_800_000_000_000L

    private fun rejectTimes(q: OfflineQueue, n: Int, at: Long): Boolean { var deleted = false; repeat(n) { if (!deleted) deleted = q.recordRejection(q.files().single(), at) }; return deleted }

    @Test fun theCountSurvivesARestartBecauseItLivesInTheFileName() {
        val dir = tmp.newFolder("q")
        val q = OfflineQueue(dir)
        q.add("/i/v1/events", ByteArray(10), nowMs = now - 5 * day)
        assertEquals(0, q.rejections(q.files().single()))
        assertFalse(q.recordRejection(q.files().single(), now)); assertFalse(q.recordRejection(q.files().single(), now))
        val reopened = OfflineQueue(dir) // the process restarted
        assertEquals(2, reopened.rejections(reopened.files().single()))
        assertEquals("/i/v1/events", reopened.read(reopened.files().single())!!.path) // content intact under the new name
        assertTrue(Regex("^\\d{13}-\\d{6}\\.2\\.req$").matches(reopened.files().single().name))
    }

    @Test fun droppedOnlyAtTheCountAndTheAgeTogether() {
        // old enough, one rejection short of the cap: kept
        val a = OfflineQueue(tmp.newFolder("a")); a.add("/i/v1/events", ByteArray(10), nowMs = now - 5 * day)
        assertFalse(rejectTimes(a, OfflineQueue.MAX_REJECTIONS - 1, now)); assertEquals(1, a.files().size)
        assertTrue(a.recordRejection(a.files().single(), now)); assertEquals(0, a.files().size) // the 20th: dropped
        // many rejections but too young (one second under 3 days): kept, however many times it was refused
        val b = OfflineQueue(tmp.newFolder("b")); b.add("/i/v1/events", ByteArray(10), nowMs = now - OfflineQueue.MAX_AGE_MS + 1_000)
        assertFalse(rejectTimes(b, 50, now)); assertEquals(1, b.files().size); assertEquals(50, b.rejections(b.files().single()))
        // and exactly 3 days old at the cap: dropped
        val c = OfflineQueue(tmp.newFolder("c")); c.add("/i/v1/events", ByteArray(10), nowMs = now - OfflineQueue.MAX_AGE_MS)
        assertTrue(rejectTimes(c, OfflineQueue.MAX_REJECTIONS, now)); assertEquals(0, c.files().size)
    }

    @Test fun consentReceiptsFollowTheSameCapAndNoEarlierRule() {
        val q = OfflineQueue(tmp.newFolder("r")); q.add(OfflineQueue.CONSENT_PATH, ByteArray(10), nowMs = now - 5 * day)
        assertFalse(rejectTimes(q, OfflineQueue.MAX_REJECTIONS - 1, now)); assertEquals(1, q.files().size)
        assertEquals(OfflineQueue.CONSENT_PATH, q.read(q.files().single())!!.path)
        assertTrue(q.recordRejection(q.files().single(), now))
    }

    @Test fun renamingKeepsTheChronologicalOrderAndTheEviction() {
        val q = OfflineQueue(tmp.newFolder("o"), maxBytes = 2_000)
        q.add("/p1", ByteArray(500), nowMs = 1_000_000_000_001L); q.add("/p2", ByteArray(500), nowMs = 1_000_000_000_002L)
        q.recordRejection(q.files()[1], now); q.recordRejection(q.files()[1], now) // the newer one gets counted
        assertEquals(listOf("/p1", "/p2"), q.files().map { q.read(it)!!.path })
        q.add("/p3", ByteArray(500), nowMs = 1_000_000_000_003L); q.add("/p4", ByteArray(500), nowMs = 1_000_000_000_004L)
        assertEquals(listOf("/p2", "/p3", "/p4"), q.files().map { q.read(it)!!.path }) // over the cap: the oldest goes, the renamed one is still ordered
    }
}
