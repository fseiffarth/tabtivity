package probe.shell.web

import android.app.Activity
import android.app.AlertDialog
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

/** Runs assets/web/harness.js in the desktop page and logs what it sends. */
class PageHarness(
    private val activity: Activity,
    private val origin: String,
    private val view: () -> ProbeWebView?,
    private val downloads: PageDownloads,
    private val windows: NewWindows,
) {
    private class Row(var state: String, var detail: String)

    private val main = Handler(Looper.getMainLooper())
    private val script = activity.assets.open("web/harness.js").bufferedReader().use { it.readText() }
    private var closed = false

    fun close() {
        closed = true
        main.removeCallbacksAndMessages(null)
    }

    /** `call` is an expression on `window.__probeRun`; the answer is JSON text. */
    fun evaluate(call: String, answer: (String) -> Unit = {}) {
        val page = view() ?: return answer("null")
        page.evaluateJavascript("$script\n;window.__probeRun.$call") { if (!closed) answer(it ?: "null") }
    }

    /** What the app asked for; an answer nobody asked for is dropped. */
    private var storageAsked: String? = null

    fun checkStorage(label: String) {
        storageAsked = label
        CookieManager.getInstance().flush()
        evaluate("p1(${JSONObject.quote(label)}), 0")
    }

    /* ---------- P3 ---------- */

    private val table = LinkedHashMap<String, Row>()
    private var tableOpen = false
    private var eventsBefore = 0

    fun startTable() {
        table.clear()
        tableOpen = true
        val page = view() ?: return
        val passkeys = if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            "WebView setting for passkeys: ${WebSettingsCompat.getWebAuthenticationSupport(page.settings)} (0 none, 1 app, 2 browser)"
        } else {
            "WebView has no setting for passkeys"
        }
        ProbeLog.log("P3", "table started. $passkeys")
        evaluate("p3(), 0")
    }

    /** The page went away under the tests: its panel is gone with it. */
    fun pageReplaced() {
        if (!tableOpen) return
        ProbeLog.log("P3", "the page was reloaded during the tests; the table below is partial")
        finishTable()
    }

    private fun watched(name: String) = when (name) {
        "download link" -> downloads.offered - downloads.pageMade
        "page-made file (blob download)" -> downloads.pageMade
        "new window (window.open)" -> windows.asked
        else -> 0
    }

    private fun row(name: String, state: String, detail: String) {
        if (state != "watched") {
            table[name] = Row(state, detail)
            return
        }
        val before = eventsBefore
        table[name] = Row("no answer", "waiting")
        main.postDelayed({
            val arrived = watched(name) > before
            table[name] = when {
                !arrived -> Row("refuses", "nothing reached the app in 2 s")
                name.startsWith("page-made") -> Row("refuses", "the app is asked, but gets no address it can fetch")
                else -> Row("works", "the app is asked and takes over")
            }
        }, 2000)
    }

    private fun finishTable() {
        tableOpen = false
        val lines = table.map { (name, row) -> "$name | ${row.state}${if (row.detail.isEmpty()) "" else " | ${row.detail}"}" }
        ProbeLog.log("P3", "table: api | result | detail")
        lines.forEach { ProbeLog.log("P3", "table: $it") }
        val counts = table.values.groupingBy { it.state }.eachCount().entries.joinToString(", ") { "${it.value} ${it.key}" }
        ProbeSettings.prefs.edit().putString("web.p3.result", counts).apply()
        if (!activity.isFinishing && !activity.isDestroyed) {
            AlertDialog.Builder(activity).setTitle("API table")
                .setMessage(lines.joinToString("\n\n")).setPositiveButton("Close", null).show()
        }
    }

    /* ---------- messages ---------- */

    fun onMessage(json: String) {
        if (closed) return
        val message = runCatching { JSONObject(json) }.getOrNull() ?: return
        if (message.optString("harness") != "web") return
        when (message.optString("type")) {
            "storage" -> storageAsked?.let {
                storageAsked = null
                StorageCheck.record(activity, origin, it, message, cookiePresent())
            }
            "start" -> eventsBefore = watched(message.optString("name"))
            "row" -> if (tableOpen && table.size < 60) {
                row(message.optString("name").take(80), message.optString("state").take(20), message.optString("detail").take(200))
            }
            "table" -> main.postDelayed({ if (tableOpen) finishTable() }, 2500)
        }
    }

    fun cookiePresent() = !CookieManager.getInstance().getCookie(origin).isNullOrEmpty()

    /* ---------- P2 ---------- */

    private var lastCounts = ""

    private val poll = object : Runnable {
        override fun run() {
            logCounts(onlyChanges = true)
            main.postDelayed(this, 30_000)
        }
    }

    fun startCounting() {
        main.removeCallbacks(poll)
        main.postDelayed(poll, 30_000)
    }

    fun stopCounting() = main.removeCallbacks(poll)

    fun logCounts(onlyChanges: Boolean = false) {
        val page = view() ?: return
        page.evaluateJavascript("window.__probe ? JSON.stringify(window.__probe.counts) : null") { answer ->
            if (closed) return@evaluateJavascript
            val counts = runCatching { JSONObject(JSONArray("[$answer]").getString(0)) }.getOrNull()
            if (counts == null && onlyChanges) return@evaluateJavascript
            val text = counts?.let { COUNTERS.asSequence().filter(it::has) }?.map { "$it ${counts.optInt(it)}" }?.joinToString(", ")
                ?: "not counted: the counter did not start with this page"
            if (onlyChanges && text == lastCounts) return@evaluateJavascript
            lastCounts = text
            ProbeLog.log("P2", "counts since the page loaded: $text; downloads offered ${downloads.offered}, new windows ${windows.asked}")
        }
    }
}

/** The names assets/web/start.js counts under. */
private val COUNTERS = listOf(
    "socketsOpened", "socketsClosed", "socketsClosedUncleanly", "messagesIn", "messagesOut",
    "sealedFramesLoaded", "filesChosen", "emptyFilesChosen", "penStrokes", "touches",
    "copyOk", "copyRefused", "pasteOk", "pasteRefused", "historySteps", "backSteps", "pageErrors",
)
