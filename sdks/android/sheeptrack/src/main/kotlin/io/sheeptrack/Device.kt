package io.sheeptrack

import android.app.Application
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import java.util.Locale

/** Device/app context (FR-RPK-02). Static part computed once, network/orientation read per event. */
internal open class Device(private val app: Application) {
    private val cm = app.getSystemService(ConnectivityManager::class.java)
    val appVersion: String
    val appBuild: String

    init {
        val pi = runCatching { app.packageManager.getPackageInfo(app.packageName, 0) }.getOrNull()
        appVersion = pi?.versionName ?: ""
        @Suppress("DEPRECATION")
        appBuild = (if (pi == null) 0 else if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else pi.versionCode.toLong()).toString()
    }

    open val debuggable get() = app.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0

    private fun caps(): NetworkCapabilities? = runCatching { cm.getNetworkCapabilities(cm.activeNetwork) }.getOrNull()

    open fun network(): String = caps().let {
        when {
            it == null -> "none"
            it.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            it.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            it.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            else -> "other"
        }
    }

    open fun online() = caps()?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    open fun unmetered() = caps()?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true

    fun orientation() = if (app.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) "landscape" else "portrait"

    open fun context(): Map<String, Any?> {
        val dm = app.resources.displayMetrics
        return mapOf(
            "platform" to "android", "os" to "Android", "os_version" to Build.VERSION.RELEASE,
            "device_model" to "${Build.MANUFACTURER} ${Build.MODEL}", "app_version" to appVersion, "app_build" to appBuild,
            "lang" to Locale.getDefault().toLanguageTag(), "network" to network(), "orientation" to orientation(),
            "viewport_w" to dm.widthPixels, "viewport_h" to dm.heightPixels,
        )
    }

    /** Properties flag rules can target (SEC-16: nothing sensitive). */
    open fun flagProps(traits: Map<String, Any?>): Map<String, Any?> = traits + mapOf(
        "\$platform" to "android", "app_version" to appVersion, "os_version" to Build.VERSION.RELEASE,
        "device_model" to Build.MODEL, "country" to Locale.getDefault().country, "lang" to Locale.getDefault().language,
    )

    open fun onNetworkAvailable(cb: () -> Unit) {
        runCatching {
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = cb()
            })
        } // SecurityException when ACCESS_NETWORK_STATE is stripped: flush then relies on the timer/background only
    }
}
