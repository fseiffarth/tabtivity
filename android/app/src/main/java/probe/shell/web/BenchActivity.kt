package probe.shell.web

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Window
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewFeature
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

/** P5 and P12: local pages, no network, no person needed. */
class BenchActivity : Activity() {
    companion object {
        private const val PROBE = "probe"

        fun open(from: Activity, probe: String) =
            from.startActivity(Intent(from, BenchActivity::class.java).putExtra(PROBE, probe))
    }

    private lateinit var stage: LinearLayout
    private lateinit var lines: TextView
    private lateinit var again: Button
    private lateinit var probe: String
    private var stop: (() -> Unit)? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        probe = if (intent.getStringExtra(PROBE) == "P12") "P12" else "P5"
        stage = LinearLayout(this)
        lines = TextView(this).apply {
            textSize = 15f
            setTextIsSelectable(true)
        }
        again = Button(this).apply {
            text = "Run again"
            isAllCaps = false
            setOnClickListener { run() }
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
            addView(stage, LinearLayout.LayoutParams(MATCH_PARENT, dp(110)))
            addView(again, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
            addView(lines)
        }
        val scroll = ScrollView(this).apply { addView(column) }
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(scroll)
        run()
    }

    override fun onDestroy() {
        val unfinished = stop
        stop = null
        if (unfinished != null) {
            ProbeLog.log(probe, "stopped before the end (screen turned or closed)")
            unfinished()
        }
        super.onDestroy()
    }

    private fun run() {
        lines.text = ""
        again.visibility = View.GONE
        say("running, up to 30 seconds")
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            finished("not measured: this WebView has no message listener (WEB_MESSAGE_LISTENER)")
        } else if (probe == "P5") {
            val test = BridgeScopeRun(this, stage, ::say, ::finished)
            stop = test::close
            begin(test::start)
        } else if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            finished("not measured: this WebView has no profiles (MULTI_PROFILE missing)")
        } else {
            val test = ProfileRun(this, stage, ::say, ::finished)
            stop = test::close
            begin(test::start)
        }
    }

    private fun begin(start: () -> Unit) {
        try {
            start()
        } catch (error: RuntimeException) {
            stop?.invoke()
            finished("not measured: $error")
        }
    }

    private fun finished(result: String) {
        stop = null
        ProbeSettings.prefs.edit().putString("web.${probe.lowercase()}.result", result).apply()
        say("result: $result")
        again.visibility = View.VISIBLE
    }

    private fun say(text: String) {
        ProbeLog.log(probe, text)
        lines.append("$text\n\n")
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
