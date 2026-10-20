package io.sheeptrack

import org.json.JSONObject

/** config.replay.triggers: when set, replay starts only after one fires (instead of sample_rate). Reset per session. */
internal class ReplayTriggers(private val onError: Boolean, private val events: Set<String>, private val urlPatterns: List<Regex>) {
    @Volatile private var fired = false
    val any get() = onError || events.isNotEmpty() || urlPatterns.isNotEmpty()
    fun allows() = !any || fired
    fun reset() { fired = false }

    /** screen() may be slow on pathological regexes: call it off the main thread. Each returns true when this call fired the trigger for the first time. */
    fun error() = fire(onError)
    fun event(name: String) = fire(name in events)
    fun screen(name: String) = fire(name.length <= 1024 && urlPatterns.any { runCatching { it.containsMatchIn(name) }.getOrDefault(false) })

    private fun fire(match: Boolean): Boolean { if (!match || fired) return false; fired = true; return true }

    companion object {
        fun from(replay: JSONObject?): ReplayTriggers {
            val t = replay?.optJSONObject("triggers")
            fun list(k: String) = t?.optJSONArray(k)?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
            return ReplayTriggers(t?.optBoolean("on_error") == true, list("events").toSet(), list("url_patterns").mapNotNull { runCatching { Regex(it) }.getOrNull() }) // invalid ones are ignored
        }
    }
}
