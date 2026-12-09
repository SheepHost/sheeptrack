package io.sheeptrack

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.SecureRandom
import java.util.zip.GZIPOutputStream

// Port of packages/protocol/src/index.ts (ingestion contract v1). Absent optional fields are omitted, never null.

internal val CATEGORIES = listOf("necessary", "analytics", "replay", "personalization", "marketing")

/** JSON cannot carry NaN or Infinity: org.json throws on them, which killed the background task and lost the buffer. They become null, nested values included. */
internal fun sanitizeProps(p: Map<String, Any?>?): Map<String, Any?>? = p?.entries?.associate { it.key to sanitizeValue(it.value) }
private fun sanitizeValue(v: Any?): Any? = when (v) {
    is Double -> v.takeIf { it.isFinite() }
    is Float -> v.takeIf { it.isFinite() }
    is Map<*, *> -> v.entries.associate { it.key.toString() to sanitizeValue(it.value) }
    is Iterable<*> -> v.map { sanitizeValue(it) }
    is Array<*> -> v.map { sanitizeValue(it) }
    else -> v
}

/** Events without the user: no $identify, no user id, no identified flag. */
internal fun anonymize(events: List<IngestEvent>, anon: String): List<IngestEvent> =
    events.filter { it.event != "\$identify" }.map { if (it.identified) it.copy(distinctId = anon, identified = false) else it }

/** What to do with a request after the server's answer (or its absence). */
internal enum class Outcome { OK, RETRY, DROP }

/**
 * Only a 4xx that retrying cannot change is final (400, 403, 413, 422...). 401, 404, 408, 425 and 429 can be transient (a key being
 * rotated, a proxy or a deployment that is not routed yet, a timeout, a server that is not ready), and 0 / -1 / 5xx are the network or the server:
 * the request stays queued and backs off.
 */
internal fun sendOutcome(code: Int): Outcome = when {
    code in 200..299 -> Outcome.OK
    code in 400..499 && code !in setOf(401, 404, 408, 425, 429) -> Outcome.DROP
    else -> Outcome.RETRY
}

/** Counts started activities; the last one stopping means the app went to the background. Never below 0 (the SDK may start after an activity did). */
internal class ActivityCounter {
    private var n = 0
    /** true when this is the first started activity. */
    fun start(): Boolean = n++ == 0
    /** true when no activity is started any more. */
    fun stop(): Boolean { n = (n - 1).coerceAtLeast(0); return n == 0 }
}

internal data class ConsentState(val id: String?, val version: Int?, val categories: Map<String, Boolean>) {
    fun toJson() = JSONObject().apply {
        id?.let { put("id", it) }
        version?.let { put("version", it) }
        put("categories", JSONObject(categories))
    }
}

internal data class IngestEvent(
    val id: String,
    val event: String,
    val ts: String,
    val distinctId: String,
    val identified: Boolean = false,
    val anonymousId: String? = null,
    val sessionId: String? = null,
    val environment: String? = null,
    val props: Map<String, Any?>? = null,
    val traits: Map<String, Any?>? = null,
) {
    fun toJson() = JSONObject().apply {
        put("id", id); put("event", event); put("ts", ts); put("distinct_id", distinctId)
        if (identified) put("identified", true)
        anonymousId?.let { put("anonymous_id", it) }
        sessionId?.let { put("session_id", it) }
        environment?.let { put("environment", it) }
        props?.let { put("props", JSONObject(it)) }
        traits?.let { put("traits", JSONObject(it)) }
    }
}

internal data class EventBatch(val apiKey: String, val sentAt: String, val consent: ConsentState?, val batch: List<IngestEvent>) {
    fun toJson() = JSONObject().apply {
        put("api_key", apiKey); put("sent_at", sentAt)
        consent?.let { put("consent", it.toJson()) }
        put("batch", JSONArray().also { a -> batch.forEach { a.put(it.toJson()) } })
    }
}

internal class Frame(val ts: Long, val w: Int, val h: Int, val mime: String, val data: String /* base64 */)
internal class TimelineEvent(val ts: Long, val type: String, val data: Map<String, Any?>)

internal data class FramesChunk(
    val distinctId: String, val consent: ConsentState, val firstTs: Long, val lastTs: Long,
    val frames: List<Frame>, val events: List<TimelineEvent>,
) {
    fun toJson() = JSONObject().apply {
        put("distinct_id", distinctId); put("consent", consent.toJson())
        put("first_ts", firstTs); put("last_ts", lastTs)
        put("frames", JSONArray().also { a -> frames.forEach { a.put(JSONObject().put("ts", it.ts).put("w", it.w).put("h", it.h).put("mime", it.mime).put("data", it.data)) } })
        put("events", JSONArray().also { a -> events.forEach { a.put(JSONObject().put("ts", it.ts).put("type", it.type).put("data", JSONObject(it.data))) } })
    }
}

internal data class ConsentRecord(val apiKey: String, val consentId: String, val policyVersion: Int, val choices: Map<String, Boolean>, val source: String) {
    fun toJson() = JSONObject().put("api_key", apiKey).put("consent_id", consentId).put("policy_version", policyVersion)
        .put("choices", JSONObject(choices)).put("source", source)
}

internal fun gzip(bytes: ByteArray): ByteArray = ByteArrayOutputStream().also { o -> GZIPOutputStream(o).use { it.write(bytes) } }.toByteArray()

private val rng = SecureRandom()

/** UUIDv7 (FR-COL-07): 48-bit ms timestamp, version 7, variant 10, 74 random bits. */
internal fun uuid7(nowMs: Long = System.currentTimeMillis()): String {
    val b = ByteArray(16).also { rng.nextBytes(it) }
    for (i in 0..5) b[i] = (nowMs shr (8 * (5 - i))).toByte()
    b[6] = ((b[6].toInt() and 0x0f) or 0x70).toByte()
    b[8] = ((b[8].toInt() and 0x3f) or 0x80).toByte()
    val h = b.joinToString("") { "%02x".format(it) }
    return "${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}"
}

internal fun isoTs(ms: Long = System.currentTimeMillis()): String =
    java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date(ms))

/**
 * Free text without e-mail addresses, Bearer tokens and JWTs (error messages and stack traces), same replacements as redactText in the web SDK.
 * Lengths are bounded in the patterns so a long run of word characters stays linear.
 */
private val BEARER = Regex("\\bBearer\\s+[\\w.~+/=-]+", RegexOption.IGNORE_CASE)
private val JWT = Regex("\\beyJ[\\w-]{5,}\\.[\\w-]{5,}\\.[\\w-]*")
private val EMAIL = Regex("[\\w.+%-]{1,64}@[\\w-]{1,63}(?:\\.[\\w-]{1,63})+")
internal fun redactText(t: String): String = t.replace(BEARER, "Bearer [redacted]").replace(JWT, "[jwt]").replace(EMAIL, "[email]")

/** "versionName+versionCode", restricted to what the source-map upload accepts (server safeRelease). */
internal fun release(version: String, build: String): String = "$version+$build".replace(Regex("[^A-Za-z0-9_.+@-]"), "_").take(100)
