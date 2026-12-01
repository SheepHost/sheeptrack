package io.sheeptrack

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.util.Locale

/**
 * Persistent FIFO of ready-to-send requests (FR-COL-05, FR-RPM-04). One file per request:
 * first line = path[?query] (the key is appended at send time), rest = the (gzip) body.
 * Names sort chronologically, so the oldest files are purged first when the cap is exceeded.
 */
internal class OfflineQueue(private val dir: File, private val maxBytes: Long = 50L * 1024 * 1024) {
    class Item(val file: File, val path: String, val body: ByteArray)

    private var counter = 0

    init { dir.mkdirs() }

    companion object { const val CONSENT_PATH = "/i/v1/consent" }

    /**
     * False when the request alone is larger than the cap: it is refused, instead of evicting everything else (the consent receipts
     * included) to make room for something that cannot fit anyway.
     */
    @Synchronized
    fun add(path: String, body: ByteArray, nowMs: Long = System.currentTimeMillis()): Boolean {
        if (path.length + 1L + body.size > maxBytes) return false
        val tmp = File(dir, ".tmp")
        tmp.outputStream().use { it.write((path + "\n").toByteArray()); it.write(body) }
        // Locale.ROOT: the default locale may print digits of another script (Arabic-Indic...), which would break the sort order and the ".req" listing
        tmp.renameTo(File(dir, String.format(Locale.ROOT, "%013d-%06d.req", nowMs, counter++ % 1_000_000)))
        evict()
        return true
    }

    /**
     * Keeps the directory under maxBytes, oldest first. The consent receipt (CONSENT_PATH) is the app's only proof that a choice
     * was recorded server-side: it is evicted last (only when nothing else is left to drop), never before newer replay or event data.
     * A file whose path cannot be determined (unreadable, no header) is treated like a receipt: kept until the last resort, since
     * it could be one.
     */
    private fun evict() {
        val all = files()
        var total = all.sumOf { it.length() }
        if (total <= maxBytes) return
        val (others, protectedFiles) = all.partition { f -> pathOf(f).let { it != null && it != CONSENT_PATH } }
        for (f in others + protectedFiles) {
            if (total <= maxBytes) break
            total -= f.length(); f.delete()
        }
    }

    /** Path of a request file: cheap header peek first, then a full read if the peek fails (long path, I/O hiccup); null if still unknown. Never deletes. */
    private fun pathOf(f: File): String? = runCatching { f.inputStream().buffered().use { readHeaderPath(it) } }.getOrNull()
        ?: runCatching { f.readBytes().let { b -> b.indexOf('\n'.code.toByte()).takeIf { it >= 0 }?.let { String(b, 0, it) } } }.getOrNull()

    @Synchronized
    fun files(): List<File> = (dir.listFiles { f -> f.name.endsWith(".req") } ?: emptyArray()).sortedBy { it.name }

    @Synchronized
    fun read(f: File): Item? = runCatching {
        val bytes = f.readBytes()
        val nl = bytes.indexOf('\n'.code.toByte())
        Item(f, String(bytes, 0, nl), bytes.copyOfRange(nl + 1, bytes.size))
    }.getOrElse { f.delete(); null }

    /** Deletes queued requests whose path matches (all when no predicate): consent withdrawal = purge (FR-CMP-07). */
    @Synchronized
    fun purge(pathPredicate: (String) -> Boolean = { true }) {
        files().forEach { f -> if (read(f)?.path?.let(pathPredicate) == true) f.delete() }
    }
}

/** First line of a request stream (its path), reading until the newline however the stream chunks its reads; null if no newline within [max] bytes or the stream ends first. */
internal fun readHeaderPath(ins: InputStream, max: Int = 1024): String? {
    val out = ByteArrayOutputStream()
    while (out.size() < max) {
        val b = ins.read()
        if (b < 0) return null
        if (b == '\n'.code) return String(out.toByteArray())
        out.write(b)
    }
    return null
}

/** Exponential backoff with a 5 min cap, honoring Retry-After (seconds) when larger. */
internal fun backoffMs(attempt: Int, retryAfterSec: Long = 0): Long =
    maxOf(minOf(1000L shl minOf(attempt, 9), 300_000L), retryAfterSec * 1000)
