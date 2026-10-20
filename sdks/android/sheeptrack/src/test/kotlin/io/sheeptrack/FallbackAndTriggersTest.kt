package io.sheeptrack

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FallbackAndTriggersTest {
    private val local = mapOf("local" to FlagDefinition("local", true, 100.0, emptyList(), null, null, false))
    private val server = parseServerFlags("""{"flags":{"secret":{"enabled":true,"variant":"b","payload":{"x":1}},"local":{"enabled":false}}}""")

    @Test fun localThenServerThenDefault() {
        assertTrue(resolveFlag("local", local, server, "u", emptyMap())!!.enabled) // local rules win over the server answer
        val s = resolveFlag("secret", local, server, "u", emptyMap())!!
        assertTrue(s.enabled); assertEquals("b", s.variant); assertEquals("""{"x":1}""", s.payload.toString())
        assertNull(resolveFlag("unknown", local, server, "u", emptyMap())) // caller applies its default
    }

    private fun triggers(json: String) = ReplayTriggers.from(JSONObject("""{"triggers":$json}"""))

    @Test fun noTriggersMeansAlwaysAllowed() {
        val t = ReplayTriggers.from(null)
        assertFalse(t.any); assertTrue(t.allows())
    }

    @Test fun errorEventAndScreenTriggersFireOnceAndResetPerSession() {
        val t = triggers("""{"on_error":true,"events":["checkout"],"url_patterns":["^Pay"]}""")
        assertFalse(t.allows())
        assertFalse(t.event("other")); assertFalse(t.screen("Home")); assertFalse(t.allows())
        assertTrue(t.event("checkout")); assertTrue(t.allows())
        assertFalse(t.error()) // already fired
        t.reset(); assertFalse(t.allows())
        assertTrue(t.screen("PaymentActivity")); t.reset()
        assertTrue(t.error())
    }

    @Test fun longScreenNamesAndBadRegexNeverMatch() {
        assertFalse(triggers("""{"url_patterns":["a"]}""").screen("a".repeat(1025)))
        assertFalse(triggers("""{"url_patterns":["("]}""").screen("("))
    }
}
