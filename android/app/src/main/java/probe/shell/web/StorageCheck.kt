package probe.shell.web

import android.content.Context
import android.provider.Settings
import org.json.JSONObject
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings
import java.util.UUID

/**
 * P1: what was there when this run of the app began, against what the last
 * run left. Only presence is kept, never a value.
 */
object StorageCheck {
    private const val LAST = "web.p1.last"
    private val KNOWN_ANSWER = Regex("yes|no|unreachable|answer \\d{3}")
    private val run = UUID.randomUUID().toString()
    private var before: JSONObject? = null
    private var beforeRead = false

    /** Seen before the page of this run could make them again. */
    private var cookieAtStart: Boolean? = null
    private var workerAtStart: Boolean? = null
    private var loads = 0

    /** Before the run's first load. */
    fun loading(cookiePresent: Boolean) {
        readBefore()
        if (cookieAtStart == null) cookieAtStart = cookiePresent
    }

    fun loaded() {
        loads += 1
    }

    private fun readBefore() {
        if (beforeRead) return
        beforeRead = true
        before = ProbeSettings.prefs.getString(LAST, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    }

    fun record(context: Context, origin: String, label: String, message: JSONObject, cookiePresent: Boolean) {
        readBefore()
        val early = message.optJSONObject("early")
        if (loads <= 1 && workerAtStart == null && early != null) {
            workerAtStart = if (early.optBoolean("controlled")) true else if (early.isNull("registered")) null else early.optBoolean("registered")
        }
        val key = message.optBoolean("key")
        val worker = message.optBoolean("worker")
        val signedIn = message.optString("signedIn").takeIf(KNOWN_ANSWER::matches) ?: "unclear"
        val note = message.optString("databaseNote").filter { it.isLetter() && it.code < 128 }.take(40)
        ProbeLog.log(
            "P1",
            "$label: device key ${there(key)}${if (key && !message.optBoolean("keyLocked")) " (but exportable)" else ""}, " +
                "databases ${message.optInt("databases")}${if (note.isEmpty()) "" else " ($note)"}, service worker ${there(worker)}, " +
                "caches ${message.optInt("caches")}, session cookie ${there(cookiePresent)}, signed in: $signedIn",
        )
        val boot = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
        // A failed look is no evidence that the key is gone.
        if (note.isEmpty()) compare(origin, boot, key, signedIn)
        val now = JSONObject()
            .put("origin", origin).put("run", run).put("boot", boot).put("key", key).put("worker", worker)
            .put("cookie", cookiePresent).put("signedIn", signedIn == "yes")
        ProbeSettings.prefs.edit().putString(LAST, now.toString()).apply()
    }

    private fun compare(origin: String, boot: Int, key: Boolean, signedIn: String) {
        val last = before
        if (last == null || last.optString("origin") != origin) {
            ProbeLog.log("P1", "no earlier run to compare with; stop the app, open it and check again")
            return
        }
        val rebooted = boot != -1 && last.optInt("boot", -1) != -1 && boot != last.optInt("boot")
        val kind = if (rebooted) "reboot" else "restart"
        val lines = listOf(
            "device key ${kept(last.optBoolean("key"), key)}",
            "service worker ${kept(last.optBoolean("worker"), workerAtStart)}",
            "session cookie ${kept(last.optBoolean("cookie"), cookieAtStart)}",
            "signed in ${if (last.optBoolean("signedIn")) "before, now: $signedIn" else "not before, now: $signedIn"}",
        ).joinToString(", ")
        ProbeLog.log("P1", "since the last run, after a $kind: $lines")
        ProbeSettings.prefs.edit().putString("web.p1.$kind", lines).apply()
    }

    private fun there(value: Boolean) = if (value) "present" else "absent"

    private fun kept(earlier: Boolean, now: Boolean?) = when {
        now == null -> "not measured"
        earlier && now -> "survived"
        earlier -> "LOST"
        now -> "new"
        else -> "absent both times"
    }

    fun status(): String = listOf("restart", "reboot").joinToString("\n") {
        "After a $it: ${ProbeSettings.prefs.getString("web.p1.$it", null) ?: "not tested yet"}"
    }
}
