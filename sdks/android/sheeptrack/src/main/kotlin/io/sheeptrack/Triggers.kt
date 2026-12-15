package io.sheeptrack

import org.json.JSONObject

/**
 * config.replay.triggers, same rules as the web SDK: a session outside the replay sample rate is still recorded once a trigger fires
 * (an error, one of the listed events, or a screen name matching a pattern). The fired state is reset with each new session.
 */
internal class ReplayTriggers(private val onError: Boolean, private val events: Set<String>, private val urlPatterns: List<String>) {
    @Volatile var fired = false
        private set
    val any get() = onError || events.isNotEmpty() || urlPatterns.isNotEmpty()
    fun reset() { fired = false }

    /** This config's triggers replace [previous] (a fresh config arrived): a trigger that already fired in this session still counts, if any is set. */
    fun after(previous: ReplayTriggers): ReplayTriggers { if (previous.fired && any) fired = true; return this }

    /** Each returns true when this call fired the trigger for the first time in the session. All are cheap: safe on the main thread. */
    fun error() = fire(onError)
    fun event(name: String) = fire(name in events)
    fun screen(name: String) = fire(name.length <= 1024 && urlPatterns.any { glob(it, name) })

    private fun fire(match: Boolean): Boolean { if (!match || fired) return false; fired = true; return true }

    companion object {
        fun from(replay: JSONObject?): ReplayTriggers {
            val t = replay?.optJSONObject("triggers")
            // Only strings count: a number or an object in the list is ignored, as a malformed list is.
            fun list(k: String) = t?.optJSONArray(k)?.let { a -> (0 until a.length()).mapNotNull { a.opt(it) as? String } } ?: emptyList()
            return ReplayTriggers(t?.opt("on_error") == true, list("events").toSet(), list("url_patterns"))
        }
    }
}

/**
 * Port of glob() in packages/sdk-web/src/util.ts, used for url_patterns: `*` matches any run of characters (empty included), every other
 * character matches itself, and the whole name must match. A pattern longer than 200 characters never matches. It only ever backtracks
 * to the last star, so the work stays below name length × pattern length (no regex, nothing exponential).
 */
internal fun glob(p: String, s: String): Boolean {
    if (p.length > 200) return false
    var i = 0; var j = 0; var star = -1; var m = 0
    while (i < s.length) {
        if (j < p.length && p[j] == '*') { star = j++; m = i }
        else if (j < p.length && p[j] == s[i]) { i++; j++ }
        else if (star >= 0) { j = star + 1; i = ++m }
        else return false
    }
    while (j < p.length && p[j] == '*') j++
    return j == p.length
}
