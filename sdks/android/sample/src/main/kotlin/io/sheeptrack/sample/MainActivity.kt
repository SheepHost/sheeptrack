package io.sheeptrack.sample

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import io.sheeptrack.SheepTrack

/** Login form: the email field and the password field must appear as black boxes in the replay. */
class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (16 * resources.displayMetrics.density).toInt()
        val account = TextView(this).apply { text = "Account no. 4242 4242 4242 4242" }.also { SheepTrack.mask(it) } // marked view
        val email = EditText(this).apply { hint = "Email"; inputType = InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS }
        val password = EditText(this).apply { hint = "Password"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD }
        val login = Button(this).apply { text = "Log in"; setOnClickListener { SheepTrack.track("login_clicked") } }
        val consent = Button(this).apply { text = "Manage my cookies"; setOnClickListener { SheepTrack.consent.show(this@MainActivity) } }
        val crash = Button(this).apply { text = "Crash"; setOnClickListener { error("sample crash") } }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(pad, pad, pad, pad)
            listOf(TextView(context).apply { text = "SheepTrack sample"; textSize = 22f }, account, email, password, login, consent, crash)
                .forEach { addView(it, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) }
        })
        if (!SheepTrack.consent.isValid) SheepTrack.consent.show(this)
    }
}
