package probe.shell.background

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import probe.shell.R
import probe.shell.core.MainActivity
import probe.shell.core.ProbeLog

/** A foreground service of type microphone; while it runs the app counts as in use. */
class MicService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null || intent.action == ACTION_STOP) {
            ProbeLog.log("app", "microphone service: stopped from the notification")
            stopSelf()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(
                this, NOTIFICATION, notification(intent.getStringExtra(REASON).orEmpty()), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
            )
            if (!running) ProbeLog.log("app", "microphone service: running")
            running = true
        } catch (error: Exception) {
            ProbeLog.log("app", "microphone service: Android refused it (${error.javaClass.simpleName})")
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (running) ProbeLog.log("app", "microphone service: ended")
        running = false
        super.onDestroy()
    }

    private fun notification(reason: String): Notification {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Microphone test", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(
            this, 0, Intent(this, MicService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Microphone service is on")
            .setContentText(reason)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .build()
    }

    companion object {
        private const val ACTION_STOP = "stop"
        private const val REASON = "reason"
        private const val CHANNEL = "mic"
        private const val NOTIFICATION = 7

        /** True once Android accepted the foreground start, shortly after [start]. */
        var running = false
            private set

        /**
         * `reason` is shown in the notification. Needs RECORD_AUDIO and a visible
         * Activity. Never throws: a refusal is logged and [running] stays false.
         */
        fun start(context: Context, reason: String) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                ProbeLog.log("app", "microphone service: not started, the microphone permission is missing")
                return
            }
            try {
                // Not startForegroundService(): it crashes the app if the foreground step is refused.
                context.startService(Intent(context, MicService::class.java).putExtra(REASON, reason))
            } catch (error: IllegalStateException) {
                ProbeLog.log("app", "microphone service: not started, the app is not visible (${error.javaClass.simpleName})")
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, MicService::class.java))
        }
    }
}
