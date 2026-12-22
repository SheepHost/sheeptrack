package io.sheeptrack

import android.app.Application
import com.sun.net.httpserver.HttpServer
import org.json.JSONObject
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.zip.GZIPInputStream

/** The Application of a unit test: only what the SDK reads from it. The SDK state lives in the no-backup folder, `files/nobackup`. */
class FakeApp(private val files: File) : Application() {
    override fun getFilesDir(): File = files
    override fun getNoBackupFilesDir(): File = File(files, "nobackup")
    override fun getPackageName(): String = "io.sheeptrack.test"
}

/** A device that is always online and has no context: the network of the machine running the tests is the only thing the SDK reaches. */
internal class FakeDevice(app: Application) : Device(app) {
    @Volatile var online = true
    override fun online() = online
    override fun unmetered() = true
    override fun context(): Map<String, Any?> = emptyMap()
    override fun onNetworkAvailable(cb: () -> Unit) {}
    override val debuggable get() = false
}

class Req(val path: String, val query: String?, val body: String) { val json: JSONObject? get() = runCatching { JSONObject(body) }.getOrNull() }

/** A local backend that records what the SDK sends, answers the status the test asks for, and can hold the config back. */
class FakeBackend {
    val requests = CopyOnWriteArrayList<Req>()
    /** every path hit, config and flag reads included (requests keeps only what the SDK sends) */
    val hits = CopyOnWriteArrayList<String>()
    /** status by path prefix; the first prefix that matches wins, 202 otherwise */
    @Volatile var statuses: Map<String, Int> = emptyMap()
    @Volatile var retryAfter: String? = null
    @Volatile var config: JSONObject = ClientHarness.config()
    @Volatile var configGate: java.util.concurrent.CountDownLatch? = null
    @Volatile var flagDefs: String = """{"flags":[]}"""
    private val server: HttpServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { ex ->
            val raw = ex.requestBody.readBytes()
            val bytes = if (raw.size > 2 && raw[0] == 0x1f.toByte() && raw[1] == 0x8b.toByte()) GZIPInputStream(ByteArrayInputStream(raw)).readBytes() else raw
            val path = ex.requestURI.path; hits += path
            val (code, out) = when {
                path == "/i/v1/config" -> { configGate?.await(10, java.util.concurrent.TimeUnit.SECONDS); (statuses["/i/v1/config"] ?: 200) to config.toString() }
                path == "/i/v1/flags/definitions" -> 200 to flagDefs
                path == "/i/v1/flags" -> 200 to """{"flags":{}}"""
                else -> { requests += Req(path, ex.requestURI.query, String(bytes)); (statuses.entries.firstOrNull { path.startsWith(it.key) }?.value ?: 202) to "{}" }
            }
            retryAfter?.let { ex.responseHeaders.add("Retry-After", it) }
            ex.sendResponseHeaders(code, if (out.isEmpty()) -1 else out.length.toLong())
            if (out.isNotEmpty()) ex.responseBody.use { it.write(out.toByteArray()) } else ex.close()
        }
        start()
    }
    val host get() = "http://127.0.0.1:${server.address.port}"
    fun stop() = server.stop(0)
    fun events(): List<JSONObject> = requests.filter { it.path == "/i/v1/events" }.flatMap { r -> r.json!!.getJSONArray("batch").let { a -> (0 until a.length()).map { a.getJSONObject(it) } } }
    fun count(path: String) = requests.count { it.path == path }
    fun hitCount(path: String) = hits.count { it == path }
}

object ClientHarness {
    fun config(exempt: Boolean = false, enabled: Boolean = true, version: Int = 1, events: Double = 1.0, sessions: Double = 1.0, required: Set<String> = setOf("necessary")): JSONObject = JSONObject(
        """{"project_id":"p","environment_default":"prod","sampling":{"events":$events,"sessions":$sessions},"replay":{"enabled":false,"sample_rate":1,"mask":{}},
        "consent":{"enabled":$enabled,"version":$version,"exempt_analytics":$exempt,"validity_days":180,
        "categories":[${CATEGORIES.joinToString(",") { """{"key":"$it","required":${it in required}}""" }}],"texts":{},"style":{}},"flags_etag":"e"}""",
    )
}

/** One SDK instance on a throw-away directory, talking to a [FakeBackend]. */
internal class Sdk(tmp: TemporaryFolder, val backend: FakeBackend, config: JSONObject? = backend.config, seed: (File) -> Unit = {}, opts: (String) -> Options = { Options(host = it, environment = "dev", flushAt = 10_000, flushIntervalMs = 3_600_000) }) {
    val files: File = tmp.newFolder()
    val dir = File(files, "nobackup/sheeptrack").also { it.mkdirs() }
    init {
        if (config != null) { backend.config = config; File(dir, "config.json").writeText(config.toString()) } // what the backend serves is what is cached
        seed(dir)
    }
    val device = FakeDevice(FakeApp(files))
    val client = Client(FakeApp(files), "pk", opts(backend.host), device).also { it.awaitLoaded(30_000) } // what the public API does before any call
    fun idle() = client.idle()
    /** emit, flush and wait: what the host app's call does by the end of the batch interval. */
    fun send(event: String, props: Map<String, Any?>? = null) { client.emit(event, props); client.flush(); idle() }
    val queueDir = File(dir, "queue")
    fun queued(): List<String> = queueDir.listFiles { f -> f.name.endsWith(".req") }.orEmpty().sortedBy { it.name }.map { f -> f.readBytes().let { b -> String(b, 0, b.indexOf('\n'.code.toByte())) } }
}

/** Writes the choice a previous run stored (valid now unless `ts` says otherwise). */
fun seedConsent(dir: File, cats: Map<String, Boolean>, version: Int = 1, ts: Long = System.currentTimeMillis(), id: String = "stored-consent") {
    File(dir, "consent.json").writeText(JSONObject().put("id", id).put("version", version).put("ts", ts).put("categories", JSONObject(CATEGORIES.associateWith { it == "necessary" || cats[it] == true })).toString())
}
