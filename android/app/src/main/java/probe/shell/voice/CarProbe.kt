package probe.shell.voice

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.os.Build
import probe.shell.core.Probe
import probe.shell.core.ProbeAction
import probe.shell.core.ProbeLog
import kotlin.concurrent.thread

fun carProbe() = Probe(
    id = P10,
    title = "Android Auto: hear a message and reply",
    steps = listOf(
        "Use this only while parked, never while driving. The phone needs a screen lock (PIN or fingerprint).",
        "Tap \"Check the phone\" and allow notifications.",
        "First try the car with nothing changed: connect, then tap \"Post test one now\". Note whether the car shows it.",
        "Then allow test apps: in the phone's settings open Android Auto, tap \"Version\", then tap the version text 10 times and agree. In its menu (three dots) open \"Developer settings\" and switch on \"Unknown sources\". Disconnect and connect the car again.",
        "On a computer instead of a car: install \"Android Auto Desktop Head Unit Emulator\" in Android Studio's SDK Manager. In Android Auto's menu choose \"Start head unit server\". Connect USB, run \"adb forward tcp:5277 tcp:5277\", then start desktop-head-unit from the SDK folder extras/google/auto.",
        "Phone unlocked: post test one, let the car read it, reply by voice. Do the same with test two.",
        "Phone locked: tap \"Post test one in 15 seconds\", lock the phone at once, wait. Let the car read it and reply by voice. Do the same with test two.",
        "After each try look at the log below: \"Reply fired\" means the app got it. Add a note if the car asked you to unlock, said it failed, or showed nothing.",
        "Do all of it once on the computer and once in a real car, and note which one it was.",
        "Afterwards switch \"Unknown sources\" off again.",
    ),
    pass = "the car shows the message and a spoken reply reaches the app; the log says what happens with the phone locked",
    actions = listOf(
        ProbeAction("Check the phone", ::checkPhone),
        ProbeAction("Post test one now (Reply needs unlocking)") { postNow(it, CarVariant.UNLOCK) },
        ProbeAction("Post test two now (Reply always allowed)") { postNow(it, CarVariant.OPEN) },
        ProbeAction("Post test one in 15 seconds") { postLater(it, CarVariant.UNLOCK) },
        ProbeAction("Post test two in 15 seconds") { postLater(it, CarVariant.OPEN) },
        ProbeAction("Remove the test messages") { activity -> CarVariant.entries.forEach { CarNotice.remove(activity, it) } },
    ),
)

private fun mayPost(activity: Activity): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !allowed(activity, P10, Manifest.permission.POST_NOTIFICATIONS)) return false
    if (CarNotice.allowed(activity)) return true
    ProbeLog.log(P10, "notifications are switched off for this app")
    tell(activity, "Switch on notifications for this app in the phone's settings")
    return false
}

private fun checkPhone(activity: Activity) {
    if (!mayPost(activity)) return
    val secure = activity.getSystemService(KeyguardManager::class.java).isDeviceSecure
    val app = activity.applicationContext
    thread {
        ProbeLog.log(P10, "notifications allowed, screen lock ${if (secure) "set" else "NOT set: the locked tests say nothing"}, car: ${carConnection(app)}")
    }
}

private fun postNow(activity: Activity, variant: CarVariant) {
    if (mayPost(activity)) CarNotice.post(activity, variant, System.currentTimeMillis())
}

private fun postLater(activity: Activity, variant: CarVariant) {
    if (!mayPost(activity)) return
    CarReplyService.postLater(activity, variant)
    ProbeLog.log(P10, "${variant.title} comes in ${CarReplyService.DELAY_MS / 1000} s")
    tell(activity, "Lock the phone now")
}
