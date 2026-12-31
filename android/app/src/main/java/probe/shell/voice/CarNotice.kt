package probe.shell.voice

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import probe.shell.R
import probe.shell.core.MainActivity
import probe.shell.core.ProbeLog

const val P10 = "P10"

/** The two notices differ only in what Reply asks of a locked phone. */
enum class CarVariant(val id: Int, val title: String, val authentication: Boolean) {
    UNLOCK(1, "Test one", true),
    OPEN(2, "Test two", false),
}

/** A conversation notice in the shape Android Auto asks for. */
object CarNotice {
    const val ACTION_REPLY = "probe.shell.voice.REPLY"
    const val ACTION_READ = "probe.shell.voice.READ"
    const val EXTRA_VARIANT = "variant"
    const val EXTRA_POSTED_AT = "postedAt"
    const val REPLY_KEY = "reply"
    private const val CHANNEL = "car-messages"
    private const val TAG = "car"

    fun allowed(context: Context): Boolean {
        val manager = NotificationManagerCompat.from(context)
        val channel = manager.getNotificationChannelCompat(CHANNEL)
        val granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        return granted && manager.areNotificationsEnabled() && channel?.importance != NotificationManagerCompat.IMPORTANCE_NONE
    }

    /** `replyLength`: set once a reply has arrived; the notice is then updated without a sound. */
    @SuppressLint("MissingPermission") // allowed() checks it.
    fun post(context: Context, variant: CarVariant, postedAt: Long, replyLength: Int? = null) {
        if (!allowed(context)) {
            ProbeLog.log(P10, "not posted: notifications are switched off for this app")
            return
        }
        val manager = NotificationManagerCompat.from(context)
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_HIGH).setName("Test messages for the car").build(),
        )
        val me = Person.Builder().setName("You").setKey("me").build()
        val sender = Person.Builder().setName(variant.title).setKey("sender-${variant.id}").setImportant(true).build()
        val shortcut = "car-${variant.id}"
        ShortcutManagerCompat.pushDynamicShortcut(
            context,
            ShortcutInfoCompat.Builder(context, shortcut)
                .setShortLabel(variant.title)
                .setLongLived(true)
                .setPerson(sender)
                .setIntent(Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW))
                .build(),
        )
        val style = NotificationCompat.MessagingStyle(me)
            .addMessage("The test run is finished. What should I do next?", postedAt, sender)
        if (replyLength != null) {
            style.addMessage("Reply received, $replyLength characters.", System.currentTimeMillis(), me)
        }
        val open = PendingIntent.getActivity(
            context, variant.id, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notice = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setShortcutId(shortcut)
            .setStyle(style)
            .setContentIntent(open)
            .setOnlyAlertOnce(replyLength != null)
            .setSilent(replyLength != null)
            .addAction(replyAction(context, variant, postedAt))
            .addAction(readAction(context, variant, postedAt))
            .build()
        manager.notify(TAG, variant.id, notice)
        if (replyLength == null) {
            // The system files a notice a moment after notify() returns.
            val app = context.applicationContext
            Handler(Looper.getMainLooper()).postDelayed({ logPosted(app, variant) }, 500)
        }
    }

    fun remove(context: Context, variant: CarVariant) = NotificationManagerCompat.from(context).cancel(TAG, variant.id)

    /** Read back from the system: what a car gets to see, not what was asked for. */
    private fun logPosted(context: Context, variant: CarVariant) {
        val posted = context.getSystemService(NotificationManager::class.java).activeNotifications
            .firstOrNull { it.tag == TAG && it.id == variant.id }?.notification
        val reply = posted?.actions?.firstOrNull { it.semanticAction == NotificationCompat.Action.SEMANTIC_ACTION_REPLY }
        ProbeLog.log(
            P10,
            "posted ${variant.title}: Reply needs unlocking = ${reply?.isAuthenticationRequired ?: "not readable, the notice is not in the list"}, ${phoneState(context)}",
        )
    }

    private fun intent(context: Context, action: String, variant: CarVariant, postedAt: Long) =
        Intent(context, CarReplyService::class.java)
            .setAction(action)
            .putExtra(EXTRA_VARIANT, variant.name)
            .putExtra(EXTRA_POSTED_AT, postedAt)

    private fun replyAction(context: Context, variant: CarVariant, postedAt: Long): NotificationCompat.Action {
        // Mutable: the car writes the spoken text into this intent.
        val pending = PendingIntent.getService(
            context, variant.id, intent(context, ACTION_REPLY, variant, postedAt), PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Action.Builder(R.drawable.ic_stat, "Reply", pending)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .setAuthenticationRequired(variant.authentication)
            .addRemoteInput(RemoteInput.Builder(REPLY_KEY).setLabel("Reply").build())
            .build()
    }

    private fun readAction(context: Context, variant: CarVariant, postedAt: Long): NotificationCompat.Action {
        val pending = PendingIntent.getService(
            context, variant.id, intent(context, ACTION_READ, variant, postedAt), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Action.Builder(R.drawable.ic_stat, "Mark as read", pending)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
            .setShowsUserInterface(false)
            .build()
    }
}

/**
 * What androidx.car.app's CarConnection reads, without the library. Not on the
 * main thread. The provider is visible only with a <queries> entry for it.
 */
fun carConnection(context: Context): String {
    val address = Uri.Builder().scheme("content").authority("androidx.car.app.connection").build()
    return try {
        context.contentResolver.query(address, arrayOf("CarConnectionState"), null, null, null)?.use { cursor ->
            val column = cursor.getColumnIndex("CarConnectionState")
            if (column < 0 || !cursor.moveToNext()) return@use "no answer"
            carConnectionName(cursor.getInt(column))
        } ?: "not readable"
    } catch (error: Exception) {
        "not readable (${error.javaClass.simpleName})"
    }
}

fun carConnectionName(type: Int): String = when (type) {
    0 -> "not connected"
    1 -> "built into the car"
    2 -> "Android Auto"
    else -> "type $type"
}
