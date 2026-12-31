package probe.shell.background

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.widget.Toast
import org.json.JSONException
import org.json.JSONObject
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings
import probe.shell.web.ProbeWebView
import probe.shell.web.WebActivity
import probe.shell.web.WebSession

/**
 * P7: arms while the page is open, starts counting when its Activity stops,
 * and reports after 30 minutes or at the first thing that ends it earlier.
 * Main thread only.
 */
// The view and the Activity are let go in cleanUp(), when the test ends.
@SuppressLint("StaticFieldLeak")
object PageWatch : Application.ActivityLifecycleCallbacks {
    private const val WATCH_MS = 30 * 60_000L
    private const val ARMED_TICK_MS = 3_000L
    private const val WATCH_TICK_MS = 30_000L
    private const val LAST_WORD_MS = 10_000L

    private enum class State { IDLE, ARMED, WATCHING, ENDING }

    private val main = Handler(Looper.getMainLooper())
    private val prefs get() = ProbeSettings.prefs
    private lateinit var app: Application
    private var state = State.IDLE
    private var run = PageRun(keepVisible = false, cpuAwake = false)
    private var id = ""
    private var origin = ""
    private var page: Activity? = null
    private var view: ProbeWebView? = null
    private var ready = false
    private var since = 0L
    private var sleptAtStart = 0L
    private var micWasRunning = false
    private var wakeLock: PowerManager.WakeLock? = null
    private var stopListening: (() -> Unit)? = null

    var cpuAwake: Boolean
        get() = prefs.getBoolean("p7.cpuAwake", false)
        set(value) = prefs.edit().putBoolean("p7.cpuAwake", value).apply()

    fun status(): String {
        val lines = mutableListOf("Next test: ${if (cpuAwake) "processor kept awake" else "no wake lock"}")
        val open = prefs.getString("p7.open", null)
        when {
            state == State.ARMED -> lines.add(if (ready) "Ready: turn the screen off now" else "Waiting for the page")
            state != State.IDLE -> lines.add("Watching for ${span(watched())}")
            open != null -> lines.add("UNFINISHED, the app died during: $open")
        }
        for (key in listOf("p7.off", "p7.on")) prefs.getString(key, null)?.let(lines::add)
        return lines.joinToString("\n")
    }

    fun start(activity: Activity, keepVisible: Boolean) {
        if (state != State.IDLE) return say(activity, "A test is already running")
        origin = ProbeSettings.origin ?: return say(activity, "Enter the desktop address first")
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 7)
            return say(activity, "Allow the microphone, then tap again. No question? Allow it in Android's app settings.")
        }
        prefs.getString("p7.open", null)?.let {
            ProbeLog.log("P7", "UNFINISHED, the app died during: $it (last exit: ${StreamRun.lastExit(activity)})")
        }
        app = activity.application
        run = PageRun(keepVisible, cpuAwake)
        id = SystemClock.elapsedRealtime().toString(36)
        page = null
        view = null
        ready = false
        state = State.ARMED
        micWasRunning = MicService.running
        MicService.start(activity, "Page test (P7)")
        app.registerActivityLifecycleCallbacks(this)
        stopListening = WebSession.listen(::fromPage)
        main.postDelayed(tick, ARMED_TICK_MS)
        ProbeLog.log("P7", "started: ${run.title()}")
        activity.startActivity(Intent(activity, WebActivity::class.java))
    }

    fun stop(activity: Activity) {
        when (state) {
            State.IDLE -> say(activity, "No test is running")
            State.ARMED -> cancel("stopped by you before the page was hidden")
            else -> finish("stopped by you")
        }
    }

    private fun watched() = if (since == 0L) 0 else SystemClock.elapsedRealtime() - since

    private fun slept() = SystemClock.elapsedRealtime() - SystemClock.uptimeMillis()

    private val tick = object : Runnable {
        override fun run() {
            when (state) {
                State.ARMED -> {
                    arm()
                    main.postDelayed(this, ARMED_TICK_MS)
                }
                State.WATCHING -> {
                    check()
                    if (state == State.WATCHING) main.postDelayed(this, WATCH_TICK_MS)
                }
                else -> Unit
            }
        }
    }

    /** Puts the script in while the page is on screen, again after a reload or sign-in. */
    private fun arm() {
        val current = WebSession.view ?: return
        view = current
        current.keepVisible = run.keepVisible
        current.evaluateJavascript(PageHarness.install(id, origin)) { result ->
            if (state != State.ARMED) return@evaluateJavascript
            val now = result == "\"installed\"" || result == "\"there\""
            if (now && !ready) {
                ProbeLog.log("P7", "the page is ready")
                say(app, "Test ready. Open a terminal tab, wait a few seconds, then turn the screen off.")
            }
            ready = now
        }
    }

    @SuppressLint("WakelockTimeout")
    private fun begin() {
        state = State.WATCHING
        since = SystemClock.elapsedRealtime()
        sleptAtStart = slept()
        prefs.edit().putString("p7.open", run.title()).apply()
        if (run.cpuAwake) {
            wakeLock = app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "probe:p7")
                .apply { acquire(WATCH_MS + 60_000) }
        }
        // Its answer is not counted: it was asked while the Activity was still stopping.
        view?.evaluateJavascript(PageHarness.reset(id)) { result -> heard(result) }
        main.removeCallbacks(tick)
        main.postDelayed(tick, WATCH_TICK_MS)
        ProbeLog.log("P7", "the page's Activity stopped, watching for ${span(WATCH_MS)}")
    }

    private fun check() {
        val current = WebSession.view
        if (current == null || current !== view) return finish("the page's view was destroyed or replaced")
        run.checks++
        if (!app.getSystemService(PowerManager::class.java).isInteractive) run.screenOffChecks++
        if (!MicService.running) run.micMissing++
        if (watched() >= WATCH_MS) finish(null) else ask(current) { }
    }

    private fun ask(current: ProbeWebView, then: () -> Unit) {
        val asked = SystemClock.elapsedRealtime()
        val counted = run
        counted.asked++
        current.evaluateJavascript(PageHarness.snapshot(id)) { result ->
            if (run === counted && state != State.IDLE) {
                counted.answer(SystemClock.elapsedRealtime() - asked)
                if (result == "null") {
                    counted.reloads++
                    current.evaluateJavascript(PageHarness.install(id, origin), null)
                } else {
                    heard(result)
                }
                then()
            }
        }
    }

    private fun heard(result: String?) {
        if (state != State.WATCHING && state != State.ENDING) return
        try {
            run.heard(PageHarness.parse(JSONObject(result ?: return)), watched())
        } catch (_: JSONException) {
        }
    }

    private fun fromPage(json: String) {
        if (state != State.WATCHING && state != State.ENDING) return
        // Other harnesses share this bridge.
        val message = try {
            JSONObject(json)
        } catch (_: JSONException) {
            return
        }
        if (message.optString("probe") != "p7" || message.optString("id") != id) return
        run.bridgeMessages++
        run.heard(PageHarness.parse(message), watched())
    }

    private fun finish(early: String?) {
        if (state != State.WATCHING) return
        state = State.ENDING
        run.watchedMs = watched()
        run.asleepMs = slept() - sleptAtStart
        main.removeCallbacks(tick)
        val current = view?.takeIf { it === WebSession.view }
        if (current == null) return report(early)
        val counted = run
        ask(current) { report(early) }
        main.postDelayed({ if (run === counted && state == State.ENDING) report(early) }, LAST_WORD_MS)
    }

    private fun report(early: String?) {
        if (state != State.ENDING) return
        val lines = run.describe(early)
        lines.forEach { ProbeLog.log("P7", it) }
        prefs.edit()
            .putString(if (run.keepVisible) "p7.on" else "p7.off", lines.take(2).joinToString("; "))
            .remove("p7.open")
            .apply()
        cleanUp()
    }

    private fun cancel(why: String) {
        ProbeLog.log("P7", "nothing measured: $why")
        cleanUp()
    }

    private fun cleanUp() {
        state = State.IDLE
        since = 0
        main.removeCallbacks(tick)
        view?.takeIf { it === WebSession.view }?.let {
            it.keepVisible = false
            it.evaluateJavascript(PageHarness.STOP, null)
        }
        view = null
        page = null
        stopListening?.invoke()
        stopListening = null
        app.unregisterActivityLifecycleCallbacks(this)
        wakeLock?.release()
        wakeLock = null
        if (!micWasRunning) MicService.stop(app)
    }

    private fun say(context: Context, text: String) {
        ProbeLog.log("P7", text)
        Toast.makeText(context, text, Toast.LENGTH_LONG).show()
    }

    override fun onActivityStarted(activity: Activity) {
        if (activity !is WebActivity) return
        if (state == State.WATCHING) finish(if (watched() >= WATCH_MS) null else "the page was opened again")
        page = activity
    }

    override fun onActivityStopped(activity: Activity) {
        if (activity !== page || state != State.ARMED) return
        if (!ready) return ProbeLog.log("P7", "the page was hidden before it was ready; open it again and wait for the message")
        if (!MicService.running) return cancel("the microphone service is not running (Android refused it, or it was stopped; the report's \"app\" lines say which)")
        begin()
    }

    override fun onActivityDestroyed(activity: Activity) {
        if (activity !== page) return
        when (state) {
            State.ARMED -> cancel("the page was closed")
            State.WATCHING -> finish("the page's Activity was destroyed")
            else -> Unit
        }
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
}
