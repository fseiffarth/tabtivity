package probe.shell.background

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import kotlin.concurrent.thread
import org.json.JSONObject
import probe.shell.R
import probe.shell.core.MainActivity
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

/** A dropped connection whose cause this class knows better than the exception does. */
private class Dropped(message: String) : IOException(message)

/**
 * P6: holds one connection for 12 h in the foreground. It takes no wake lock
 * unless asked, so what it receives is what a real notice service would.
 */
class StreamService : Service() {
    private val lock = Any()
    private val main = Handler(Looper.getMainLooper())
    private val wake = Semaphore(0)
    private val backoff = Backoff()

    // Guarded by `lock`.
    private var stats: StreamStats? = null
    private var connected = false
    private var openSocket: Socket? = null
    private var dropCause: String? = null
    private var outageLogged = false
    private var failedSince = 0

    @Volatile private var stopped = false
    private var watching = false
    private var wakeLock: PowerManager.WakeLock? = null
    private var network: Network? = null
    private var networkLabel: String? = null

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            finish("stopped by you")
            return START_NOT_STICKY
        }
        if (synchronized(lock) { stats != null }) return START_STICKY
        val saved = StreamRun.load()
        // A null intent is Android starting the service again after the process died.
        val resuming = intent == null
        val run = if (resuming) saved?.takeIf { it.ended == null && clock() >= it.lastSeenAt } else newRun(saved)
        if (run == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(this, NOTIFICATION, notification("starting"), serviceType(run.labels["type"]))
        } catch (error: Exception) {
            // Refused start: IllegalStateException or SecurityException, by Android version.
            if (resuming) {
                run.resumed(clock(), slept())
                ProbeLog.log("P6", "the app had died (${StreamRun.lastExit(this)})")
            }
            run.ended = if (resuming) "Android restarted the app but refused the service" else "Android refused to start the service"
            StreamRun.save(run)
            ProbeLog.log("P6", "${run.ended}: ${error.javaClass.simpleName}")
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        synchronized(lock) {
            stats = run
            if (resuming) {
                run.resumed(clock(), slept())
                run.cause("app restarted by Android")
            }
        }
        if (resuming) ProbeLog.log("P6", "Android restarted the app after it died (${StreamRun.lastExit(this)})")
        if (run.labels["wake"] == WAKE_LABEL) holdAwake(run)
        watch()
        change { }
        thread(name = "p6-stream") { work(run.labels["mode"]) }
        return START_STICKY
    }

    private fun newRun(old: StreamStats?): StreamStats {
        if (old != null && old.ended == null) {
            ProbeLog.log("P6", "the run before this one never finished (last exit: ${StreamRun.lastExit(this)})")
            StreamRun.logSummary(old)
        }
        val planned = if (StreamRun.trial) 30 * 60_000L else 12 * StreamStats.HOUR_MS
        return StreamStats(clock(), planned).apply {
            labels["mode"] = StreamRun.mode
            labels["type"] = StreamRun.type
            labels["battery"] = StreamRun.batteryState(this@StreamService)
            if (StreamRun.wakeLock) labels["wake"] = WAKE_LABEL
            ProbeLog.log("P6", "run started: ${labels.values.joinToString(" · ")}, planned ${span(planned)}, battery ${batteryPercent()}%")
            if (Build.VERSION.SDK_INT < 34) ProbeLog.log("P6", "Android below 14: the service type has no effect here")
        }
    }

    private fun serviceType(name: String?) = if (Build.VERSION.SDK_INT < 34) 0 else when (name) {
        StreamRun.SPECIAL -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
    }

    @SuppressLint("WakelockTimeout")
    private fun holdAwake(run: StreamStats) {
        wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "probe:p6").apply {
            setReferenceCounted(false)
            acquire((run.plannedMs - run.elapsed).coerceAtLeast(0) + 10 * 60_000L)
        }
    }

    /** Runs `edit` on the stats at the present time, saves, and logs hours as they complete. */
    private fun change(edit: (StreamStats) -> Unit) {
        val lines = mutableListOf<String>()
        val over = synchronized(lock) {
            val run = stats ?: return
            if (stopped) return
            run.advance(clock(), slept())
            edit(run)
            val complete = (run.elapsed / StreamStats.HOUR_MS).toInt()
            if (complete > run.loggedHours) {
                val battery = StreamRun.batteryState(this)
                if (battery != run.labels["battery"]) {
                    run.cause("battery setting became: $battery")
                    run.labels["battery"] = "battery setting changed"
                }
                for (hour in run.loggedHours until minOf(complete, run.hourCount)) {
                    run.battery(hour, batteryPercent())
                    lines.add(run.hourLine(hour))
                }
                run.loggedHours = complete
            }
            StreamRun.save(run)
            run.elapsed >= run.plannedMs
        }
        lines.forEach { ProbeLog.log("P6", it) }
        if (over) finish(StreamStats.REACHED)
    }

    /** Ends the run on purpose. Anything else leaves it open, which reads as unfinished. */
    private fun finish(reason: String) {
        val run = synchronized(lock) {
            val run = stats
            if (run == null || stopped) null else {
                run.advance(clock(), slept())
                run.ended = reason
                if (run.elapsed % StreamStats.HOUR_MS != 0L) run.battery(run.hourCount - 1, batteryPercent())
                StreamRun.save(run)
                stopped = true
                run
            }
        }
        if (run != null) {
            // The planned end falls a moment into the next hour, which says nothing.
            if (run.loggedHours < run.hourCount && (run.loggedHours == 0 || run.elapsed % StreamStats.HOUR_MS > 60_000)) ProbeLog.log("P6", run.hourLine(run.hourCount - 1))
            StreamRun.logSummary(run)
        }
        main.post {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
    }

    // --- the connection -------------------------------------------------

    private fun work(mode: String?) {
        while (!stopped) {
            var cause = try {
                if (mode == StreamRun.STREAM) stream() else keepAlive()
                "closed by the other end"
            } catch (error: Dropped) {
                error.message!!
            } catch (error: Exception) {
                causeOf(error)
            }
            if (stopped) return
            val wasConnected: Boolean
            synchronized(lock) {
                closeSocket()
                cause = dropCause ?: cause
                dropCause = null
                wasConnected = connected
                connected = false
            }
            down(cause, wasConnected)
            wake.tryAcquire(backoff.next(), TimeUnit.MILLISECONDS)
            wake.drainPermits()
        }
    }

    private fun down(cause: String, wasConnected: Boolean) {
        change {
            it.set(StreamStats.Flag.CONNECTED, false)
            it.count(if (wasConnected) StreamStats.Field.DROPS else StreamStats.Field.FAILED_TRIES)
            it.cause((if (wasConnected) "dropped: " else "failed try: ") + cause)
        }
        // One line per outage: a night without the computer is a thousand tries.
        failedSince++
        if (!outageLogged) {
            outageLogged = true
            ProbeLog.log("P6", if (wasConnected) "connection lost: $cause" else "cannot connect: $cause")
            show("not connected ($cause)")
        }
    }

    private fun up() {
        change {
            it.set(StreamStats.Flag.CONNECTED, true)
        }
        synchronized(lock) { connected = true }
        if (outageLogged) ProbeLog.log("P6", "connected again after $failedSince tries") else ProbeLog.log("P6", "connected")
        outageLogged = false
        failedSince = 0
        show("connected")
    }

    private fun open(origin: String?): PlainHttp {
        if (origin == null) throw Dropped("no address entered")
        return PlainHttp.open(origin, CONNECT_MS) { raw ->
            synchronized(lock) {
                if (stopped) throw EOFException()
                openSocket = raw
            }
        }
    }

    private fun stream() {
        val http = open(ProbeSettings.streamOrigin)
        val answer = http.get("/stream", "text/event-stream", CONNECT_MS)
        if (answer.status != 200) throw Dropped("HTTP ${answer.status}")
        if (!answer.contentType.startsWith("text/event-stream")) throw Dropped("not an event stream")
        val parser = SseParser()
        val buffer = ByteArray(8192)
        var interval = 25_000L
        var greeted = false
        while (!stopped) {
            val count = try {
                answer.body.read(buffer)
            } catch (_: SocketTimeoutException) {
                throw Dropped("silent for ${span(3 * interval)}")
            }
            if (count < 0) return
            for (event in parser.feed(buffer, count)) {
                val data = JSONObject(event.data)
                when (event.name) {
                    "hello" -> {
                        interval = data.getLong("interval").coerceIn(1_000, 600_000)
                        http.readTimeout((3 * interval).toInt())
                        change {
                            it.hello(data.getString("run").take(32), data.getLong("t"), data.getLong("seq"), data.getLong("n"), interval, data.getLong("stall"))
                        }
                        greeted = true
                        up()
                    }
                    "beat" -> if (greeted) {
                        change { it.beat(data.getLong("t"), data.getLong("seq"), data.getLong("stall")) }
                        // Only a connection that lasted: one that dies at once must keep backing off.
                        backoff.reset()
                    }
                    "notice" -> if (greeted) change { it.notice(data.getLong("t"), data.getLong("n")) }
                }
            }
        }
    }

    private fun keepAlive() {
        val http = open(ProbeSettings.origin)
        var due = clock()
        var first = true
        while (!stopped) {
            val answer = http.get("/healthz", "application/json", CONNECT_MS)
            if (answer.status != 200) throw Dropped("HTTP ${answer.status}")
            answer.drain()
            if (first) up() else backoff.reset()
            first = false
            val late = clock() - due
            change { it.answered(late) }
            if (!answer.keepAlive) return
            due += KEEP_ALIVE_MS
            if (due < clock()) due = clock()
            while (!stopped && synchronized(lock) { openSocket != null } && due > clock()) {
                wake.tryAcquire(due - clock(), TimeUnit.MILLISECONDS)
            }
        }
    }

    private fun causeOf(error: Exception) = when (error) {
        is SocketTimeoutException -> "no answer in time"
        is UnknownHostException -> "name not found"
        is ConnectException, is NoRouteToHostException -> "not reachable"
        is SSLHandshakeException -> "TLS handshake"
        is EOFException -> "closed by the other end"
        is SocketException, is SSLException -> "connection reset"
        else -> error.javaClass.simpleName
    }

    /** Call with `lock` held. Closing can touch the network, which the main thread may not. */
    private fun closeSocket() {
        val raw = openSocket ?: return
        openSocket = null
        thread(name = "p6-close") {
            try {
                raw.close()
            } catch (_: IOException) {
            }
        }
    }

    private fun drop(cause: String) {
        synchronized(lock) {
            if (openSocket != null) dropCause = cause
            closeSocket()
        }
        retryNow()
    }

    private fun retryNow() {
        backoff.reset()
        wake.release()
    }

    // --- what the phone does meanwhile ------------------------------------

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = change { readPhone(it) }
    }

    private fun readPhone(run: StreamStats) {
        val power = getSystemService(PowerManager::class.java)
        run.set(StreamStats.Flag.SCREEN_ON, power.isInteractive)
        run.set(StreamStats.Flag.DOZE, power.isDeviceIdleMode)
        run.lightDozeReadable = Build.VERSION.SDK_INT >= 33
        run.set(StreamStats.Flag.LIGHT_DOZE, Build.VERSION.SDK_INT >= 33 && power.isDeviceLightIdleMode)
        run.set(StreamStats.Flag.CHARGING, getSystemService(BatteryManager::class.java).isCharging)
        val saver = if (power.isPowerSaveMode) "on" else null
        if (saver != null && run.labels.put("saver", "battery saver on") == null) run.cause("battery saver on")
    }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            val before = this@StreamService.network // privacy-check: ok
            this@StreamService.network = network // privacy-check: ok
            if (before != null && before != network) drop("network switched") else retryNow()
        }

        override fun onLost(network: Network) {
            if (network != this@StreamService.network) return // privacy-check: ok
            this@StreamService.network = null // privacy-check: ok
            label("no network")
            drop("network lost")
        }

        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            val names = listOf(
                NetworkCapabilities.TRANSPORT_VPN to "vpn",
                NetworkCapabilities.TRANSPORT_WIFI to "wifi",
                NetworkCapabilities.TRANSPORT_CELLULAR to "mobile",
                NetworkCapabilities.TRANSPORT_ETHERNET to "ethernet",
            ).filter { capabilities.hasTransport(it.first) }.joinToString("+") { it.second }
            label(names.ifEmpty { "other network" })
        }

        override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
            change { it.set(StreamStats.Flag.BLOCKED, blocked) }
            if (!blocked && !isConnected()) retryNow()
        }
    }

    private fun isConnected() = synchronized(lock) { connected }

    /** Under a VPN the connection may well survive this, so it is counted, not cut. */
    private fun label(now: String) {
        val before = networkLabel
        if (now == before) return
        networkLabel = now
        change {
            if (before != null) it.count(StreamStats.Field.NET_CHANGES)
            it.cause("network: $now")
        }
        if (before != null && !isConnected()) retryNow()
    }

    private fun watch() {
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
            addAction(BatteryManager.ACTION_CHARGING)
            addAction(BatteryManager.ACTION_DISCHARGING)
            addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
            addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
            if (Build.VERSION.SDK_INT >= 33) addAction(PowerManager.ACTION_DEVICE_LIGHT_IDLE_MODE_CHANGED)
        }
        ContextCompat.registerReceiver(this, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(networkCallback, main)
        watching = true
        change { readPhone(it) }
    }

    // --- service callbacks --------------------------------------------------

    override fun onTimeout(startId: Int) = timedOut("one argument")

    override fun onTimeout(startId: Int, fgsType: Int) = timedOut("type $fgsType")

    private fun timedOut(which: String) {
        ProbeLog.log("P6", "Android called onTimeout ($which)")
        finish("Android's time limit for this service type")
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        ProbeLog.log("P6", "the app was swiped away")
        change { it.cause("app swiped away") }
    }

    override fun onDestroy() {
        if (!stopped && stats != null) {
            change {
                it.set(StreamStats.Flag.CONNECTED, false)
                it.cause("service destroyed by Android")
            }
            ProbeLog.log("P6", "Android destroyed the service; the run is unfinished")
        }
        stopped = true
        running = false
        if (watching) {
            unregisterReceiver(receiver)
            getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networkCallback)
        }
        synchronized(lock) { closeSocket() }
        wake.release()
        wakeLock?.release()
        super.onDestroy()
    }

    private fun show(state: String) = main.post {
        if (!stopped) getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification(state))
    }

    private fun notification(state: String): Notification {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Connection test", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(
            this, 0, Intent(this, StreamService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Connection test (P6)")
            .setContentText(state)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .addAction(0, "Stop the test", stop)
            .build()
    }

    private fun batteryPercent() =
        getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)

    companion object {
        private const val ACTION_STOP = "stop"
        private const val CHANNEL = "p6"
        private const val NOTIFICATION = 6
        private const val CONNECT_MS = 15_000
        private const val KEEP_ALIVE_MS = 25_000L
        private const val WAKE_LABEL = "PROCESSOR KEPT AWAKE"

        var running = false
            private set

        private fun clock() = SystemClock.elapsedRealtime()

        private fun slept() = SystemClock.elapsedRealtime() - SystemClock.uptimeMillis()

        /**
         * Call from a visible Activity. A plain start, not startForegroundService():
         * that one crashes the app when the foreground step is then refused.
         */
        fun start(context: Context) {
            context.startService(Intent(context, StreamService::class.java))
        }

        fun stop(context: Context) {
            context.startService(Intent(context, StreamService::class.java).setAction(ACTION_STOP))
        }
    }
}
