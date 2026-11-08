package io.sheeptrack

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.SecureRandom
import java.util.zip.GZIPOutputStream

// Port of packages/protocol/src/index.ts (ingestion contract v1). Absent optional fields are omitted, never null.

internal val CATEGORIES = listOf("necessary", "analytics", "replay", "personalization", "marketing")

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

/** "versionName+versionCode", restricted to what the source-map upload accepts (server safeRelease). */
internal fun release(version: String, build: String): String = "$version+$build".replace(Regex("[^A-Za-z0-9_.+@-]"), "_").take(100)
