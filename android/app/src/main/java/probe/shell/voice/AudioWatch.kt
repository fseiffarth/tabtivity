package probe.shell.voice

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothA2dp
import android.bluetooth.BluetoothHeadset
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.media.AudioRecordingConfiguration
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat

/**
 * Logs what the phone's audio does during a run and tallies it by phase.
 * Other apps' recordings and players arrive without their names; the device,
 * the source and whether Android mutes them are there.
 */
class AudioWatch(private val context: Context, private val run: VoiceRun) {
    val audio: AudioManager = context.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var a2dp: BluetoothA2dp? = null
    private var recordings: String? = null
    private var players: String? = null
    private var musicWasActive: Boolean? = null
    private var tally = AudioTally()

    /** The app's own AudioRecords, to tell them from the recognizer's. */
    val ownSessions = mutableSetOf<Int>()
    var otherCapture = false
        private set
    var otherCaptureMuted = false
        private set
    val otherInputs = linkedSetOf<String>()

    init {
        val devices = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = run.log("audio devices added: ${names(added)}")
            override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = run.log("audio devices removed: ${names(removed)}")
        }
        audio.registerAudioDeviceCallback(devices, main)
        run.onRelease { audio.unregisterAudioDeviceCallback(devices) }

        val communication = AudioManager.OnCommunicationDeviceChangedListener { device ->
            run.log("communication device: ${device?.let { deviceName(it.type) } ?: "none"}")
        }
        audio.addOnCommunicationDeviceChangedListener(context.mainExecutor, communication)
        run.onRelease { audio.removeOnCommunicationDeviceChangedListener(communication) }

        val mode = AudioManager.OnModeChangedListener { run.log("audio mode: ${modeName(it)}") }
        audio.addOnModeChangedListener(context.mainExecutor, mode)
        run.onRelease { audio.removeOnModeChangedListener(mode) }

        val recording = object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) = run.guarded { seeRecordings(configs) }
        }
        audio.registerAudioRecordingCallback(recording, main)
        run.onRelease { audio.unregisterAudioRecordingCallback(recording) }

        val playback = object : AudioManager.AudioPlaybackCallback() {
            override fun onPlaybackConfigChanged(configs: List<AudioPlaybackConfiguration>) = run.guarded { seePlayers(configs) }
        }
        audio.registerAudioPlaybackCallback(playback, main)
        run.onRelease { audio.unregisterAudioPlaybackCallback(playback) }

        watchBluetooth()
        seePlayers(audio.activePlaybackConfigurations)
        seeRecordings(audio.activeRecordingConfigurations)
        sample()
    }

    private fun names(devices: Array<out AudioDeviceInfo>) =
        devices.map { deviceName(it.type) + if (it.isSink) " out" else " in" }.distinct().joinToString()

    private fun seeRecordings(configs: List<AudioRecordingConfiguration>) {
        val text = configs.joinToString { config ->
            val own = config.clientAudioSessionId in ownSessions
            val input = deviceName(config.audioDevice?.type)
            if (!own) {
                otherCapture = true
                otherInputs += input
                if (config.isClientSilenced) otherCaptureMuted = true
            }
            "${if (own) "own" else "other app"} ${sourceName(config.clientAudioSource)} from $input${if (config.isClientSilenced) " MUTED by Android" else ""}"
        }
        if (text != recordings && (recordings != null || text.isNotEmpty())) run.log("recording now: ${text.ifEmpty { "nobody" }}")
        recordings = text
    }

    private fun seePlayers(configs: List<AudioPlaybackConfiguration>) {
        val text = configs.map { it.audioAttributes.usageName() }.groupingBy { it }.eachCount()
            .entries.sortedBy { it.key }.joinToString { "${it.key} x${it.value}" }
        if (text != players) run.log("playing now: ${text.ifEmpty { "nobody" }}")
        players = text
    }

    private fun AudioAttributes.usageName() = when (usage) {
        AudioAttributes.USAGE_MEDIA -> "media"
        AudioAttributes.USAGE_ASSISTANCE_SONIFICATION -> "interface sound"
        AudioAttributes.USAGE_ASSISTANT -> "assistant"
        AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE -> "navigation"
        AudioAttributes.USAGE_VOICE_COMMUNICATION -> "call"
        AudioAttributes.USAGE_UNKNOWN -> "unknown use"
        else -> "use $usage"
    }

    private fun watchBluetooth() {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = run.guarded {
                when (intent.action) {
                    AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED -> run.log(
                        "SCO audio: " + when (intent.getIntExtra(AudioManager.EXTRA_SCO_AUDIO_STATE, -1)) {
                            AudioManager.SCO_AUDIO_STATE_CONNECTED -> "connected"
                            AudioManager.SCO_AUDIO_STATE_CONNECTING -> "connecting"
                            AudioManager.SCO_AUDIO_STATE_DISCONNECTED -> "disconnected"
                            else -> "error"
                        },
                    )
                    BluetoothA2dp.ACTION_PLAYING_STATE_CHANGED -> run.log(
                        "A2DP " + if (intent.getIntExtra(BluetoothProfile.EXTRA_STATE, -1) == BluetoothA2dp.STATE_PLAYING) "playing" else "not playing",
                    )
                    BluetoothHeadset.ACTION_AUDIO_STATE_CHANGED -> run.log(
                        "headset call audio: " + when (intent.getIntExtra(BluetoothProfile.EXTRA_STATE, -1)) {
                            BluetoothHeadset.STATE_AUDIO_CONNECTED -> "connected"
                            BluetoothHeadset.STATE_AUDIO_CONNECTING -> "connecting"
                            else -> "disconnected"
                        },
                    )
                }
            }
        }
        val filter = IntentFilter(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED)
        filter.addAction(BluetoothA2dp.ACTION_PLAYING_STATE_CHANGED)
        filter.addAction(BluetoothHeadset.ACTION_AUDIO_STATE_CHANGED)
        // Exported, or broadcasts from the Bluetooth process never arrive; only the system may send these.
        ContextCompat.registerReceiver(context, receiver, filter, null, main, ContextCompat.RECEIVER_EXPORTED)
        run.onRelease { context.unregisterReceiver(receiver) }

        if (!bluetoothReadable()) {
            run.log("no Bluetooth permission: A2DP state is not read")
            return
        }
        val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter ?: return
        val service = object : BluetoothProfile.ServiceListener {
            override fun onServiceConnected(profile: Int, proxy: BluetoothProfile) {
                if (run.active) a2dp = proxy as BluetoothA2dp else adapter.closeProfileProxy(profile, proxy)
            }

            override fun onServiceDisconnected(profile: Int) {
                a2dp = null
            }
        }
        adapter.getProfileProxy(context, service, BluetoothProfile.A2DP)
        run.onRelease {
            a2dp?.let { adapter.closeProfileProxy(BluetoothProfile.A2DP, it) }
            a2dp = null
        }
    }

    private fun bluetoothReadable() =
        context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    private fun a2dpPlaying(): Boolean? {
        val proxy = a2dp ?: return null
        return try {
            proxy.connectedDevices.any { proxy.isA2dpPlaying(it) }
        } catch (_: SecurityException) {
            null
        }
    }

    @Suppress("DEPRECATION") // isBluetoothScoOn is the only reading that covers other apps' calls to it.
    private fun sample() {
        val music = audio.isMusicActive
        if (music != musicWasActive) run.log("music ${if (music) "active" else "not active"}")
        musicWasActive = music
        tally.add(music, a2dpPlaying(), audio.isBluetoothScoOn, modeName(audio.mode))
        run.after(SAMPLE_MS) { sample() }
    }

    /** Ends the phase and returns what was seen in it. */
    fun phase(next: String): AudioTally {
        run.log("phase: $next")
        val seen = tally
        tally = AudioTally()
        return seen
    }

    /** Forgets recordings seen so far, so only those of the coming phase count. */
    fun forgetCaptures() {
        otherCapture = false
        otherCaptureMuted = false
        otherInputs.clear()
    }

    fun bluetoothOutput(): String? = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        .firstOrNull { isBluetoothOutput(it.type) }?.let { deviceName(it.type) }

    private companion object {
        const val SAMPLE_MS = 250L
    }
}

/** Audio focus until the returned call or the end of the run. Only its holder is told when another app takes it. */
fun holdFocus(run: VoiceRun, audio: AudioManager, gain: Int): () -> Unit {
    val request = AudioFocusRequest.Builder(gain)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build())
        .setOnAudioFocusChangeListener { run.log("audio focus ${focusName(it)}") }
        .build()
    val granted = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    run.log("audio focus ${if (granted) "granted" else "refused"}")
    val release = { audio.abandonAudioFocusRequest(request); Unit }
    run.onRelease(release)
    return release
}
