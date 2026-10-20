package io.sheeptrack.compose

import android.graphics.Rect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import io.sheeptrack.SheepTrack

/**
 * Masks this composable in replay frames (FR-RPK-04). Compose text fields are NOT detected automatically:
 * put `Modifier.sheepMask()` on every sensitive TextField / Text / Image.
 */
fun Modifier.sheepMask(): Modifier = composed {
    val key = remember { Any() }
    DisposableEffect(key) { onDispose { SheepTrack.setMaskRect(key, null) } }
    Modifier.onGloballyPositioned { c ->
        val b = c.boundsInWindow()
        SheepTrack.setMaskRect(key, Rect(b.left.toInt(), b.top.toInt(), b.right.toInt() + 1, b.bottom.toInt() + 1))
    }
}
