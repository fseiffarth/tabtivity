package probe.shell.core

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri

/** What the probes share: the desktop's address and the verdicts. */
object ProbeSettings {
    lateinit var prefs: SharedPreferences
        private set

    fun init(context: Context) {
        prefs = context.getSharedPreferences("probe", Context.MODE_PRIVATE)
    }

    /** `https://host[:port]`, no trailing slash; null until entered. */
    var origin: String?
        get() = prefs.getString("origin", null)
        set(value) = prefs.edit().putString("origin", value).apply()

    /** The stream test server's origin (android/probe-server); optional. */
    var streamOrigin: String?
        get() = prefs.getString("streamOrigin", null)
        set(value) = prefs.edit().putString("streamOrigin", value).apply()

    /** Full names first, then the machine's short name where it is long enough to be one. */
    fun privateHosts(): List<String> = listOfNotNull(origin, streamOrigin)
        .mapNotNull { Uri.parse(it).host }
        .flatMap { listOf(it, it.substringBefore('.')) }
        .filter { it.length >= 4 && it.any(Char::isLetter) || it.contains('.') }
        .distinct()
        .sortedByDescending { it.length }

    /** "pass", "fail" or null, set by the person. */
    fun verdict(probe: String): String? = prefs.getString("verdict.$probe", null)

    fun setVerdict(probe: String, value: String?) {
        prefs.edit().putString("verdict.$probe", value).apply()
        ProbeLog.log(probe, "verdict: ${value ?: "cleared"}")
    }

    /** The https origin of what was typed or pasted, or null. */
    fun originOf(text: String): String? {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return null
        val uri = Uri.parse(if (trimmed.contains("://")) trimmed else "https://$trimmed")
        val host = uri.host?.lowercase() ?: return null
        if (uri.scheme != "https" || uri.userInfo != null || !host.matches(Regex("[a-z0-9.-]+"))) return null
        return if (uri.port == -1 || uri.port == 443) "https://$host" else "https://$host:${uri.port}"
    }
}
