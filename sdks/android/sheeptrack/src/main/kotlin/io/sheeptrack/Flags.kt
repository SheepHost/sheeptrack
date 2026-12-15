package io.sheeptrack

import org.json.JSONArray
import org.json.JSONObject

// Exact port of packages/protocol/src/flags.ts. Must reproduce test-vectors/flags.json.

internal class Condition(val property: String, val operator: String, val value: Any?)
internal class ConditionGroup(val conditions: List<Condition>, val rolloutPercent: Double?, val variant: String?)
internal class FlagDefinition(
    val key: String, val active: Boolean, val rolloutPercent: Double, val groups: List<ConditionGroup>,
    val variants: List<Pair<String, Double>>?, val payloads: JSONObject?, val serverOnly: Boolean,
)
internal data class FlagResult(val enabled: Boolean, val variant: String? = null, val payload: Any? = null, val hasPayload: Boolean = false)

/** MurmurHash3 x86 32-bit over UTF-8 bytes, unsigned result. */
internal fun murmur3(input: String, seed: Int = 0): Long {
    val bytes = input.toByteArray(Charsets.UTF_8)
    var h = seed
    val c1 = 0xcc9e2d51.toInt(); val c2 = 0x1b873593
    val n = bytes.size and 3.inv()
    fun mix(k0: Int): Int { var k = k0 * c1; k = Integer.rotateLeft(k, 15); return k * c2 }
    var i = 0
    while (i < n) {
        val k = (bytes[i].toInt() and 0xff) or ((bytes[i + 1].toInt() and 0xff) shl 8) or ((bytes[i + 2].toInt() and 0xff) shl 16) or ((bytes[i + 3].toInt() and 0xff) shl 24)
        h = h xor mix(k); h = Integer.rotateLeft(h, 13); h = h * 5 + 0xe6546b64.toInt()
        i += 4
    }
    var k = 0
    val rem = bytes.size and 3
    if (rem == 3) k = k xor ((bytes[n + 2].toInt() and 0xff) shl 16)
    if (rem >= 2) k = k xor ((bytes[n + 1].toInt() and 0xff) shl 8)
    if (rem >= 1) { k = k xor (bytes[n].toInt() and 0xff); h = h xor mix(k) }
    h = h xor bytes.size
    h = h xor (h ushr 16); h *= 0x85ebca6b.toInt(); h = h xor (h ushr 13); h *= 0xc2b2ae35.toInt(); h = h xor (h ushr 16)
    return h.toLong() and 0xffffffffL
}

internal fun bucket(flagKey: String, distinctId: String, salt: String = ""): Double = murmur3("$flagKey.$distinctId$salt") / 4294967296.0

// JS String(x): whole doubles print without ".0".
private fun jsString(v: Any?): String = when {
    v == null -> "undefined"
    v is Double && v == Math.floor(v) && !v.isInfinite() && Math.abs(v) < 1e15 -> v.toLong().toString()
    v is Float && v == Math.floor(v.toDouble()).toFloat() -> v.toLong().toString()
    v is JSONObject -> "[object Object]"
    v is JSONArray -> (0 until v.length()).joinToString(",") { jsString(v.get(it)) }
    else -> v.toString()
}

/** Compare two non-negative decimal digit strings of any length (no overflow): -1, 0 or 1. */
private fun cmpDigits(a: String, b: String): Int {
    val x = a.trimStart('0'); val y = b.trimStart('0')
    if (x.length != y.length) return if (x.length < y.length) -1 else 1
    return if (x < y) -1 else if (x > y) 1 else 0
}

private fun isDigits(s: String) = s.isNotEmpty() && s.all { it in '0'..'9' }

private class SemVer(val core: List<String>, val pre: List<String>)

private fun parseSemver(raw: String): SemVer {
    var s = raw.trim { it == ' ' || it == '\t' || it == '\r' || it == '\n' } // ASCII-only, like the TS port: String.trim() differs per runtime (U+FEFF vs U+001C..U+001F)
    if (s.isNotEmpty() && (s[0] == 'v' || s[0] == 'V')) s = s.substring(1)
    val plus = s.indexOf('+')
    if (plus >= 0) s = s.substring(0, plus)
    val dash = s.indexOf('-')
    val pre = if (dash >= 0) s.substring(dash + 1) else ""
    val core = (if (dash >= 0) s.substring(0, dash) else s).split('.')
    return SemVer(List(3) { i -> core.getOrElse(i) { "" }.takeWhile { it in '0'..'9' }.ifEmpty { "0" } }, if (pre.isEmpty()) emptyList() else pre.split('.'))
}

/**
 * Semver precedence, port 1:1 of semverCmp in packages/protocol/src/flags.ts (checked against test-vectors/flags.json "semver"):
 * leading "v" dropped, build metadata ("+...") ignored, major.minor.patch with missing or non-numeric parts = 0,
 * a pre-release ("-rc1") sorts BELOW the same version without it. Returns -1, 0 or 1.
 * Only a dash starts a pre-release: "1.4.0rc1" (no dash) and "1.4.0.rc1" (4th dot part, ignored) both read as 1.4.0, NOT as pre-releases.
 * Surrounding whitespace is trimmed ASCII-only (space, \t, \r, \n), same as the TS reference.
 */
internal fun semverCmp(a: String, b: String): Int {
    val pa = parseSemver(a); val pb = parseSemver(b)
    for (i in 0 until 3) { val c = cmpDigits(pa.core[i], pb.core[i]); if (c != 0) return c }
    if (pa.pre.isEmpty() || pb.pre.isEmpty()) return if (pa.pre.size == pb.pre.size) 0 else if (pa.pre.isEmpty()) 1 else -1
    for (i in 0 until minOf(pa.pre.size, pb.pre.size)) {
        val x = pa.pre[i]; val y = pb.pre[i]
        val nx = isDigits(x); val ny = isDigits(y)
        if (nx && ny) { val c = cmpDigits(x, y); if (c != 0) return c }
        else if (nx != ny) return if (nx) -1 else 1
        else if (x != y) return if (x < y) -1 else 1
    }
    return if (pa.pre.size == pb.pre.size) 0 else if (pa.pre.size < pb.pre.size) -1 else 1
}

/**
 * JS Number(string), NaN as null: "" = 0, surrounding whitespace ignored, 0x / 0o / 0b prefixes, "Infinity", decimal with optional exponent.
 * Kotlin's toDoubleOrNull differs: it refuses "" and "0x10", but accepts "1f", "2d" and hex floats.
 */
internal fun jsNumber(raw: String): Double? {
    val s = raw.trim { it == ' ' || it == '\t' || it == '\r' || it == '\n' || it == '\u000b' || it == '\u000c' || it == '\u00a0' || it == '\ufeff' || it == '\u2028' || it == '\u2029' || Character.getType(it) == Character.SPACE_SEPARATOR.toInt() }
    if (s.isEmpty()) return 0.0
    Regex("^0[xX]([0-9a-fA-F]+)$").find(s)?.let { return java.math.BigInteger(it.groupValues[1], 16).toDouble() }
    Regex("^0[oO]([0-7]+)$").find(s)?.let { return java.math.BigInteger(it.groupValues[1], 8).toDouble() }
    Regex("^0[bB]([01]+)$").find(s)?.let { return java.math.BigInteger(it.groupValues[1], 2).toDouble() }
    Regex("^([+-]?)Infinity$").find(s)?.let { return if (it.groupValues[1] == "-") Double.NEGATIVE_INFINITY else Double.POSITIVE_INFINITY }
    return if (Regex("^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?$").matches(s)) s.toDoubleOrNull() else null
}

private fun num(v: Any?): Double? = when (v) { is Number -> v.toDouble().takeUnless { it.isNaN() }; is Boolean -> if (v) 1.0 else 0.0; else -> jsNumber(jsString(v)) }

/** Compiled patterns, like the regexCache of the TS reference: built once, not once per condition per evaluation. Emptied at 500 entries; null = invalid pattern (never matches). */
private val regexCache = HashMap<String, Regex?>()
private fun compiled(pattern: String): Regex? = synchronized(regexCache) {
    if (pattern in regexCache) return regexCache[pattern]
    if (regexCache.size > 499) regexCache.clear()
    runCatching { Regex(pattern) }.getOrNull().also { regexCache[pattern] = it }
}

internal fun matchCondition(c: Condition, props: Map<String, Any?>): Boolean {
    val v = props[c.property]
    val isNull = v == null || v === JSONObject.NULL
    if (c.operator == "is_set") return !isNull
    if (c.operator == "is_not_set") return isNull
    if (isNull) return false
    val s = jsString(v)
    val cv = c.value
    val list = if (cv is JSONArray) (0 until cv.length()).map { jsString(cv.get(it)) } else listOf(jsString(cv))
    val cs = jsString(cv)
    fun cmp(f: (Double, Double) -> Boolean): Boolean { val a = num(v); val b = num(cv); return a != null && b != null && f(a, b) }
    return when (c.operator) {
        "eq" -> s == cs
        "neq" -> s != cs
        "in" -> s in list
        "nin" -> s !in list
        "contains" -> s.lowercase().contains(cs.lowercase())
        "ncontains" -> !s.lowercase().contains(cs.lowercase())
        "regex" -> s.length <= 1024 && cs.length <= 200 && runCatching { compiled(cs)?.containsMatchIn(s) == true }.getOrDefault(false) // same limits as the TS reference
        "gt" -> cmp { a, b -> a > b }
        "gte" -> cmp { a, b -> a >= b }
        "lt" -> cmp { a, b -> a < b }
        "lte" -> cmp { a, b -> a <= b }
        "semver_gte" -> semverCmp(s, cs) >= 0
        "semver_lt" -> semverCmp(s, cs) < 0
        else -> false
    }
}

private fun withPayload(r: FlagResult, p: JSONObject?, key: String): FlagResult =
    if (p != null && p.has(key)) r.copy(payload = p.get(key), hasPayload = true) else r

internal fun evaluateFlag(flag: FlagDefinition, distinctId: String, props: Map<String, Any?> = emptyMap()): FlagResult {
    if (!flag.active) return FlagResult(false)
    val groups = flag.groups.ifEmpty { listOf(ConditionGroup(emptyList(), null, null)) }
    val group = groups.firstOrNull { g -> g.conditions.all { matchCondition(it, props) } } ?: return FlagResult(false)
    val rollout = group.rolloutPercent ?: flag.rolloutPercent
    if (bucket(flag.key, distinctId) * 100 >= rollout) return FlagResult(false)
    val variants = flag.variants
    if (variants.isNullOrEmpty()) return withPayload(FlagResult(true), flag.payloads, "true")
    val variant = group.variant ?: run {
        val b = bucket(flag.key, distinctId, ".variant") * 100
        var acc = 0.0
        variants.firstOrNull { (_, w) -> acc += w; b < acc }?.first ?: variants.last().first
    }
    return withPayload(FlagResult(true, variant), flag.payloads, variant)
}

/** An optional field: absent and JSON null both mean "not set", as `??` and `?.` do in the TS reference (org.json's has() is true for a null). */
private fun JSONObject.optional(k: String): Any? = if (isNull(k)) null else get(k)

internal fun parseFlag(o: JSONObject): FlagDefinition {
    fun cond(c: JSONObject) = Condition(c.getString("property"), c.getString("operator"), if (c.has("value")) c.get("value") else null)
    val gs = o.optJSONArray("groups") ?: JSONArray()
    val vs = o.optJSONArray("variants")
    return FlagDefinition(
        o.getString("key"), o.optBoolean("active"), o.optDouble("rollout_percent", 0.0),
        (0 until gs.length()).map { i ->
            val g = gs.getJSONObject(i); val cs = g.optJSONArray("conditions") ?: JSONArray()
            ConditionGroup((0 until cs.length()).map { cond(cs.getJSONObject(it)) }, g.optional("rollout_percent")?.let { g.getDouble("rollout_percent") }, g.optional("variant")?.let { g.getString("variant") }.takeUnless { it.isNullOrEmpty() })
        },
        vs?.let { v -> (0 until v.length()).map { v.getJSONObject(it).let { x -> x.getString("key") to (x.optional("weight")?.let { x.getDouble("weight") } ?: 0.0) } } },
        o.optJSONObject("payloads"), o.optBoolean("server_only"),
    )
}

/** Flag definitions, one by one: a malformed flag is skipped, it does not discard every other definition (and server_only ones are never evaluated here). */
internal fun parseDefsLenient(body: String): Map<String, FlagDefinition> =
    JSONObject(body).getJSONArray("flags").let { a -> (0 until a.length()).mapNotNull { runCatching { parseFlag(a.getJSONObject(it)) }.getOrNull() }.filter { !it.serverOnly }.associateBy { it.key } }

/** POST /i/v1/flags response -> results (server_only flags, SEC-16). */
internal fun parseServerFlags(body: String): Map<String, FlagResult> = JSONObject(body).getJSONObject("flags").let { o ->
    // one malformed entry is skipped, it does not discard the others
    o.keys().asSequence().mapNotNull { k ->
        runCatching { o.getJSONObject(k).let { r -> k to FlagResult(r.optBoolean("enabled"), (r.optional("variant") as? String)?.ifEmpty { null }, if (r.has("payload")) r.get("payload") else null, r.has("payload")) } }.getOrNull()
    }.toMap()
}

/** A payload as the public API returns it: JSON objects and arrays become Map and List (nested ones too), JSON null becomes null. */
internal fun plainJson(v: Any?): Any? = when (v) {
    null, JSONObject.NULL -> null
    is JSONObject -> v.keys().asSequence().associateWith { plainJson(v.get(it)) }
    is JSONArray -> (0 until v.length()).map { plainJson(v.get(it)) }
    else -> v
}

/** Local rules first, then the server answer for keys not downloaded (server_only); null = caller uses its default. */
internal fun resolveFlag(key: String, local: Map<String, FlagDefinition>, server: Map<String, FlagResult>, distinctId: String, props: Map<String, Any?>): FlagResult? =
    local[key]?.let { evaluateFlag(it, distinctId, props) } ?: server[key]

/** Server-computed flags, valid only for the identity/generation they were fetched for (stale answers are refused). */
internal class ServerFlagStore {
    @Volatile var flags: Map<String, FlagResult> = emptyMap()
    private var gen = 0

    @Synchronized fun generation() = gen
    @Synchronized fun invalidate() { flags = emptyMap(); gen++ }
    @Synchronized fun offer(fetchGen: Int, fetchedId: String, currentId: String, parsed: Map<String, FlagResult>): Boolean {
        if (fetchGen != gen || fetchedId != currentId) return false
        flags = parsed; return true
    }
}
