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

    @Test fun noTriggersNeverFire() {
        val t = ReplayTriggers.from(null)
        assertFalse(t.any); assertFalse(t.error()); assertFalse(t.event("x")); assertFalse(t.screen("x")); assertFalse(t.fired)
    }

    @Test fun errorEventAndScreenTriggersFireOnceAndResetPerSession() {
        val t = triggers("""{"on_error":true,"events":["checkout"],"url_patterns":["Pay*"]}""")
        assertTrue(t.any); assertFalse(t.fired)
        assertFalse(t.event("other")); assertFalse(t.screen("Home")); assertFalse(t.fired)
        assertTrue(t.event("checkout")); assertTrue(t.fired)
        assertFalse(t.error()) // already fired
        t.reset(); assertFalse(t.fired)
        assertTrue(t.screen("PaymentActivity")); t.reset()
        assertTrue(t.error())
    }

    @Test fun urlPatternsAreGlobsOnTheWholeScreenNameLikeTheWeb() {
        val t = triggers("""{"url_patterns":["Pay"]}""")
        assertFalse(t.screen("PaymentActivity")) // the whole name must match, not a part of it (the old regex did)
        assertFalse(triggers("""{"url_patterns":["^Pay.*"]}""").screen("PaymentActivity")) // no regex syntax
        assertTrue(triggers("""{"url_patterns":["*Checkout*"]}""").screen("OrderCheckoutFragment"))
    }

    @Test fun malformedTriggerListsAreIgnored() {
        val t = triggers("""{"on_error":"true","events":"checkout","url_patterns":[3,null,{"a":1},"Home"]}""")
        assertFalse(t.error()); assertFalse(t.event("checkout")); assertFalse(t.event("c")) // a string is not a list (the web SDK must not substring-match it either)
        assertTrue(t.screen("Home"))
    }

    @Test fun aFiredTriggerSurvivesAFreshConfigThatStillHasTriggers() {
        val old = triggers("""{"on_error":true}"""); old.error()
        assertTrue(triggers("""{"events":["x"]}""").after(old).fired)
        assertFalse("no trigger left: the sample rate decides again", ReplayTriggers.from(null).after(old).fired)
        assertFalse(triggers("""{"events":["x"]}""").after(triggers("""{"on_error":true}""")).fired)
    }

    @Test fun longScreenNamesNeverMatch() {
        assertFalse(triggers("""{"url_patterns":["*"]}""").screen("a".repeat(1025)))
        assertTrue(triggers("""{"url_patterns":["*"]}""").screen("a".repeat(1024)))
    }

    /** Same cases as packages/sdk-web/test/misc.test.ts ("replay triggers: url patterns"). */
    @Test fun globMatchesTheWebPort() {
        assertTrue(glob("/checkout*", "/checkout/step-2?x=1"))
        assertTrue(glob("/a/*/b", "/a/x/y/b"))
        assertFalse(glob("/a/*/b", "/a/b"))
        assertTrue(glob("*", ""))
        assertTrue(glob("", ""))
        assertFalse(glob("", "/"))
        assertFalse(glob("/exact", "/exact/"))
        assertFalse(glob("/a.b", "/aXb"))
        assertTrue(glob("/(x)+?", "/(x)+?"))
        assertTrue(glob("**a***", "ba"))
        val t0 = System.currentTimeMillis()
        assertFalse(glob("*a*a*a*a*a*a*a*a*a*a*b", "/" + "a".repeat(5000)))
        assertTrue(glob("*a*a*a*a*a*a*a*a*a*a*b", "/" + "a".repeat(5000) + "b"))
        assertFalse(glob("*".repeat(1000) + "x", "y")) // too long: refused, not run
        assertTrue(glob("*".repeat(200), "y")); assertFalse(glob("*".repeat(201), "y")) // the 200-character limit, both sides
        assertTrue(System.currentTimeMillis() - t0 < 1500)
    }
}
