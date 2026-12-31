package probe.shell.web

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.LinearLayout
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

/** The probe's own WebView profiles, by name, until each is deleted. */
@SuppressLint("RequiresFeature")
object TestProfiles {
    private const val KEY = "web.p12.profiles"
    private var swept = false

    fun names(): Set<String> = ProbeSettings.prefs.getStringSet(KEY, emptySet()).orEmpty().toSet()

    private fun keep(names: Set<String>) = ProbeSettings.prefs.edit().putStringSet(KEY, names).apply()

    fun remember(name: String) = keep(names() + name)

    /** A profile this process has loaded cannot be deleted; those stay listed. */
    fun deleteAll(log: (String) -> Unit) {
        val listed = names()
        if (listed.isEmpty() || !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return
        val store = ProfileStore.getInstance()
        val left = listed.filter { name ->
            try {
                store.deleteProfile(name)
                false
            } catch (_: IllegalStateException) {
                true
            }
        }.toSet()
        keep(left)
        log("test profiles deleted: ${listed.size - left.size}" + if (left.isEmpty()) "" else "; ${left.size} in use, deleted at the app's next start")
    }

    /** Once per process, before anything can load one of them. */
    fun sweepLastRun() {
        if (swept) return
        swept = true
        if (names().isEmpty()) return
        Handler(Looper.getMainLooper()).post { deleteAll { ProbeLog.log("P12", "at start: $it") } }
    }
}

/** P12: the same address in two profiles, each with its own marker. */
@SuppressLint("RequiresFeature")
class ProfileRun(
    private val activity: Activity,
    private val stage: LinearLayout,
    private val log: (String) -> Unit,
    private val done: (String) -> Unit,
) : BenchPages.Listener {
    private val main = Handler(Looper.getMainLooper())
    private val views = mutableListOf<WebView>()
    private val profiles = mutableListOf<String>()
    private val ready = mutableSetOf<WebView>()
    private val answers = mutableMapOf<Int, (Map<String, String>) -> Unit>()
    private var calls = 0
    private var closed = false

    fun start() {
        val run = System.currentTimeMillis()
        listOf("a", "b").forEach { side ->
            val name = "probe-$run-$side"
            TestProfiles.remember(name)
            profiles.add(name)
            val view = BenchPages.create(activity, name, this)
            views.add(view)
            stage.addView(view, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
        }
        views.forEach { it.loadUrl("${BenchPages.HOME}/store.html") }
        // Every step answers or the run ends here.
        main.postDelayed({ end("not measured: a step gave no answer in 30 s") }, 30_000)
    }

    fun close() {
        if (closed) return
        closed = true
        main.removeCallbacksAndMessages(null)
        views.forEach {
            stage.removeView(it)
            it.destroy()
        }
        val store = ProfileStore.getInstance()
        profiles.mapNotNull { store.getProfile(it) }.forEach {
            it.cookieManager.removeAllCookies(null)
            it.webStorage.deleteAllData()
        }
        TestProfiles.deleteAll(log)
    }

    override fun stopped(view: WebView) = end("not measured: the page's process ended")

    override fun loaded(view: WebView) {
        if (!closed && ready.add(view) && ready.size == 2) compare()
    }

    override fun arrived(view: WebView, arrival: BenchPages.Arrival) {
        if (closed || !arrival.mainFrame || !arrival.home || arrival.json.optString("bench") != "store") return
        val answer = answers.remove(arrival.json.optInt("call")) ?: return
        val values = arrival.json.optJSONObject("values") ?: JSONObject()
        answer(values.keys().asSequence().associateWith { values.optString(it) })
    }

    private fun ask(view: WebView, action: String, mark: String, answer: (Map<String, String>) -> Unit) {
        calls += 1
        answers[calls] = answer
        view.evaluateJavascript("window.benchStore($calls, '$action', '$mark'), 0", null)
    }

    private fun compare() {
        val (first, second) = views
        ask(first, "write", "first") { written ->
            ask(first, "read", "") { own ->
                ask(second, "read", "") { seen ->
                    ask(second, "write", "second") {
                        ask(second, "read", "") { other ->
                            ask(first, "read", "") { again -> judge(written, own, seen, other, again) }
                        }
                    }
                }
            }
        }
    }

    private fun judge(
        written: Map<String, String>,
        own: Map<String, String>,
        seen: Map<String, String>,
        other: Map<String, String>,
        again: Map<String, String>,
    ) {
        var apart = 0
        var shared = 0
        var unknown = 0
        written.keys.forEach { kind ->
            when {
                // Both sides must work alone, or "not seen" says nothing.
                own[kind] != "first" || other[kind] != "second" || seen[kind]?.startsWith("error") != false -> {
                    unknown += 1
                    log("$kind: not measured, it did not keep its own value (${written[kind]}, ${own[kind]}, ${seen[kind]}, ${other[kind]})")
                }
                seen[kind]!!.isEmpty() && again[kind] == "first" -> {
                    apart += 1
                    log("$kind: kept apart")
                }
                else -> {
                    shared += 1
                    log("$kind: SHARED. The second profile read \"${seen[kind]}\", the first then read \"${again[kind]}\"")
                }
            }
        }
        end("$apart kept apart, $shared shared, $unknown not measured")
    }

    private fun end(result: String) {
        if (closed) return
        close()
        done(result)
    }
}
