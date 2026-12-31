package probe.shell.core

import android.app.Application
import android.os.Build
import android.webkit.WebView
import probe.shell.BuildConfig
import probe.shell.background.StreamRun

class ProbeApp : Application() {
    override fun onCreate() {
        super.onCreate()
        ProbeSettings.init(this)
        ProbeLog.init(this)
        ProbeLog.privateHosts = ProbeSettings::privateHosts
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        ProbeLog.log("app", "process started; last exit: ${StreamRun.lastExit(this)}")
    }
}

/** The first lines of a report: what the results were measured on. */
fun deviceSummary(): List<String> {
    val webView = WebView.getCurrentWebViewPackage()
    return listOf(
        "app ${BuildConfig.VERSION_NAME} (${BuildConfig.BUILD_TYPE})",
        "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}), patch ${Build.VERSION.SECURITY_PATCH}",
        "WebView ${webView?.packageName} ${webView?.versionName}",
    )
}
