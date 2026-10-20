package io.sheeptrack

import android.text.InputType
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SecurityTest {
    @Test fun missingConsentObjectFailsClosed() {
        assertTrue(Config(JSONObject("""{"project_id":"p","replay":{},"consent":null}""")).consentEnabled)
        assertTrue(Config(JSONObject("""{}""")).consentEnabled)
        assertFalse(Config(JSONObject("""{"consent":{"enabled":false}}""")).consentEnabled)
    }

    @Test fun onlyWellFormedConfigsAreValid() {
        assertTrue(Config(JSONObject("""{"project_id":"p","replay":{"enabled":true},"consent":null}""")).valid)
        assertFalse(Config(JSONObject("""{"consent":{"enabled":false}}""")).valid)
        assertFalse(Config(JSONObject("""{"project_id":"p","consent":null}""")).valid)
    }

    @Test fun cleartextHostOnlyWhenDebuggable() {
        assertTrue(hostAllowed("https://a.io", false)); assertTrue(hostAllowed("HTTP://10.0.2.2:3000", true))
        assertFalse(hostAllowed("http://a.io", false)); assertFalse(hostAllowed("ftp://a.io", true))
    }

    @Test fun passwordInputTypes() {
        assertTrue(isPasswordInputType(InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD))
        assertTrue(isPasswordInputType(InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD))
        assertTrue(isPasswordInputType(InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD))
        assertFalse(isPasswordInputType(InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS))
        assertFalse(isPasswordInputType(InputType.TYPE_CLASS_NUMBER))
    }

    @Test fun touchInsideMaskedRect() {
        val r = listOf(IntRect(10, 10, 20, 20))
        assertTrue(pointInRects(10, 19, r)); assertFalse(pointInRects(20, 15, r)); assertFalse(pointInRects(5, 5, emptyList()))
    }
}

class ServerFlagStoreTest {
    private val res = mapOf("f" to FlagResult(true))

    @Test fun acceptsOnlySameGenerationAndIdentity() {
        val s = ServerFlagStore()
        val g = s.generation()
        assertFalse(s.offer(g, "anon_1", "user-1", res)) // identity changed while fetching
        assertTrue(s.offer(g, "user-1", "user-1", res)); assertTrue(s.flags.containsKey("f"))
        s.invalidate()
        assertTrue(s.flags.isEmpty())
        assertFalse(s.offer(g, "user-1", "user-1", res)) // fetch started before the invalidation
        assertTrue(s.offer(s.generation(), "user-1", "user-1", res))
    }
}
