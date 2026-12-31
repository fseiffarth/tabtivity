package probe.shell.web

import android.app.Activity
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.WebView
import org.json.JSONObject

/** P5: in which frames the bridge object exists, and which messages count. */
class BridgeScopeRun(
    private val activity: Activity,
    private val stage: ViewGroup,
    private val log: (String) -> Unit,
    private val done: (String) -> Unit,
) : BenchPages.Listener {
    private val main = Handler(Looper.getMainLooper())
    private val arrivals = mutableListOf<BenchPages.Arrival>()
    private var view: WebView? = null

    fun start() {
        val made = BenchPages.create(activity, null, this)
        view = made
        stage.addView(made, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        made.loadUrl("${BenchPages.HOME}/top.html?other=${Uri.encode(BenchPages.OTHER)}&othersite=${Uri.encode(BenchPages.OTHER_SITE)}")
        main.postDelayed({ judge(null) }, 20_000)
    }

    fun close() {
        main.removeCallbacksAndMessages(null)
        view?.let {
            stage.removeView(it)
            it.destroy()
        }
        view = null
    }

    override fun loaded(view: WebView) = Unit

    override fun stopped(view: WebView) {
        log("the page's process ended during the test")
        judge(null)
    }

    override fun arrived(view: WebView, arrival: BenchPages.Arrival) {
        if (arrival.json.optString("bench") == "summary") {
            // Only the main page's word counts, as in the real listener.
            if (arrival.mainFrame && arrival.home) judge(arrival.json.optJSONObject("frames") ?: JSONObject())
        } else {
            arrivals.add(arrival)
        }
    }

    private enum class Outcome { AS_WANTED, WRONG, NOT_MEASURED }

    private fun judge(frames: JSONObject?) {
        if (view == null) return
        val outcomes = mutableListOf<Outcome>()
        fun say(outcome: Outcome, text: String) {
            outcomes.add(outcome)
            log("${when (outcome) { Outcome.AS_WANTED -> "as wanted"; Outcome.WRONG -> "WRONG"; Outcome.NOT_MEASURED -> "not measured" }}: $text")
        }
        fun direct(frame: String) = arrivals.filter { it.json.optString("bench") == "direct" && it.json.optString("frame") == frame }

        val top = direct("top")
        when {
            top.any { it.mainFrame && it.home } -> say(Outcome.AS_WANTED, "main page of the allowed address: object present, message accepted")
            top.isNotEmpty() -> say(Outcome.WRONG, "main page: its message arrived without the main-frame mark")
            else -> say(Outcome.NOT_MEASURED, "main page: no message arrived in 20 s")
        }

        val same = direct("same")
        val sameAnswer = frames?.optJSONObject("same")
        when {
            same.any { it.mainFrame } -> say(Outcome.WRONG, "frame of the same address: its message was marked as the main frame's")
            same.isNotEmpty() -> say(Outcome.AS_WANTED, "frame of the same address: object present, message rejected by the main-frame check")
            sameAnswer?.optBoolean("has") == false -> say(Outcome.NOT_MEASURED, "frame of the same address: it has no object, so there was no message to reject")
            else -> say(Outcome.NOT_MEASURED, "frame of the same address: no message arrived")
        }

        listOf(
            "other" to "frame of another address, same site",
            "othersite" to "frame of another address, another site",
            "sealed" to "sealed frame, as the pdf frame",
            "srcdoc" to "sealed frame with its text inline",
        ).forEach { (id, name) ->
            val answer = frames?.optJSONObject(id)
            val origin = answer?.optString("origin")
            when {
                direct(id).isNotEmpty() || answer?.optBoolean("has") == true -> say(Outcome.WRONG, "$name: the object is there (origin $origin)")
                answer == null -> say(Outcome.NOT_MEASURED, "$name: it did not answer")
                (id == "sealed" || id == "srcdoc") && origin != "null" -> say(Outcome.NOT_MEASURED, "$name: it was not sealed (origin $origin)")
                else -> say(Outcome.AS_WANTED, "$name: object absent (origin $origin)")
            }
            if (answer != null && answer.optString("reach") == "reached") say(Outcome.WRONG, "$name: it reached the main page's object")
        }

        val borrowed = arrivals.filter { it.json.optString("bench") == "through-top" && it.json.optString("frame") == "same" }
        if (borrowed.isNotEmpty()) {
            log(
                "for information: a frame of the same address called the main page's own object; that message " +
                    if (borrowed.any { it.mainFrame }) "counts as the main frame's, so the check does not stop it" else "was not marked as the main frame's",
            )
        }

        val wrong = outcomes.count { it == Outcome.WRONG }
        val missing = outcomes.count { it == Outcome.NOT_MEASURED }
        close()
        val through = when {
            borrowed.isEmpty() -> "not measured whether a same-address frame can use the main page's object"
            borrowed.any { it.mainFrame } -> "a same-address frame CAN use the main page's object"
            else -> "a same-address frame's use of the main page's object is recognised"
        }
        done("${outcomes.count { it == Outcome.AS_WANTED }} as wanted, $wrong wrong, $missing not measured; $through")
    }
}
