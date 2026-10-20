package io.sheeptrack

import java.net.HttpURLConnection
import java.net.URL

internal class HttpResult(val code: Int, val body: String, val retryAfterSec: Long)

/** Minimal HttpURLConnection client. code 0 = network failure. Always called off the main thread. */
internal class Transport(private val host: String, private val appId: String, private val key: String) {
    private fun url(path: String) = URL(host.trimEnd('/') + path + (if ('?' in path) "&" else "?") + "key=" + java.net.URLEncoder.encode(key, "UTF-8"))

    fun post(path: String, body: ByteArray): HttpResult = call(path, "POST", body)
    fun get(path: String): HttpResult = call(path, "GET", null)

    private fun call(path: String, method: String, body: ByteArray?): HttpResult = try {
        val c = url(path).openConnection() as HttpURLConnection
        try {
            c.requestMethod = method; c.connectTimeout = 10_000; c.readTimeout = 15_000
            c.setRequestProperty("X-App-Id", appId)
            if (body != null) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "text/plain") // no CORS preflight on web; the server sniffs gzip magic bytes
                c.setFixedLengthStreamingMode(body.size)
                c.outputStream.use { it.write(body) }
            }
            val code = c.responseCode
            val stream = if (code in 200..299) c.inputStream else c.errorStream
            HttpResult(code, stream?.bufferedReader()?.use { it.readText() } ?: "", c.getHeaderField("Retry-After")?.toLongOrNull() ?: 0)
        } finally { c.disconnect() }
    } catch (e: Exception) { HttpResult(0, "", 0) }
}

/** Cleartext hosts are only for debuggable builds (analytics must not travel unencrypted in production). */
internal fun hostAllowed(host: String, debuggable: Boolean) =
    host.startsWith("https://", ignoreCase = true) || (debuggable && host.startsWith("http://", ignoreCase = true))
