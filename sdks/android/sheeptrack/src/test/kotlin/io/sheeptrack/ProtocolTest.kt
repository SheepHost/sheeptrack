package io.sheeptrack

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.zip.GZIPInputStream

class ProtocolTest {
    @Test fun eventBatchUsesWireNamesAndOmitsAbsentFields() {
        val e = IngestEvent("id1", "\$screen", "2026-01-01T00:00:00.000Z", "anon_x", sessionId = "s", props = mapOf("name" to "Home"))
        val j = EventBatch("pk", "2026-01-01T00:00:01.000Z", ConsentState("c1", 2, mapOf("analytics" to true)), listOf(e)).toJson()
        assertEquals("pk", j.getString("api_key"))
        assertEquals(true, j.getJSONObject("consent").getJSONObject("categories").getBoolean("analytics"))
        val ev = j.getJSONArray("batch").getJSONObject(0)
        assertEquals("anon_x", ev.getString("distinct_id")); assertEquals("Home", ev.getJSONObject("props").getString("name"))
        assertFalse(ev.has("identified")); assertFalse(ev.has("anonymous_id")); assertFalse(ev.has("traits"))
    }

    @Test fun framesChunkAndConsentRecord() {
        val f = FramesChunk("d", ConsentState(null, null, mapOf("replay" to true)), 1, 2,
            listOf(Frame(1, 360, 640, "image/webp", "AAAA")), listOf(TimelineEvent(2, "touch", mapOf("action" to "down", "x" to 1))))
        val j = f.toJson()
        assertEquals("image/webp", j.getJSONArray("frames").getJSONObject(0).getString("mime"))
        assertEquals("touch", j.getJSONArray("events").getJSONObject(0).getString("type"))
        assertFalse(j.getJSONObject("consent").has("id"))
        val r = ConsentRecord("pk", "c", 3, mapOf("replay" to false), "withdraw").toJson()
        assertEquals(3, r.getInt("policy_version")); assertEquals("withdraw", r.getString("source"))
    }

    @Test fun uuid7HasTimestampVersionAndVariant() {
        val u = uuid7(0x0123456789abL)
        assertTrue(u.startsWith("01234567-89ab-7"))
        assertTrue(u[19] in "89ab")
        assertEquals(36, u.length)
    }

    @Test fun gzipBodyHasMagicBytesAndRoundTrips() {
        val g = gzip("hello".toByteArray())
        assertEquals(0x1f, g[0].toInt() and 0xff); assertEquals(0x8b, g[1].toInt() and 0xff)
        assertEquals("hello", GZIPInputStream(g.inputStream()).readBytes().decodeToString())
    }

    @Test fun releaseIsAcceptedBySourcemapUpload() {
        assertEquals("1.0+1", release("1.0", "1"))
        assertEquals("1.0_beta_2_+42", release("1.0 beta(2)", "42"))
        assertTrue(Regex("^[A-Za-z0-9_.+@-]{1,100}$").matches(release("x".repeat(200), "1"))) // server SAFE_RELEASE
    }
}
