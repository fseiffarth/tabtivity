package probe.shell.background

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.PowerManager
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

/** P6's choices and its saved run, both in preferences so they outlive the process. */
object StreamRun {
    const val STREAM = "stream"
    const val KEEP_ALIVE = "keep-alive (weaker)"
    const val MESSAGING = "remoteMessaging"
    const val SPECIAL = "specialUse"

    private val prefs get() = ProbeSettings.prefs

    var mode: String
        get() = prefs.getString("p6.mode", STREAM)!!
        set(value) = prefs.edit().putString("p6.mode", value).apply()
    var type: String
        get() = prefs.getString("p6.type", MESSAGING)!!
        set(value) = prefs.edit().putString("p6.type", value).apply()
    var trial: Boolean
        get() = prefs.getBoolean("p6.trial", false)
        set(value) = prefs.edit().putBoolean("p6.trial", value).apply()
    var wakeLock: Boolean
        get() = prefs.getBoolean("p6.wakeLock", false)
        set(value) = prefs.edit().putBoolean("p6.wakeLock", value).apply()

    fun choices() = listOf(mode, type, if (trial) "30 min trial" else "12 h", if (wakeLock) "processor kept awake" else "no wake lock")
        .joinToString(" · ")

    fun load(): StreamStats? = prefs.getString("p6.run", null)?.let(StreamStats::load)

    fun save(stats: StreamStats) = prefs.edit().putString("p6.run", stats.save()).apply()

    fun exempt(context: Context) =
        context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

    /** The battery setting as Android reports it now, whatever the person meant to choose. */
    fun batteryState(context: Context) = when {
        context.getSystemService(ActivityManager::class.java).isBackgroundRestricted -> "battery restricted"
        exempt(context) -> "battery exempt"
        else -> "not exempt"
    }

    fun status(): String {
        val stats = load() ?: return "Next run: ${choices()}. No run yet."
        val state = when {
            stats.ended != null -> "Last run ended (${stats.ended})"
            StreamService.running -> "Running"
            else -> "UNFINISHED: the app or its service died; the last sign of life is below"
        }
        return "$state: ${stats.headline()}\nNext run: ${choices()}"
    }

    fun logResults(stats: StreamStats) {
        for (index in 0 until stats.hourCount) ProbeLog.log("P6", stats.hourLine(index))
        logSummary(stats)
    }

    fun logSummary(stats: StreamStats) {
        val state = stats.ended ?: if (StreamService.running) "still running" else "UNFINISHED"
        ProbeLog.log("P6", "[$state] ${stats.headline()}")
        stats.details().forEach { ProbeLog.log("P6", "  $it") }
    }

    /** Why this app's last process ended, as Android recorded it. The page's own process is in the same list. */
    fun lastExit(context: Context): String {
        val info = context.getSystemService(ActivityManager::class.java)
            .getHistoricalProcessExitReasons(null, 0, 0).firstOrNull { it.processName == context.packageName } ?: return "no exit on record"
        val reason = when (info.reason) {
            ApplicationExitInfo.REASON_ANR -> "not responding"
            ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE -> "crash"
            ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "a dependency died"
            ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "excessive resource use"
            ApplicationExitInfo.REASON_EXIT_SELF -> "exited by itself"
            ApplicationExitInfo.REASON_FREEZER -> "freezer"
            ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "failed to start"
            ApplicationExitInfo.REASON_LOW_MEMORY -> "low memory"
            ApplicationExitInfo.REASON_OTHER -> "killed by the system"
            ApplicationExitInfo.REASON_PACKAGE_UPDATED -> "app updated"
            ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE -> "app disabled or changed"
            ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "permission changed"
            ApplicationExitInfo.REASON_SIGNALED -> "signal ${info.status}"
            ApplicationExitInfo.REASON_USER_REQUESTED -> "stopped by the person"
            ApplicationExitInfo.REASON_USER_STOPPED -> "user profile stopped"
            else -> "reason ${info.reason}"
        }
        val at = java.time.Instant.ofEpochMilli(info.timestamp).atZone(java.time.ZoneId.systemDefault()).toLocalDateTime().withNano(0)
        return "$reason at $at, importance ${info.importance}${info.description?.let { ", $it" }.orEmpty()}"
    }
}
