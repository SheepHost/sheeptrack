package io.sheeptrack

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EncodeGateTest {
    @Test fun refusesCaptureOnceTwoFramesAreWaitingAndReopensAsTheEncoderCatchesUp() {
        val g = EncodeGate(ReplayRecorder.MAX_PENDING_ENCODE)
        assertTrue(g.hasRoom())
        g.enter(); assertTrue(g.hasRoom())
        g.enter(); assertFalse(g.hasRoom()) // 2 waiting: a slow encoder (> 500 ms/frame at 2 fps) stops feeding bitmaps
        g.leave(); assertTrue(g.hasRoom())
        g.leave(); assertTrue(g.hasRoom())
    }

    @Test fun submitReleasesTheCounterWhenTheJobEnds() {
        val g = EncodeGate(1)
        val queued = ArrayList<Runnable>()
        assertTrue(g.submit({ queued.add(it) }, onDropped = { throw AssertionError("not dropped") }) {})
        assertFalse(g.hasRoom()) // waiting in the executor
        queued.single().run()
        assertTrue(g.hasRoom())
    }

    @Test fun submitReleasesTheCounterWhenTheJobThrows() {
        val g = EncodeGate(1)
        var raised = false
        try { g.submit({ it.run() }, onDropped = {}) { throw IllegalStateException("boom") } } catch (e: IllegalStateException) { raised = true }
        assertTrue(raised) // the gate does not swallow job errors: the caller's job does
        assertTrue(g.hasRoom())
        g.enter(); assertFalse("released exactly once (not twice)", g.hasRoom())
    }

    @Test fun submitRestoresTheCounterAndDropsWhenExecuteThrowsAnError() {
        // OutOfMemoryError "pthread_create" is an Error, not an Exception: a catch (Exception) would let it through and leak a slot.
        for (failure in listOf<Throwable>(OutOfMemoryError("pthread_create failed"), java.util.concurrent.RejectedExecutionException("shut down"))) {
            val g = EncodeGate(1)
            var dropped = 0; var ran = false
            val accepted = g.submit({ throw failure }, onDropped = { dropped++ }) { ran = true }
            assertFalse(accepted); assertEquals(1, dropped); assertFalse(ran)
            assertTrue("counter restored after $failure", g.hasRoom())
            g.enter(); assertFalse("restored exactly once", g.hasRoom())
        }
    }

    @Test fun submitSurvivesAFailingDropCallback() {
        val g = EncodeGate(1)
        assertFalse(g.submit({ throw OutOfMemoryError() }, onDropped = { throw IllegalStateException("recycle failed") }) {})
        assertTrue(g.hasRoom())
    }
}
