package probe.shell.web

import android.app.Activity
import android.os.Handler
import android.os.Looper
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

/** P4: the page's own idea of its size, with and without keyboard, both ways. */
class LayoutTest(
    private val activity: Activity,
    private val harness: PageHarness,
    private val view: () -> ProbeWebView?,
    private val padded: () -> Boolean,
    private val setPadded: (Boolean) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var running = false
    private val results = mutableListOf<String>()

    fun start() {
        if (running) return
        running = true
        results.clear()
        val wasPadded = padded()
        mode(false) { mode(true) { end(wasPadded) } }
    }

    fun close() {
        running = false
        main.removeCallbacksAndMessages(null)
    }

    private fun end(wasPadded: Boolean) {
        harness.evaluate("closeField(), 0")
        keyboard(false)
        setPadded(wasPadded)
        running = false
        ProbeSettings.prefs.edit().putString("web.p4.result", results.joinToString("\n")).apply()
    }

    private fun mode(pad: Boolean, next: () -> Unit) {
        harness.evaluate("closeField(), 0")
        keyboard(false)
        setPadded(pad)
        val name = if (pad) "padded" else "edge-to-edge"
        waitForKeyboard(false, 3000) { closed ->
            if (!closed) ProbeLog.log("P4", "$name: the keyboard did not close")
            measure(name) {
                harness.evaluate("openField(), 0")
                view()?.requestFocus()
                main.postDelayed({ keyboard(true) }, 300)
                // Long enough for the person to tap the yellow box.
                waitForKeyboard(true, 15_000) { open ->
                    if (open) {
                        measure(name, next)
                    } else {
                        ProbeLog.log("P4", "$name: no keyboard opened, not measured with keyboard")
                        results.add("$name: not measured with keyboard")
                        next()
                    }
                }
            }
        }
    }

    private fun keyboard(show: Boolean) {
        val page = view() ?: return
        val controller = WindowCompat.getInsetsController(activity.window, page)
        if (show) controller.show(WindowInsetsCompat.Type.ime()) else controller.hide(WindowInsetsCompat.Type.ime())
    }

    private fun waitForKeyboard(open: Boolean, limit: Long, done: (Boolean) -> Unit) {
        val page = view()
        val now = page != null && ViewCompat.getRootWindowInsets(page)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        // The page settles a moment after the insets say so.
        if (now == open) main.postDelayed({ done(true) }, 1200)
        else if (limit <= 0) done(false)
        else main.postDelayed({ waitForKeyboard(open, limit - 200, done) }, 200)
    }

    fun measure(name: String = if (padded()) "padded" else "edge-to-edge", next: () -> Unit = {}) {
        harness.evaluate("measure()") { answer ->
            val page = view()
            val sizes = runCatching { JSONObject(answer) }.getOrNull()
            if (page == null || sizes == null) {
                ProbeLog.log("P4", "$name: the page gave no sizes")
                next()
                return@evaluate
            }
            val density = activity.resources.displayMetrics.density
            fun dp(pixels: Int) = Math.round(pixels / density)
            val insets = ViewCompat.getRootWindowInsets(page)
            val bars = insets?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
            val safe = sizes.optJSONArray("safe")?.let { list -> (0 until minOf(list.length(), 4)).joinToString("/") { "${list.optDouble(it)}" } }
            val hidden = if (sizes.isNull("box")) "" else {
                val place = IntArray(2).also(page::getLocationInWindow)
                val free = page.rootView.height - maxOf(keyboard, bars?.bottom ?: 0) - place[1]
                val covered = Math.round(sizes.optDouble("box") - free / density).coerceAtLeast(0)
                ", bottom box covered by $covered dp${if (keyboard > 0) " (keyboard)" else " (navigation bar)"}"
            }
            val state = "$name, keyboard ${if (keyboard > 0) "open" else "closed"}"
            ProbeLog.log(
                "P4",
                "$state: innerHeight ${sizes.number("inner")}, visualViewport ${sizes.number("visual")} from ${sizes.number("visualTop")} (scale ${sizes.number("scale")}), " +
                    "100dvh ${sizes.number("dynamic")}, page's safe area top/right/bottom/left $safe$hidden | phone (dp): view height ${dp(page.height)}, " +
                    "bars and cutout ${dp(bars?.top ?: 0)}/${dp(bars?.right ?: 0)}/${dp(bars?.bottom ?: 0)}/${dp(bars?.left ?: 0)}, keyboard ${dp(keyboard)}",
            )
            results.add("$state: visible ${sizes.number("visual")} of ${sizes.number("inner")}, safe area $safe$hidden")
            next()
        }
    }
}

/** The page's own text never reaches the log, only numbers. */
private fun JSONObject.number(name: String) = if (isNull(name)) "none" else "${optDouble(name)}"
