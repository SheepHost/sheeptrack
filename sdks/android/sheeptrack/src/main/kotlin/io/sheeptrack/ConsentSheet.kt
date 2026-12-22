package io.sheeptrack

import android.app.Activity
import android.app.Application
import android.app.Dialog
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import org.json.JSONObject
import java.util.Locale

/** Native consent bottom sheet (FR-CMP-11, FR-RPK-06): plain Dialog, three equal buttons, silence = refusal. */
internal object ConsentSheet {
    private val EN = mapOf("title" to "Your privacy", "body" to "We measure audience and, with your agreement, record sessions to improve the app.",
        "accept_all" to "Accept all", "reject_all" to "Reject all", "customize" to "Customize", "save" to "Save my choices")
    private val LABELS = mapOf("necessary" to "Strictly necessary", "analytics" to "Audience measurement", "replay" to "Session replay",
        "personalization" to "Personalization", "marketing" to "Marketing")

    /** The sheet on screen, if any (main thread only). A second show() for the same activity is a no-op, one for another activity replaces it. */
    private var current: Dialog? = null
    private var currentActivity: Activity? = null

    /** The device's exact language (pt-BR), else its base one (pt), else another region of it (pt-PT), else English. */
    internal fun textsKey(keys: List<String>, locale: Locale): String? {
        val tag = locale.toLanguageTag()
        val base = tag.substringBefore('-')
        return keys.firstOrNull { it.equals(tag, true) } ?: keys.firstOrNull { it.equals("${base}-${locale.country}", true) }
            ?: keys.firstOrNull { it.equals(base, true) } ?: keys.firstOrNull { it.substringBefore('-').equals(base, true) }
            ?: keys.firstOrNull { it == "en" }
    }

    fun show(activity: Activity, c: Client) {
        if (activity.isFinishing || activity.isDestroyed) return // a Dialog on a dying window throws BadTokenException
        if (current?.isShowing == true) { if (currentActivity === activity) return; current?.dismiss() }
        val cfg = c.config
        val texts = cfg?.texts
        val keys = texts?.keys()?.asSequence()?.toList().orEmpty()
        val t: JSONObject? = (textsKey(keys, Locale.getDefault()) ?: keys.firstOrNull())?.let { texts?.optJSONObject(it) }
        fun tx(k: String) = t?.optString(k)?.takeIf { it.isNotEmpty() } ?: EN.getValue(k)
        val style = cfg?.style
        fun color(k: String, d: String) = runCatching { Color.parseColor(style?.optString(k)?.takeIf { it.isNotEmpty() } ?: d) }.getOrDefault(Color.parseColor(d))
        val primary = color("primary", "#004D40"); val bg = color("background", "#FFFFFF"); val fg = color("text", "#263238")
        val dp = activity.resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()

        val cats = (cfg?.categories ?: CATEGORIES.map { it to (it == "necessary") })
        val switches = HashMap<String, Switch>()
        val details = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        for ((key, required) in cats) {
            val info = t?.optJSONObject("categories")?.optJSONObject(key)
            val sw = Switch(activity).apply {
                text = (info?.optString("label")?.takeIf { it.isNotEmpty() } ?: LABELS[key] ?: key) + (info?.optString("description")?.takeIf { it.isNotEmpty() }?.let { "\n$it" } ?: "")
                setTextColor(fg); isChecked = required || key == "necessary"; isEnabled = !(required || key == "necessary")
                minimumHeight = px(48)
            }
            switches[key] = sw; details.addView(sw)
        }

        fun button(label: String, onClick: () -> Unit) = Button(activity).apply {
            text = label; isAllCaps = false; setTextColor(Color.WHITE); minHeight = px(48)
            background = GradientDrawable().apply { setColor(primary); cornerRadius = px(12).toFloat() }
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(8) }
        }

        val dialog = Dialog(activity)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.setCancelable(false) // continuing to browse is not consent
        fun finish(choices: Map<String, Boolean>, refuseExempt: Boolean = false) { c.applyChoice(choices, "sheet", refuseExempt); dialog.dismiss() }

        val saveBtn = button(tx("save")) { finish(switches.mapValues { it.value.isChecked }) }.apply { visibility = View.GONE }
        val customizeBtn = button(tx("customize")) {}
        customizeBtn.setOnClickListener { details.visibility = View.VISIBLE; saveBtn.visibility = View.VISIBLE; customizeBtn.visibility = View.GONE }

        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL; setPadding(px(20), px(20), px(20), px(20))
            background = GradientDrawable().apply { setColor(bg); cornerRadii = floatArrayOf(px(20).toFloat(), px(20).toFloat(), px(20).toFloat(), px(20).toFloat(), 0f, 0f, 0f, 0f) }
            addView(TextView(activity).apply { text = tx("title"); textSize = 20f; setTextColor(fg); setTypeface(typeface, android.graphics.Typeface.BOLD) })
            addView(TextView(activity).apply { text = tx("body"); setTextColor(fg); setPadding(0, px(8), 0, px(8)) })
            addView(details)
            addView(button(tx("accept_all")) { finish(switches.mapValues { true }) })
            addView(button(tx("reject_all")) { finish(emptyMap()) })
            addView(customizeBtn); addView(saveBtn)
            // Exempt measurement on: it goes on after "Reject all", so the visitor gets their own way to refuse it (smaller, after the equal buttons).
            val refuse = t?.optString("refuse_measurement")?.takeIf { it.isNotEmpty() }
            if (cfg?.exemptAnalytics == true && refuse != null) addView(TextView(activity).apply {
                text = refuse; setTextColor(fg); paintFlags = paintFlags or android.graphics.Paint.UNDERLINE_TEXT_FLAG
                minHeight = px(48); gravity = Gravity.CENTER_VERTICAL; isClickable = true; isFocusable = true
                contentDescription = refuse; setOnClickListener { finish(emptyMap(), refuseExempt = true) }
            })
        }
        dialog.setContentView(ScrollView(activity).apply { addView(root) })
        dialog.window?.apply {
            setBackgroundDrawable(null); setGravity(Gravity.BOTTOM)
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        // The Dialog is not cancelable, so nothing else would ever close it: dismiss it when its activity is destroyed
        // (rotation, process-death restore, finish()), otherwise the window leaks with the dead activity.
        val app: Application = activity.application
        val lifecycle = object : Application.ActivityLifecycleCallbacks {
            override fun onActivityDestroyed(a: Activity) { if (a === activity && dialog.isShowing) dialog.dismiss() }
            override fun onActivityCreated(a: Activity, b: Bundle?) { /* not needed */ }
            override fun onActivityStarted(a: Activity) { /* not needed */ }
            override fun onActivityResumed(a: Activity) { /* not needed */ }
            override fun onActivityPaused(a: Activity) { /* not needed */ }
            override fun onActivityStopped(a: Activity) { /* not needed */ }
            override fun onActivitySaveInstanceState(a: Activity, b: Bundle) { /* not needed */ }
        }
        dialog.setOnDismissListener {
            app.unregisterActivityLifecycleCallbacks(lifecycle)
            if (current === dialog) { current = null; currentActivity = null }
        }
        current = dialog; currentActivity = activity
        // Register the callback only AFTER a successful show(): if show() throws (BadTokenException, ...) a callback registered
        // earlier would stay in the Application for good and keep the Activity in memory. Everything runs on the main thread,
        // so the activity cannot be destroyed between show() and the registration.
        try { dialog.show() } catch (t: Throwable) { current = null; currentActivity = null; throw t }
        app.registerActivityLifecycleCallbacks(lifecycle)
    }
}
