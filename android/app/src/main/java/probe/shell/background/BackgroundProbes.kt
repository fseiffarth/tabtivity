package probe.shell.background

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import probe.shell.core.Probe
import probe.shell.core.ProbeAction
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

fun backgroundProbes(): List<Probe> = listOf(streamProbe(), pageProbe(), installProbe())

private fun streamProbe() = Probe(
    id = "P6",
    title = "Connection for 12 hours, screen off",
    steps = listOf(
        "On the computer, start the test server (probe-server/README.md) and keep the computer awake. Enter its address at the top.",
        "Tap Choose test and pick how to test. Stream is the real test. Keep-alive needs no server but is weaker: the phone's own timer drives it.",
        "Leave the battery setting as it is for the first night. For the comparison night, tap Ask for the battery exemption.",
        "Do a 30 min trial first. Then start the 12 h run in the evening.",
        "Unplug the phone, turn the screen off and leave it lying still. On a charger it does not doze, and the night proves little.",
        "In the morning tap Show hourly results. A run that died says UNFINISHED.",
        "Worth a night each: Wi-Fi without and with the exemption, then mobile data, then the other service type.",
    ),
    pass = "the run reaches 12 h in Stream mode, unplugged, without the app dying; every hour has at least 95 of 100 expected beats; " +
        "no gap is over 5 minutes; no notice is missed. The app only counts; you decide.",
    actions = listOf(
        ProbeAction("Choose test") { chooseMode(it) },
        ProbeAction("Ask for the battery exemption") { askExemption(it) },
        ProbeAction("Open battery settings (to undo it)") {
            it.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        },
        ProbeAction("Start the run") { startStream(it) },
        ProbeAction("Stop the run") { if (StreamService.running) StreamService.stop(it) else tell(it, "P6", "No run is going") },
        ProbeAction("Show hourly results") { activity ->
            ProbeLog.log("P6", "now: ${StreamRun.batteryState(activity)}")
            StreamRun.load()?.let { stats ->
                StreamRun.logResults(stats)
                if (stats.ended == null && !StreamService.running) ProbeLog.log("P6", "last exit of the app: ${StreamRun.lastExit(activity)}")
                val rows = (0 until stats.hourCount).map(stats::hourLine)
                AlertDialog.Builder(activity)
                    .setMessage((listOf(StreamRun.status(), "") + stats.details() + "" + rows).joinToString("\n"))
                    .setPositiveButton("Close", null)
                    .show()
            }
        },
    ),
    status = StreamRun::status,
)

private fun startStream(activity: Activity) {
    if (StreamService.running) return tell(activity, "P6", "A run is already going")
    val address = if (StreamRun.mode == StreamRun.STREAM) ProbeSettings.streamOrigin else ProbeSettings.origin
    if (address == null) return tell(activity, "P6", "Enter the ${if (StreamRun.mode == StreamRun.STREAM) "stream test" else "desktop"} address first")
    val missing = Build.VERSION.SDK_INT >= 33 &&
        activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    if (missing && !ProbeSettings.prefs.getBoolean("p6.askedNotifications", false)) {
        ProbeSettings.prefs.edit().putBoolean("p6.askedNotifications", true).apply()
        activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 6)
        return tell(activity, "P6", "Allow notifications, then tap Start the run again")
    }
    if (missing) ProbeLog.log("P6", "notifications are off: the run has no visible notification")
    StreamService.start(activity)
}

private fun chooseMode(activity: Activity) = choose(activity, "What to test", listOf(StreamRun.STREAM, StreamRun.KEEP_ALIVE), StreamRun.mode) { mode ->
    StreamRun.mode = mode
    choose(activity, "Service type", listOf(StreamRun.MESSAGING, StreamRun.SPECIAL), StreamRun.type) { type ->
        StreamRun.type = type
        val lengths = listOf("12 hours", "30 min trial (checks the setup only)")
        choose(activity, "How long", lengths, lengths[if (StreamRun.trial) 1 else 0]) { length ->
            StreamRun.trial = length == lengths[1]
            val locks = listOf("No: the real test", "Yes: for comparison only, it hides the answer")
            choose(activity, "Keep the processor awake?", locks, locks[if (StreamRun.wakeLock) 1 else 0]) { wake ->
                StreamRun.wakeLock = wake == locks[1]
                ProbeLog.log("P6", "next run: ${StreamRun.choices()}, ${StreamRun.batteryState(activity)}")
            }
        }
    }
}

private fun choose(activity: Activity, title: String, options: List<String>, current: String, picked: (String) -> Unit) {
    AlertDialog.Builder(activity)
        .setTitle(title)
        .setSingleChoiceItems(options.toTypedArray(), options.indexOf(current)) { dialog, index ->
            dialog.dismiss()
            picked(options[index])
        }
        .setNegativeButton("Cancel", null)
        .show()
}

// Play's policy on this dialog does not apply: the probe is never published.
@SuppressLint("BatteryLife")
private fun askExemption(activity: Activity) {
    ProbeLog.log("P6", "before asking: ${StreamRun.batteryState(activity)}")
    if (StreamRun.exempt(activity)) return tell(activity, "P6", "The app is already exempt")
    activity.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${activity.packageName}")))
}

private fun pageProbe() = Probe(
    id = "P7",
    title = "Page keeps working while hidden",
    steps = listOf(
        "Pair and sign in to the desktop page first (P1), and unplug the phone.",
        "Tap Test A. The page opens by itself; wait for the message \"Test ready\".",
        "In the page, open a terminal tab and wait a few seconds, so a live connection exists.",
        "Turn the screen off with the power button. Do not go back out of the page.",
        "Leave the phone alone for 31 minutes. The microphone notification stays on; nothing is recorded.",
        "Unlock, return to this list and read the result. Then do the same with Test B.",
        "If the result says the phone slept, switch the processor setting and repeat both.",
    ),
    pass = "in one of the tests the page ran the full 30 minutes: about one tick a second while the phone was awake, fetch ok, " +
        "WebSocket messages still counted, bridge messages and evaluateJavascript answered. The app only counts; you decide.",
    actions = listOf(
        ProbeAction("Test A: hidden page (keepVisible off)") { PageWatch.start(it, keepVisible = false) },
        ProbeAction("Test B: page believes it is visible (keepVisible on)") { PageWatch.start(it, keepVisible = true) },
        ProbeAction("Switch: keep the processor awake or not") {
            PageWatch.cpuAwake = !PageWatch.cpuAwake
            tell(it, "P7", if (PageWatch.cpuAwake) "Next test keeps the processor awake, as an open microphone would" else "Next test takes no wake lock")
        },
        ProbeAction("Stop the test") { PageWatch.stop(it) },
    ),
    status = PageWatch::status,
)

private fun installProbe() = Probe(
    id = "P11",
    title = "How the install went",
    steps = listOf(
        "Tap Record install facts.",
        "Tap What I saw and tick what happened while you installed this app.",
        "If a warning had its own words, add them with Add note.",
    ),
    pass = "this card cannot pass the plan's question: this is a debug build, and the rules for a signed release build may differ. " +
        "It passes when the facts and your answers are recorded.",
    actions = listOf(
        ProbeAction("Record install facts") {
            InstallFacts.log(it)
            Toast.makeText(it, "Recorded", Toast.LENGTH_SHORT).show()
        },
        ProbeAction("What I saw") { installChecklist(it) },
    ),
    status = { "Debug build: does not settle the rule for signed release builds" },
)

private fun installChecklist(activity: Activity) {
    val items = InstallFacts.sawWhileInstalling
    val ticked = BooleanArray(items.size)
    AlertDialog.Builder(activity)
        .setTitle("While installing")
        .setMultiChoiceItems(items, ticked) { _, index, on -> ticked[index] = on }
        .setPositiveButton("Save") { _, _ ->
            val seen = items.filterIndexed { index, _ -> ticked[index] }
            ProbeLog.log("P11", "seen while installing: ${seen.joinToString("; ").ifEmpty { "nothing ticked" }}")
        }
        .setNegativeButton("Cancel", null)
        .show()
}

private fun tell(activity: Activity, probe: String, text: String) {
    ProbeLog.log(probe, text)
    Toast.makeText(activity, text, Toast.LENGTH_LONG).show()
}
