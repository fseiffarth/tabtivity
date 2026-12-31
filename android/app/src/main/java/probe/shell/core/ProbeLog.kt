package probe.shell.core

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.File
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/**
 * The one log every probe writes to: a file, so a 12 h run survives the
 * process being killed. Callable from any thread. Never pass a pairing code,
 * cookie, token or page content; [redact] is a safety net, not a licence.
 */
object ProbeLog {
    private const val MAX_BYTES = 4L * 1024 * 1024
    private val stamp = DateTimeFormatter.ofPattern("MM-dd HH:mm:ss.SSS")
    private val main by lazy { Handler(Looper.getMainLooper()) }
    private val listeners = mutableListOf<(String) -> Unit>()
    private lateinit var file: File

    /** Hosts to hide wherever they turn up: the saved addresses'. */
    var privateHosts: () -> List<String> = { emptyList() }

    fun init(context: Context) {
        file = File(context.filesDir, "probe.log")
    }

    /** `probe` is the probe's id ("P6") or "app". One event per call. */
    fun log(probe: String, message: String) {
        val line = "${LocalDateTime.now().format(stamp)} $probe ${oneLine(redact(message))}"
        Log.i("probe", line)
        synchronized(this) {
            if (file.length() > MAX_BYTES) file.renameTo(File(file.parentFile, "probe.old.log"))
            file.appendText(line + "\n")
        }
        main.post { listeners.toList().forEach { it(line) } }
    }

    /** Main thread only. Returns the call that removes the listener. */
    fun listen(listener: (String) -> Unit): () -> Unit {
        listeners.add(listener)
        return { listeners.remove(listener) }
    }

    fun lines(probe: String? = null): List<String> = synchronized(this) {
        listOf(File(file.parentFile, "probe.old.log"), file)
            .filter { it.exists() }
            .flatMap { it.readLines() }
            .filter { probe == null || probeOf(it) == probe }
    }

    fun clear() = synchronized(this) {
        File(file.parentFile, "probe.old.log").delete()
        file.delete()
        Unit
    }

    /** Lines are "MM-dd HH:mm:ss.SSS P6 text". */
    fun probeOf(line: String): String? = line.split(' ', limit = 4).getOrNull(2)

    /** Part of what is logged comes from the page: it must not add lines of its own. */
    fun oneLine(text: String): String {
        val flat = text.replace(Regex("[\\p{Cntrl}\\p{Cf}\\u2028\\u2029]"), " ")
        return if (flat.length <= MAX_LINE) flat else flat.take(MAX_LINE) + " …cut"
    }

    private const val MAX_LINE = 6000

    private val secrets = listOf(
        Regex("(?i)(\\b(?:cookie|set-cookie|authorization)\\s*:\\s*).+"),
        Regex("(?i)((?<![a-z])(?:pair|code|token|ticket|secret|password)[\"']?(?:=|%3D|:\\s*[\"']))[^&#\\s\"',;}]+"),
        Regex("(?i)([#?&]key=)[^&#\\s]+"),
        Regex("(?i)(%(?:23|26|3F)(?:pair|code|token|ticket|key)(?:=|%3D))[^&#\\s\"']+"),
        Regex("(?i)(bearer\\s+)\\S+"),
        Regex("(?i)(__Host-[\\w-]+=)[^;\\s]+"),
    )
    /** 100.64.0.0/10 and the tailnet's own IPv6 range. */ // privacy-check: ok
    private val tailnetAddress = Regex(
        "(?i)\\b100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d{1,3}\\.\\d{1,3}\\b|\\bfd7a:115c:a1e0:[0-9a-f:]*",
    )
    private val tailnetHost = Regex("(?i)\\b[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.ts\\.net\\b")

    /** Removes pairing codes, tokens, cookies and the desktop's names and addresses. */
    fun redact(text: String): String {
        val masked = secrets.fold(text) { rest, pattern -> pattern.replace(rest) { it.groupValues[1] + "[hidden]" } }
        val named = tailnetAddress.replace(tailnetHost.replace(masked, "[desktop]"), "[desktop]")
        return privateHosts().fold(named) { rest, host ->
            Regex("(?i)(?<![\\w-])${Regex.escape(host)}(?![\\w-])").replace(rest, "[desktop]")
        }
    }
}
