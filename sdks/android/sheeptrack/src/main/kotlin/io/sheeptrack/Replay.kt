package io.sheeptrack

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import android.os.Looper
import android.util.Base64
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.webkit.WebView
import android.text.method.PasswordTransformationMethod
import android.widget.TextView
import android.widget.EditText
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Screenshot replay (FR-RPK-03/04). Main thread only requests the capture and walks the view tree for mask rectangles;
 * masking, scaling-aware drawing, WebP encoding, base64 and gzip all run on the "sheeptrack-enc" thread.
 */
internal class ReplayRecorder(private val c: Client) {
    private val enc = Executors.newSingleThreadExecutor { Thread(it, "sheeptrack-enc").apply { isDaemon = true; priority = Thread.MIN_PRIORITY } }
    private val chunkLock = Any()
    private val chunk = ChunkBuilder()
    private var chunkSid: String? = null
    private var act: Activity? = null
    private var userPaused = false
    /** The server refused a chunk with 403 (no replay consent on record, or replay switched off): no capture until resume() or the next launch, like the web SDK. */
    @Volatile private var refused = false
    private var running = false
    private var inFlight = false
    private val encodeGate = EncodeGate(MAX_PENDING_ENCODE) // frames handed to the encoder and not yet recycled
    private var lastInteraction = 0L
    private var lastMove = 0L
    private var lastOrientation: String? = null
    private val black = Paint().apply { color = Color.BLACK; style = Paint.Style.FILL }

    private val tick = object : Runnable {
        override fun run() {
            val a = act
            if (a == null || !active(a)) { running = false; return }
            val now = System.currentTimeMillis()
            val idle = now - lastInteraction
            if (idle >= IDLE_STOP_MS) { running = false; flushChunk(); return } // stop on inactivity
            capture(a, now)
            c.main.postDelayed(this, if (idle < FAST_MS) frameDelayMs(c.opt.replay.maxFps) else 1000L)
        }
    }

    private fun active(a: Activity) = a.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE == 0 && !userPaused && !refused && c.opt.replay.enabled && c.mayRecord() &&
        a.window.decorView.getTag(R.id.sheeptrack_no_capture) != true

    /** The `$replay` value of the next `$screen` (see [replayState]); null while no config is known. Same sampling as Client.mayRecord(). */
    fun state(): String? {
        val cfg = c.config
        val sampled = cfg != null && murmur3(c.sessionId ?: "") / 4294967296.0 < cfg.replaySampleRate
        // A 403 on a chunk stops capture until resume(): reported as the web SDK does (switched off, or no consent on record).
        if (refused && cfg != null && !userPaused) return if (!cfg.replayEnabled) "disabled" else "no_consent"
        return replayState(cfg, c.opt.replay.enabled, userPaused, c.replayConsented(), c.triggers, sampled,
            c.opt.replay.wifiOnly || cfg?.wifiOnly == true, c.device.unmetered())
    }

    fun pause() { userPaused = true; flushChunk() }
    fun resume() { userPaused = false; refused = false; refresh() }

    /** Main thread. A 403 on a chunk: what is being built is dropped (the server would refuse it too) and capture stops. */
    fun refuse() { refused = true; discard() }

    fun refresh() { act?.let { wake(it) } }
    fun discard() = synchronized(chunkLock) { chunk.take(); Unit }

    fun onResume(a: Activity) {
        act = a
        val w = a.window
        if (w.callback !is TouchCallback) w.callback = TouchCallback(w.callback)
        lastInteraction = System.currentTimeMillis()
        wake(a)
    }

    fun onPause(a: Activity) { if (act === a) act = null; flushChunk() }

    fun onScreen(name: String) {
        val a = act ?: return
        if (!active(a)) return
        val v = a.window.decorView
        event("screen", mapOf("name" to name, "w" to v.width, "h" to v.height))
        lastInteraction = System.currentTimeMillis()
        wake(a)
    }

    private fun wake(a: Activity) {
        if (!running && active(a)) { running = true; c.main.post(tick) }
    }

    private fun event(type: String, data: Map<String, Any?>) {
        val now = System.currentTimeMillis()
        synchronized(chunkLock) { rollIfNeeded(now); chunk.addEvent(TimelineEvent(now, type, data)) }
    }

    /** A chunk belongs to one session: close it if the session changed or it is full. Caller holds chunkLock. */
    private fun rollIfNeeded(now: Long) {
        val sid = c.sessionId
        if (!chunk.isEmpty && (sid != chunkSid || chunk.full(now))) c.main.post { flushChunk() }
        if (chunk.isEmpty) chunkSid = sid
    }

    // ---- capture -------------------------------------------------------------------------------------------------

    private fun capture(a: Activity, now: Long) {
        if (inFlight || !encodeGate.hasRoom()) return // slow device: drop the frame rather than pile bitmaps up until OutOfMemory
        val w = a.window; val decor = w.decorView
        if (decor.width == 0 || decor.height == 0) return
        val scale = replayScale(c.opt.replay.scale)
        val bw = maxOf((decor.width * scale).toInt(), 1); val bh = maxOf((decor.height * scale).toInt(), 1)
        val ori = c.device.orientation()
        if (ori != lastOrientation) { if (lastOrientation != null) event("orientation", mapOf("orientation" to ori, "w" to decor.width, "h" to decor.height)); lastOrientation = ori }
        val bmp = try { Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888) } catch (e: OutOfMemoryError) { return }
        val before = sensitiveRects(decor)
        inFlight = true
        val done = { rects: List<IntRect> ->
            // execute() can itself fail (RejectedExecutionException, OutOfMemoryError "pthread_create" when the thread cannot start):
            // submit() then restores the counter and we recycle the bitmap, nothing reaches the host app.
            encodeGate.submit(enc, onDropped = { android.util.Log.w("SheepTrack", "Replay frame dropped: encoder unavailable"); bmp.recycle() }) {
                // an encode failure (OOM included) must not reach the host app's crash handler
                try { finish(bmp, rects, decor.width, decor.height, scale, now) } catch (e: Throwable) { android.util.Log.w("SheepTrack", "Replay frame dropped: encoding failed", e) }
            }
        }
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                PixelCopy.request(w, bmp, { res ->
                    inFlight = false
                    // masks are recomputed after the copy and both sets applied: views may have moved meanwhile
                    if (res == PixelCopy.SUCCESS) done(before + sensitiveRects(decor)) else bmp.recycle() // FLAG_SECURE windows fail here
                }, c.main)
            } catch (e: Exception) { inFlight = false; bmp.recycle() }
        } else { // fallback: software draw on the main thread (unavoidable), scaled
            inFlight = false
            try { Canvas(bmp).apply { scale(scale, scale); decor.draw(this) }; done(before) } catch (e: Exception) { bmp.recycle() }
        }
    }

    /** Rectangles (window px) of everything that must never reach the encoder. */
    private fun sensitiveRects(root: View): List<IntRect> {
        val out = ArrayList<IntRect>()
        val loc = IntArray(2)
        fun walk(v: View) {
            if (!v.isShown) return
            if (v is EditText || v is WebView || (v is TextView && (v.transformationMethod is PasswordTransformationMethod || isPasswordInputType(v.inputType))) || v.getTag(R.id.sheeptrack_mask) == true || v.tag == MASK_TAG) {
                v.getLocationInWindow(loc)
                out += IntRect(loc[0], loc[1], loc[0] + v.width, loc[1] + v.height)
            } else if (v is ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i))
        }
        walk(root)
        return out + c.maskRects.values
    }

    private fun finish(bmp: Bitmap, rects: List<IntRect>, winW: Int, winH: Int, scale: Float, ts: Long) {
        try {
            val canvas = Canvas(bmp)
            for (r in maskRectsForBitmap(rects, winW, winH, scale)) canvas.drawRect(r.left.toFloat(), r.top.toFloat(), r.right.toFloat(), r.bottom.toFloat(), black)
            val out = ByteArrayOutputStream()
            val fmt = if (Build.VERSION.SDK_INT >= 30) Bitmap.CompressFormat.WEBP_LOSSY else @Suppress("DEPRECATION") Bitmap.CompressFormat.WEBP
            bmp.compress(fmt, c.opt.replay.quality.coerceIn(1, 100), out) // compress() throws outside 0..100
            val f = Frame(ts, bmp.width, bmp.height, "image/webp", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
            synchronized(chunkLock) { rollIfNeeded(ts); chunk.addFrame(f) }
        } finally { bmp.recycle() }
    }

    // ---- chunks --------------------------------------------------------------------------------------------------

    /** Closes the current chunk -> gzip -> queue. sync=true is for callers already on a background thread. */
    fun flushChunk(sync: Boolean = false) {
        val (data, sid) = synchronized(chunkLock) { if (chunk.isEmpty) return; chunk.take() to chunkSid }
        if (sid == null || !c.replayConsented()) return
        val seq = c.nextSeq(); val distinct = c.distinctId; val consent = c.consentState()
        // Disk full, a failing encoder or a rejected task (executor gone, no thread left): the chunk is lost, the host app is not.
        val job: () -> Unit = {
            try {
                val body = gzip(FramesChunk(distinct, consent, data.first.first, data.first.second, data.second, data.third).toJson().toString().toByteArray())
                c.queue.add("/i/v1/replay/$sid/frames?seq=$seq", body)
                if (!sync) c.flush()
            } catch (t: Throwable) { android.util.Log.w("SheepTrack", "Replay chunk dropped", t) }
        }
        try { if (sync || Looper.myLooper() != Looper.getMainLooper()) job() else enc.execute(job) } catch (t: Throwable) { android.util.Log.w("SheepTrack", "Replay chunk dropped: encoder unavailable", t) }
    }

    private inner class TouchCallback(private val d: Window.Callback) : Window.Callback by d {
        override fun dispatchTouchEvent(e: MotionEvent): Boolean {
            val now = System.currentTimeMillis()
            lastInteraction = now
            val a = act
            if (a != null && active(a)) {
                val kind = when (e.actionMasked) { MotionEvent.ACTION_DOWN -> "down"; MotionEvent.ACTION_UP -> "up"; MotionEvent.ACTION_CANCEL -> "cancel"
                    MotionEvent.ACTION_MOVE -> if (now - lastMove >= 100) "move" else null; else -> null }
                if (kind != null) {
                    if (kind == "move") lastMove = now
                    val x = e.x.toInt(); val y = e.y.toInt()
                    // a touch inside a masked area (e.g. a PIN pad) is recorded without coordinates
                    val masked = pointInRects(x, y, sensitiveRects(a.window.decorView))
                    val s = replayScale(c.opt.replay.scale) // frames are scaled: coordinates go out in frame pixels
                    event("touch", if (masked) mapOf("action" to kind, "masked" to true) else mapOf("action" to kind, "x" to (e.x * s).toInt(), "y" to (e.y * s).toInt()))
                }
                wake(a)
            }
            return d.dispatchTouchEvent(e)
        }
    }

    companion object {
        const val IDLE_STOP_MS = 5_000L
        const val FAST_MS = 1_500L
        const val MASK_TAG = "sheeptrack-mask"
        /** Frames (~2.5 MB bitmaps each) allowed to wait for the encoder; beyond that capture skips the tick. */
        const val MAX_PENDING_ENCODE = 2
    }
}

/**
 * The replay decision, sent as `$replay` on each `$screen` so the dashboard can say why a session has no replay. Same gate as
 * ReplayRecorder.active() minus what only hides one screen (FLAG_SECURE, the no-capture tag). "wifi_only": recorded, but the chunks
 * wait on the device for an unmetered network. Null while no config is known (nothing is decided yet).
 */
internal fun replayState(cfg: Config?, localEnabled: Boolean, paused: Boolean, allowed: Boolean, triggers: ReplayTriggers, sampled: Boolean, wifiOnly: Boolean, unmetered: Boolean): String? = when {
    cfg == null -> null
    paused -> "paused"
    !localEnabled || !cfg.replayEnabled -> "disabled"
    !allowed -> "no_consent"
    !sampled && !triggers.fired -> if (triggers.any) "trigger_not_met" else "not_sampled"
    wifiOnly && !unmetered -> "wifi_only"
    else -> "on"
}

/** Counts frames waiting for the encoder so capture can back off when encoding is slower than the capture rate. */
internal class EncodeGate(private val max: Int) {
    private val pending = AtomicInteger()
    fun hasRoom() = pending.get() < max
    fun enter() { pending.incrementAndGet() }
    fun leave() { pending.decrementAndGet() }

    /**
     * Counts [job] as pending and hands it to [executor]; the counter is released when the job ends, however it ends.
     * If execute() itself throws (any Throwable, an Error such as OutOfMemoryError included) the job never ran: the counter is
     * restored, [onDropped] runs (to recycle the bitmap) and false is returned. A throwable coming from a job that already started
     * (direct executor) is rethrown untouched, and the counter is released once.
     */
    fun submit(executor: Executor, onDropped: () -> Unit, job: () -> Unit): Boolean {
        enter()
        val started = AtomicBoolean(false)
        try {
            executor.execute { started.set(true); try { job() } finally { leave() } }
            return true
        } catch (t: Throwable) {
            if (started.get()) throw t
            leave()
            try { onDropped() } catch (_: Throwable) {}
            return false
        }
    }
}
