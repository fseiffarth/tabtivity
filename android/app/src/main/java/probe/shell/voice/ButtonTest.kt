package probe.shell.voice

import android.app.Activity
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import androidx.core.content.IntentCompat
import probe.shell.core.ProbeLog
import java.util.Locale
import kotlin.math.PI
import kotlin.math.sin

private const val PART_MS = 25_000L

/**
 * Android sends media buttons to the app that played audio last, and speech is
 * played by the engine, not by this app. So speech comes first, right after
 * the music app was the last player: a sound of the app's own would count on.
 */
private enum class Part(val label: String, val says: String) {
    SPEECH("only the speech engine speaks", "The voice is speaking."),
    SILENCE("the app plays silence", "It is quiet now. That is meant to be."),
    TONE("the app plays a quiet tone", "There is a quiet hum."),
}

fun testButtons(activity: Activity) {
    choose(
        activity,
        "Did you just play music in your music app and pause it there?",
        listOf(
            "Yes, start the test" to { runButtons(activity) },
            "No, I do that first" to { ProbeLog.log("P9", "button test put off: music has to be played first") },
        ),
    )
}

private fun runButtons(activity: Activity) {
    VoiceRuns.start(activity, "P9", "Headset buttons", limitMs = 3 * 60_000L) { run ->
        val app = activity.applicationContext
        val watch = AudioWatch(app, run)
        val output = watch.bluetoothOutput()
        run.log("Bluetooth output: ${output ?: "none"}")
        if (watch.audio.isMusicActive) return@start run.finish("not measured: pause the music in your music app first")

        run.show("Starting the speech engine…")
        Speaker(app, run) { speaker ->
            val test = ButtonTest(activity, run, speaker, output)
            holdFocus(run, watch.audio, AudioManager.AUDIOFOCUS_GAIN)
            test.start()
        }
    }
}

private class ButtonTest(
    activity: Activity,
    private val run: VoiceRun,
    private val speaker: Speaker?,
    private val output: String?,
) {
    private var part = Part.SPEECH
    private val presses = Part.entries.associateWith { linkedMapOf<String, Int>() }
    private val measured = mutableSetOf<Part>()
    private var track: AudioTrack? = null
    private val session = MediaSession(activity.applicationContext, "probe-buttons")

    init {
        run.onRelease {
            session.isActive = false
            session.release()
        }
        run.onRelease { silence() }
    }

    fun start() {
        session.setCallback(object : MediaSession.Callback() {
            override fun onMediaButtonEvent(intent: Intent): Boolean {
                val key = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
                run.guarded { pressed(key) }
                return true
            }
        }, Handler(Looper.getMainLooper()))
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_STOP,
                )
                .setState(PlaybackState.STATE_PLAYING, 0, 1f)
                .build(),
        )
        session.isActive = true
        begin(Part.SPEECH)
    }

    private fun pressed(event: KeyEvent?) {
        val down = event?.action == KeyEvent.ACTION_DOWN
        val name = event?.let { KeyEvent.keyCodeToString(it.keyCode).removePrefix("KEYCODE_") } ?: "no key"
        run.log("button $name ${if (down) "down" else "up"} while ${part.label}")
        if (!down || (event?.repeatCount ?: 0) > 0) return
        presses.getValue(part).merge(name, 1, Int::plus)
        show()
    }

    private fun show() {
        val seen = presses.getValue(part)
        run.show(
            "Part ${part.ordinal + 1} of ${Part.entries.size}: ${part.says}\n\n" +
                "Press play/pause, next and previous on the headset or steering wheel, each twice.\n\n" +
                "Reached the app: ${counts(seen)}",
        )
    }

    private fun counts(seen: Map<String, Int>) = seen.entries.joinToString { "${it.key} x${it.value}" }.ifEmpty { "nothing yet" }

    private fun begin(next: Part) {
        part = next
        run.log("part: ${next.label}")
        val works = when (next) {
            Part.SPEECH -> speaker != null && (speaker.use(Locale.getDefault().toLanguageTag()) || speaker.use(ENGLISH)).also { if (it) speak() }
            Part.SILENCE -> play(loudness = 0.0)
            Part.TONE -> play(loudness = 0.02)
        }
        if (!works) {
            run.log("part skipped: no sound could be made")
            return after(next)
        }
        measured += next
        show()
        run.after(PART_MS) { after(next) }
    }

    private fun after(done: Part) {
        if (done == Part.SPEECH) speaker?.shutdown()
        silence()
        val next = Part.entries.getOrNull(done.ordinal + 1)
        if (next != null) return begin(next)
        run.finish(
            (
                listOf("headset ${output ?: "NOT connected over Bluetooth"}") +
                    Part.entries.map { "${it.label}: " + if (it in measured) counts(presses.getValue(it)).replace("nothing yet", "no button arrived") else "not measured" }
                ).joinToString("; "),
            "Did your music app react to the buttons?",
            listOf("Never", "Only while the voice spoke", "In other parts too", "Did not notice"),
        )
    }

    private fun speak() {
        if (part != Part.SPEECH) return
        speaker?.say("This is the speech engine. Please press the buttons on your headset now.") { ok, _ ->
            if (ok) speak() else if (part == Part.SPEECH) run.log("the speech engine failed")
        }
    }

    private fun play(loudness: Double): Boolean {
        val samples = ShortArray(RATE) { (sin(2 * PI * 220 * it / RATE) * loudness * Short.MAX_VALUE).toInt().toShort() }
        val fresh = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build(),
            )
            .setAudioFormat(
                AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build(),
            )
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(samples.size * 2)
            .build()
        track = fresh
        if (fresh.write(samples, 0, samples.size) != samples.size) return false
        fresh.setLoopPoints(0, samples.size, -1)
        fresh.play()
        return true
    }

    private fun silence() {
        track?.release()
        track = null
    }

    private companion object {
        const val RATE = 44_100
    }
}
