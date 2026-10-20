package io.sheeptrack

import java.io.File

/**
 * Persistent FIFO of ready-to-send requests (FR-COL-05, FR-RPM-04). One file per request:
 * first line = path[?query] (the key is appended at send time), rest = the (gzip) body.
 * Names sort chronologically, so the oldest files are purged first when the cap is exceeded.
 */
internal class OfflineQueue(private val dir: File, private val maxBytes: Long = 50L * 1024 * 1024) {
    class Item(val file: File, val path: String, val body: ByteArray)

    private var counter = 0

    init { dir.mkdirs() }

    @Synchronized
    fun add(path: String, body: ByteArray, nowMs: Long = System.currentTimeMillis()) {
        val tmp = File(dir, ".tmp")
        tmp.outputStream().use { it.write((path + "\n").toByteArray()); it.write(body) }
        tmp.renameTo(File(dir, "%013d-%06d.req".format(nowMs, counter++ % 1_000_000)))
        var total = files().sumOf { it.length() }
        for (f in files()) { // oldest first
            if (total <= maxBytes) break
            total -= f.length(); f.delete()
        }
    }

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

/** Exponential backoff with a 5 min cap, honoring Retry-After (seconds) when larger. */
internal fun backoffMs(attempt: Int, retryAfterSec: Long = 0): Long =
    maxOf(minOf(1000L shl minOf(attempt, 9), 300_000L), retryAfterSec * 1000)
