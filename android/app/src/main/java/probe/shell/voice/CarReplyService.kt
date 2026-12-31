package probe.shell.voice

import android.app.KeyguardManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.RemoteInput
import probe.shell.core.ProbeLog
import kotlin.concurrent.thread

/** Fires for Reply and Mark as read, and holds the process while a delayed notice waits. */
class CarReplyService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var awake: PowerManager.WakeLock? = null
    private var busy = 0

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val variant = CarVariant.entries.firstOrNull { it.name == intent?.getStringExtra(CarNotice.EXTRA_VARIANT) }
        busy++
        when {
            intent == null || variant == null -> done()
            intent.action == ACTION_POST_LATER -> postLater(variant)
            intent.action == CarNotice.ACTION_REPLY -> replied(intent, variant)
            intent.action == CarNotice.ACTION_READ -> read(intent, variant)
            else -> done()
        }
        return START_NOT_STICKY
    }

    private fun done() {
        busy--
        if (busy == 0) stopSelf()
    }

    private fun postLater(variant: CarVariant) {
        val lock = awake ?: getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "probe:car").also { awake = it }
        lock.setReferenceCounted(false)
        lock.acquire(DELAY_MS + 5_000)
        main.postDelayed({
            CarNotice.post(this, variant, System.currentTimeMillis())
            done()
        }, DELAY_MS)
    }

    private fun replied(intent: Intent, variant: CarVariant) {
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(CarNotice.REPLY_KEY)
        val postedAt = postedAt(intent)
        report("Reply", intent, variant, if (text == null) "no text came with it" else "${text.length} characters, ${wordsOf(text.toString()).size} words")
        // Without an update the notice goes on showing that it is sending.
        CarNotice.post(this, variant, postedAt, replyLength = text?.length ?: 0)
    }

    private fun read(intent: Intent, variant: CarVariant) {
        report("Mark as read", intent, variant, null)
        CarNotice.remove(this, variant)
    }

    /** The lock is read at once; asking for the car may take a moment. */
    private fun report(action: String, intent: Intent, variant: CarVariant, extra: String?) {
        val state = phoneState(this)
        val age = (System.currentTimeMillis() - postedAt(intent)) / 1000
        thread {
            ProbeLog.log(
                P10,
                listOfNotNull("$action fired", variant.title, "Reply needs unlocking = ${variant.authentication}", state, "car: ${carConnection(this)}", "$age s after the post", extra)
                    .joinToString(", "),
            )
            main.post { done() }
        }
    }

    private fun postedAt(intent: Intent) = intent.getLongExtra(CarNotice.EXTRA_POSTED_AT, System.currentTimeMillis())

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        awake?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    companion object {
        const val DELAY_MS = 15_000L
        private const val ACTION_POST_LATER = "probe.shell.voice.POST_LATER"

        /** From a visible Activity only: a started service keeps the process running once the phone is locked. */
        fun postLater(context: Context, variant: CarVariant) {
            context.startService(
                Intent(context, CarReplyService::class.java)
                    .setAction(ACTION_POST_LATER)
                    .putExtra(CarNotice.EXTRA_VARIANT, variant.name),
            )
        }
    }
}

fun phoneState(context: Context): String {
    val keyguard = context.getSystemService(KeyguardManager::class.java)
    val screen = context.getSystemService(PowerManager::class.java).isInteractive
    return "phone ${if (keyguard.isDeviceLocked) "LOCKED" else if (keyguard.isKeyguardLocked) "on the lock screen but unlocked" else "unlocked"}, " +
        "screen ${if (screen) "on" else "off"}"
}
