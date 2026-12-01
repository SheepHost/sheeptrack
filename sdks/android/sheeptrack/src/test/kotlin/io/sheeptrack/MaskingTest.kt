package io.sheeptrack

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MaskingTest {
    @Test fun scalesRoundsOutwardsAndClipsToWindow() {
        val r = maskRectsForBitmap(listOf(IntRect(11, 21, 101, 51), IntRect(-50, -10, 20, 30), IntRect(90, 90, 500, 500)), 100, 100, 0.5f)
        assertEquals(IntRect(5, 10, 50, 26), r[0])   // floor left/top, ceil bottom, right clipped at the window
        assertEquals(IntRect(0, 0, 10, 15), r[1])    // clipped at the origin
        assertEquals(IntRect(45, 45, 50, 50), r[2])  // clipped at the window edge
    }

    @Test fun dropsEmptyAndOffscreenRects() {
        assertTrue(maskRectsForBitmap(listOf(IntRect(10, 10, 10, 50), IntRect(200, 0, 300, 10), IntRect(5, 5, 1, 1)), 100, 100, 1f).isEmpty())
    }

    @Test fun chunkClosesAfter5sOr1MB() {
        val c = ChunkBuilder()
        assertFalse(c.full(0))
        c.addEvent(TimelineEvent(1000, "touch", emptyMap()))
        assertFalse(c.full(5999)); assertTrue(c.full(6000))
        val big = ChunkBuilder(); big.addFrame(Frame(1, 1, 1, "image/webp", "x".repeat(1_000_000)))
        assertTrue(big.full(1))
        val (range, frames, _) = big.take()
        assertEquals(1L to 1L, range); assertEquals(1, frames.size); assertTrue(big.isEmpty)
    }
}

class ChunkRangeTest {
    @Test fun rangeIsMinAndMaxEvenWhenFramesArriveOutOfOrder() {
        val c = ChunkBuilder()
        c.addEvent(TimelineEvent(5_000, "touch", emptyMap()))
        c.addFrame(Frame(4_000, 1, 1, "image/webp", "x")) // encoded late: older than what is already there
        c.addEvent(TimelineEvent(6_000, "touch", emptyMap()))
        c.addFrame(Frame(5_500, 1, 1, "image/webp", "x"))
        assertEquals(4_000L to 6_000L, c.take().first)
        c.addEvent(TimelineEvent(9, "touch", emptyMap())) // a new chunk starts from its own first value
        assertEquals(9L to 9L, c.take().first)
    }

    @Test fun frameDelayNeverDividesByZero() {
        assertEquals(500L, frameDelayMs(2)); assertEquals(1000L, frameDelayMs(1))
        for (bad in listOf(0, -1, Int.MIN_VALUE)) assertEquals(1000L, frameDelayMs(bad))
        assertEquals(500L, frameDelayMs(60)) // documented 1 or 2: more is not honoured
    }

    @Test fun scaleStaysInItsDocumentedRange() {
        assertEquals(0.5f, replayScale(0.5f)); assertEquals(0.1f, replayScale(0f)); assertEquals(0.1f, replayScale(-3f)); assertEquals(1f, replayScale(7f)); assertEquals(0.5f, replayScale(Float.NaN))
    }
}
