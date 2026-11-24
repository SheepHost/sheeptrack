package io.sheeptrack

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class FlagsTest {
    private val vectors: JSONObject = generateSequence(File("").absoluteFile) { it.parentFile }
        .map { File(it, "packages/protocol/test-vectors/flags.json") }.first { it.exists() }
        .readText().let(::JSONObject)

    @Test fun murmur3MatchesReference() {
        val a = vectors.getJSONArray("murmur3")
        for (i in 0 until a.length()) a.getJSONObject(i).let { assertEquals(it.getString("input"), it.getLong("hash"), murmur3(it.getString("input"))) }
    }

    @Test fun evaluateFlagMatchesAllVectors() {
        val flags = vectors.getJSONArray("flags").let { a -> (0 until a.length()).map { parseFlag(a.getJSONObject(it)) }.associateBy { it.key } }
        val propsets = vectors.getJSONArray("propsets").let { a -> (0 until a.length()).map { a.getJSONObject(it).toMap() } }
        val cases = vectors.getJSONArray("cases")
        assertTrue(cases.length() > 1000)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val got = evaluateFlag(flags.getValue(c.getString("flag")), c.getString("distinct_id"), propsets[c.getInt("props")])
            val exp = c.getJSONObject("result")
            val msg = "case $i ${c.getString("flag")} ${c.getString("distinct_id")} props=${c.getInt("props")}"
            assertEquals(msg, exp.getBoolean("enabled"), got.enabled)
            assertEquals(msg, exp.optString("variant", "").ifEmpty { null }, got.variant)
            assertEquals(msg, exp.has("payload"), got.hasPayload)
            if (got.hasPayload) assertEquals(msg, exp.get("payload").toString(), got.payload.toString())
        }
    }

    @Test fun semverMatchesVectors() {
        val a = vectors.getJSONArray("semver")
        assertTrue(a.length() > 20)
        for (i in 0 until a.length()) a.getJSONObject(i).let { assertEquals("${it.getString("a")} vs ${it.getString("b")}", it.getInt("cmp"), semverCmp(it.getString("a"), it.getString("b"))) }
    }

    @Test fun semverTrimIsAsciiOnly() {
        // U+FEFF and U+001C..U+001F are not whitespace for the protocol (JS and Kotlin trim() disagree on them).
        assertEquals(-1, semverCmp("\uFEFF1.0.0", "1.0.0"))
        assertEquals(-1, semverCmp("\u001C1.0.0", "1.0.0"))
        assertEquals(-1, semverCmp("1.0.0-\uFEFF", "1.0.0"))
        assertEquals(-1, semverCmp("1.0.0-\u001C", "1.0.0"))
        assertEquals(0, semverCmp("\t\r\n 1.0.0 \n\r\t", "1.0.0"))
        // No dash, no pre-release.
        assertEquals(0, semverCmp("1.4.0rc1", "1.4.0"))
        assertEquals(0, semverCmp("1.4.0.rc1", "1.4.0"))
    }

    @Test fun semverRules() {
        assertEquals(1, semverCmp("v2.1.0", "2.0.0"))
        assertEquals(-1, semverCmp("1.4.0-rc1", "1.4.0"))
        assertEquals(0, semverCmp("1.4", "1.4.0"))
        assertEquals(1, semverCmp("1.10.0", "1.9.0"))
        assertEquals(0, semverCmp("1.4.0+build", "1.4.0"))
        assertEquals(0, semverCmp("abc", "0.0.0"))
        assertTrue(matchCondition(Condition("app_version", "semver_gte", "2.0.0"), mapOf("app_version" to "v2.1.0")))
        assertTrue(!matchCondition(Condition("app_version", "semver_gte", "1.4.0"), mapOf("app_version" to "1.4.0-rc1")))
    }
}
