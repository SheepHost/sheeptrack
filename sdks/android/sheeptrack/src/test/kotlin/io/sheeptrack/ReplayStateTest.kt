package io.sheeptrack

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** `$replay` on each `$screen`: whether the session is recorded, and why not. */
class ReplayStateTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var backend: FakeBackend
    private var saved: Thread.UncaughtExceptionHandler? = null

    @Before fun up() { backend = FakeBackend(); saved = Thread.getDefaultUncaughtExceptionHandler(); Thread.setDefaultUncaughtExceptionHandler { _, _ -> } }
    @After fun down() { backend.stop(); Thread.setDefaultUncaughtExceptionHandler(saved) }

    private fun cfg(replay: String) = Config(JSONObject("""{"replay":$replay}"""))
    private val on = cfg("""{"enabled":true,"sample_rate":1}""")
    private val none = ReplayTriggers.from(null)
    private fun triggers(json: String) = ReplayTriggers.from(JSONObject("""{"triggers":$json}"""))
    private fun state(cfg: Config? = on, local: Boolean = true, paused: Boolean = false, allowed: Boolean = true, t: ReplayTriggers = none,
                      sampled: Boolean = true, wifiOnly: Boolean = false, unmetered: Boolean = true) =
        replayState(cfg, local, paused, allowed, t, sampled, wifiOnly, unmetered)

    @Test fun eachBranch() {
        assertNull("no config yet: nothing decided", state(cfg = null))
        assertEquals("on", state())
        assertEquals("paused", state(paused = true))
        assertEquals("disabled", state(local = false))
        assertEquals("disabled", state(cfg = cfg("""{"enabled":false,"sample_rate":1}""")))
        assertEquals("no_consent", state(allowed = false))
        assertEquals("not_sampled", state(sampled = false))
        assertEquals("wifi_only", state(wifiOnly = true, unmetered = false))
        assertEquals("on", state(wifiOnly = true, unmetered = true))
    }

    @Test fun precedenceFollowsTheRecorderGate() {
        // A pause wins over everything; a project switch-off over a missing consent; consent over sampling.
        assertEquals("paused", state(paused = true, local = false, allowed = false, sampled = false))
        assertEquals("disabled", state(local = false, allowed = false, sampled = false))
        assertEquals("no_consent", state(allowed = false, sampled = false, wifiOnly = true, unmetered = false))
        assertEquals("not_sampled", state(sampled = false, wifiOnly = true, unmetered = false))
    }

    @Test fun triggersRecordSessionsOutsideTheSample() {
        // Same rule as the web SDK and Client.mayRecord(): a trigger only adds sessions; a sampled session is recorded anyway.
        val t = triggers("""{"events":["checkout"]}""")
        assertEquals("on", state(t = t, sampled = true))
        assertEquals("trigger_not_met", state(t = t, sampled = false))
        t.event("checkout")
        assertEquals("on", state(t = t, sampled = false)) // a fired trigger records even an unsampled session
        t.reset()
        assertEquals("trigger_not_met", state(t = t, sampled = false))
        assertEquals("not_sampled", state(t = none, sampled = false))
    }

    private fun replayCfg(enabled: Boolean, rate: Double = 1.0): JSONObject =
        ClientHarness.config(enabled = false).put("replay", JSONObject().put("enabled", enabled).put("sample_rate", rate).put("mask", JSONObject()))

    private fun screens(s: Sdk) = backend.events().filter { it.getString("event") == "\$screen" }.map { it.getJSONObject("props").opt("\$replay") }

    @Test fun screenEventsCarryTheState() {
        val s = Sdk(tmp, backend, replayCfg(enabled = false))
        s.idle()
        s.client.screen("Home"); s.client.flush(); s.idle()
        assertEquals(listOf<Any?>("disabled"), screens(s))
    }

    @Test fun otherEventsDoNot() {
        val s = Sdk(tmp, backend, replayCfg(enabled = true, rate = 0.0))
        s.idle()
        s.send("tap", mapOf("x" to 1))
        s.client.screen("Cart"); s.client.flush(); s.idle()
        val tap = backend.events().first { it.getString("event") == "tap" }.getJSONObject("props")
        assertFalse(tap.has("\$replay"))
        assertEquals(1, tap.getInt("x"))
        assertEquals(listOf<Any?>("not_sampled"), screens(s))
    }
}
