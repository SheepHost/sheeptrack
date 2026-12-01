package io.sheeptrack

import android.text.InputType

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** Rectangle in pixels (android.graphics.Rect is a stub on the JVM, so the maths stays pure and testable). */
internal data class IntRect(val left: Int, val top: Int, val right: Int, val bottom: Int)

/**
 * Window-space rectangles -> bitmap-space rectangles: clipped to the window, scaled (rounded outwards so a
 * sensitive pixel is never left uncovered), empty ones dropped.
 */
internal fun maskRectsForBitmap(rects: List<IntRect>, winW: Int, winH: Int, scale: Float): List<IntRect> =
    rects.mapNotNull { r ->
        val l = max(r.left, 0); val t = max(r.top, 0); val rr = min(r.right, winW); val b = min(r.bottom, winH)
        if (rr <= l || b <= t) null
        else IntRect(floor(l * scale).toInt(), floor(t * scale).toInt(), ceil(rr * scale).toInt(), ceil(b * scale).toInt())
    }

/** Accumulates frames and timeline events; a chunk closes after 5 s or ~1 MB of base64 (FR-RPK-03). */
internal class ChunkBuilder(private val maxMs: Long = 5_000, private val maxBytes: Int = 1_000_000) {
    val frames = ArrayList<Frame>()
    val events = ArrayList<TimelineEvent>()
    private var bytes = 0
    private var firstTs = 0L
    private var lastTs = 0L

    val isEmpty get() = frames.isEmpty() && events.isEmpty()

    // Frames are encoded on another thread and can arrive after later events: the range is the min / max, not the first / last added.
    private fun touch(ts: Long) { if (isEmpty) { firstTs = ts; lastTs = ts } else { firstTs = minOf(firstTs, ts); lastTs = maxOf(lastTs, ts) } }
    fun addFrame(f: Frame) { touch(f.ts); frames += f; bytes += f.data.length }
    fun addEvent(e: TimelineEvent) { touch(e.ts); events += e }
    fun full(now: Long) = !isEmpty && (now - firstTs >= maxMs || bytes >= maxBytes)

    /** Returns [first_ts, last_ts] and the content, then resets. */
    fun take(): Triple<Pair<Long, Long>, List<Frame>, List<TimelineEvent>> {
        val r = Triple(firstTs to lastTs, frames.toList(), events.toList())
        frames.clear(); events.clear(); bytes = 0
        return r
    }
}

/** Delay between two frames while the user interacts: maxFps is documented as 1 or 2, and 0 or a negative value must not divide by zero on the main thread. */
internal fun frameDelayMs(maxFps: Int): Long = 1000L / maxFps.coerceIn(1, 2)

/** Documented 0.1..1; NaN or a value out of range would give an empty or enormous bitmap. */
internal fun replayScale(scale: Float): Float = if (scale.isNaN()) 0.5f else scale.coerceIn(0.1f, 1f)

internal fun pointInRects(x: Int, y: Int, rects: List<IntRect>) = rects.any { x >= it.left && x < it.right && y >= it.top && y < it.bottom }

/** Text or number password input types (also the "visible" and web variants). */
internal fun isPasswordInputType(t: Int): Boolean {
    val cls = t and InputType.TYPE_MASK_CLASS; val v = t and InputType.TYPE_MASK_VARIATION
    return (cls == InputType.TYPE_CLASS_TEXT && (v == InputType.TYPE_TEXT_VARIATION_PASSWORD || v == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD || v == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)) ||
        (cls == InputType.TYPE_CLASS_NUMBER && v == InputType.TYPE_NUMBER_VARIATION_PASSWORD)
}
