package io.sheeptrack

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
}
