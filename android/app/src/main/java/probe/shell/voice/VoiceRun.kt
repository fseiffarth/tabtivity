package probe.shell.voice

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.Application
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import android.widget.Toast
import probe.shell.core.ProbeLog

/**
 * One run of P8 or P9. Everything it opens is handed to [onRelease] at once,
 * so every way out (done, stopped, failed, app left) closes the same things.
 * Main thread only.
 */
class VoiceRun(
    activity: Activity,
    val probe: String,
    private val name: String,
    private val keepInBackground: Boolean,
    limitMs: Long,
) {
    var active = true
        private set
    var line = name
        private set
    private var activity: Activity? = activity
    private val main = Handler(Looper.getMainLooper())
    private val releases = ArrayDeque<() -> Unit>()
    private var panel: AlertDialog? = null

    private val lifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
        override fun onActivityStarted(activity: Activity) = Unit
        override fun onActivityResumed(activity: Activity) = Unit
        override fun onActivityPaused(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
        override fun onActivityStopped(activity: Activity) {
            if (!keepInBackground) stop("the app left the screen")
        }

        override fun onActivityDestroyed(activity: Activity) {
            panel?.dismiss()
            panel = null
            this@VoiceRun.activity = null // privacy-check: ok
        }
    }

    init {
        activity.registerActivityLifecycleCallbacks(lifecycle)
        panel = AlertDialog.Builder(activity)
            .setTitle(name)
            .setMessage("Starting…")
            .setCancelable(false)
            .setNegativeButton("Stop") { _, _ -> stop("by the person") }
            .show()
        if (!keepInBackground) panel?.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        ProbeLog.log(probe, "run started: $name")
        after(limitMs) { stop("time limit") }
    }

    /** What the person should do now. */
    fun show(text: String) {
        if (!active) return
        line = text.lineSequence().first()
        panel?.setMessage(text)
    }

    fun log(message: String) = ProbeLog.log(probe, message)

    /** Runs `release` when the run ends; at once if it already has. */
    fun onRelease(release: () -> Unit) {
        if (active) releases.addLast(release) else quietly(release)
    }

    fun after(delayMs: Long, block: () -> Unit) {
        main.postDelayed({ guarded(block) }, delayMs)
    }

    /** For callbacks from other threads, and those that may come too late. */
    fun guarded(block: () -> Unit) {
        if (!active) return
        try {
            block()
        } catch (error: Exception) {
            log("run failed: $error")
            close("Failed: ${error.javaClass.simpleName}")
        }
    }

    fun stop(reason: String) {
        if (!active) return
        log("run stopped: $reason")
        close("Stopped: $reason")
    }

    /** `question` with its possible answers is asked once the run is over. */
    fun finish(summary: String, question: String? = null, answers: List<String> = emptyList()) {
        if (!active) return
        log("result: $summary")
        val screen = activity
        close("Done")
        if (screen == null || screen.isFinishing || screen.isDestroyed) return
        val dialog = AlertDialog.Builder(screen).setNegativeButton("Close", null)
        if (question == null) {
            dialog.setTitle(name).setMessage(summary.replace("; ", "\n"))
        } else {
            dialog.setTitle(question).setItems(answers.toTypedArray()) { _, which ->
                ProbeLog.log(probe, "answer: $question ${answers[which]}")
            }
        }
        dialog.show()
    }

    private fun close(last: String) {
        active = false
        line = last
        main.removeCallbacksAndMessages(null)
        while (releases.isNotEmpty()) quietly(releases.removeLast())
        activity?.unregisterActivityLifecycleCallbacks(lifecycle)
        panel?.dismiss()
        panel = null
        activity = null
    }

    private fun quietly(release: () -> Unit) {
        try {
            release()
        } catch (error: Exception) {
            log("while releasing: $error")
        }
    }
}

/** At most one run holds the microphone, the speech engine and the media session. */
@SuppressLint("StaticFieldLeak") // A run lets go of its Activity when it ends or the Activity is destroyed.
object VoiceRuns {
    private var current: VoiceRun? = null

    fun start(
        activity: Activity,
        probe: String,
        name: String,
        limitMs: Long,
        keepInBackground: Boolean = false,
        body: (VoiceRun) -> Unit,
    ) {
        current?.stop("another run was started")
        val run = VoiceRun(activity, probe, name, keepInBackground, limitMs)
        current = run
        run.guarded { body(run) }
    }

    fun stop() {
        current?.stop("by the person")
    }

    fun status(probe: String): String = current?.takeIf { it.probe == probe }?.line.orEmpty()
}

/** False after asking for it: the answer goes to the Activity, so the person taps again. */
fun allowed(activity: Activity, probe: String, vararg permissions: String): Boolean {
    val missing = permissions.filter { activity.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
    if (missing.isEmpty()) return true
    ProbeLog.log(probe, "asked for ${missing.joinToString { it.substringAfterLast('.') }}")
    tell(activity, "Allow it, then tap the button again. No question? Allow it in the app's settings.")
    activity.requestPermissions(missing.toTypedArray(), 1)
    return false
}

fun microphoneAllowed(activity: Activity, probe: String) =
    allowed(activity, probe, Manifest.permission.RECORD_AUDIO)

fun tell(activity: Activity, text: String) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()

fun choose(activity: Activity, title: String, choices: List<Pair<String, () -> Unit>>) {
    AlertDialog.Builder(activity)
        .setTitle(title)
        .setItems(choices.map { it.first }.toTypedArray()) { _, which -> choices[which].second() }
        .setNegativeButton("Cancel", null)
        .show()
}
