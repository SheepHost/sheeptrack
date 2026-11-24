package io.sheeptrack

import org.junit.Assert.assertEquals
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

    @Test fun unknownPathIsKeptLikeAReceiptAndLongPathIsEvictedFirst() {
        val dir = tmp.newFolder("q5")
        val q = OfflineQueue(dir, maxBytes = 2_500)
        // oldest: unreadable entry (a directory named like a request file: opening it fails), then a receipt, then a 2000-byte path, then data
        java.io.File(dir, "0000000000001-000000.req").mkdirs()
        q.add(OfflineQueue.CONSENT_PATH, ByteArray(500), nowMs = 2)
        val longPath = "/i/v1/replay/" + "x".repeat(2000)
        q.add(longPath, ByteArray(500), nowMs = 3)
        q.add("/i/v1/events", ByteArray(500), nowMs = 4)
        q.add("/i/v1/events", ByteArray(500), nowMs = 5) // over the cap: the oldest evictable goes first
        val left = q.files().map { it.name }
        assertTrue("unknown entry kept", "0000000000001-000000.req" in left)
        assertTrue("receipt kept", left.any { it.startsWith("0000000000002") })
        assertTrue("long path (known, not a receipt) evicted before them", left.none { it.startsWith("0000000000003") })
        assertTrue(q.files().filter { it.isFile }.sumOf { it.length() } <= 2_500)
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
