package probe.shell.background

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import java.security.MessageDigest
import probe.shell.core.ProbeLog

/** P11: what Android tells an app about how it was installed. */
object InstallFacts {
    val sawWhileInstalling = arrayOf(
        "Asked to allow installs from this source",
        "Play Protect scanned the app",
        "Play Protect warned, but let me go on",
        "Play Protect blocked it",
        "A message about an unverified developer",
        "Had to wait (a day or so) before installing",
        "Had to restart the phone or switch on a setting",
        "Installed over a USB cable (adb)",
        "Nothing special, it just installed",
    )

    fun log(context: Context) = facts(context).forEach { ProbeLog.log("P11", it) }

    private fun facts(context: Context): List<String> = buildList {
        val packages = context.packageManager
        add("Android API ${Build.VERSION.SDK_INT}, app targets ${context.applicationInfo.targetSdkVersion}")
        val source = packages.getInstallSourceInfo(context.packageName)
        add("installer: ${source.installingPackageName ?: "none"}, started by: ${source.initiatingPackageName ?: "unknown"}")
        if (Build.VERSION.SDK_INT >= 33) {
            add(
                "source: " + when (source.packageSource) {
                    PackageInstaller.PACKAGE_SOURCE_STORE -> "a store"
                    PackageInstaller.PACKAGE_SOURCE_LOCAL_FILE -> "a file on the phone"
                    PackageInstaller.PACKAGE_SOURCE_DOWNLOADED_FILE -> "a downloaded file"
                    PackageInstaller.PACKAGE_SOURCE_OTHER -> "other"
                    else -> "not stated"
                },
            )
        }
        if (Build.VERSION.SDK_INT >= 34) add("update owner: ${source.updateOwnerPackageName ?: "none"}")
        val signing = packages.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo
        signing?.apkContentsSigners.orEmpty().forEach { signer ->
            val digest = MessageDigest.getInstance("SHA-256").digest(signer.toByteArray())
            add("signing certificate SHA-256: " + digest.joinToString("") { "%02x".format(it) })
        }
        val debug = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        add(if (debug) "debug build: this does not settle the rules for a signed release build" else "not a debug build")
        add("Play services: ${version(packages, "com.google.android.gms")}; Play Store: ${version(packages, "com.android.vending")}")
        add("Google features declared by the phone: ${packages.hasSystemFeature("com.google.android.feature.GOOGLE_BUILD") || packages.hasSystemFeature("com.google.android.feature.GOOGLE_EXPERIENCE")}")
        val developer = Settings.Global.getInt(context.contentResolver, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) != 0
        add("developer options: ${if (developer) "on" else "off"}")
    }

    /** Android hides other apps by default, so "not visible" is not "not installed". */
    private fun version(packages: PackageManager, name: String) = try {
        val info = packages.getPackageInfo(name, 0)
        "${info.versionName}${if (info.applicationInfo?.enabled == false) " (disabled)" else ""}"
    } catch (_: PackageManager.NameNotFoundException) {
        "not visible to this app (absent, or hidden from it)"
    }
}
