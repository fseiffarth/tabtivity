package probe.shell.voice

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.media.AudioManager
import android.os.Build
import androidx.annotation.RequiresApi
import probe.shell.core.Probe
import probe.shell.core.ProbeAction
import probe.shell.core.ProbeLog
import java.util.Locale

private const val P9 = "P9"
private const val UTTERANCES = 3
private const val BEFORE_MS = 5_000L
private const val AFTER_MS = 10_000L

fun bluetoothProbe() = Probe(
    id = P9,
    title = "Bluetooth: music and headset buttons",
    steps = listOf(
        "In a car, do all of this only while parked.",
        "Connect Bluetooth earbuds or the car. Allow \"Nearby devices\" when asked.",
        "Start music in your music app, so you hear it over Bluetooth. Come back here.",
        "Tap \"Listen while music plays\" and pick the first line. Speak when the box says so. Note what the music does.",
        "Do it again with each other line. Start the music again first if it stopped.",
        "For the buttons: play music in your music app for a few seconds, pause it there, come back here.",
        "Tap \"Test the headset buttons\". Press play/pause, next and previous on the earbuds or steering wheel, a few times in each part.",
        "Add a note if your music started when you pressed a button.",
    ),
    pass = "the music plays on over Bluetooth while the phone listens, and the buttons reach the app while only the speech engine speaks",
    actions = listOf(
        ProbeAction("Listen while music plays", ::pickListening),
        ProbeAction("Test the headset buttons", ::testButtons),
        ProbeAction("Stop") { VoiceRuns.stop() },
    ),
    status = { VoiceRuns.status(P9) },
)

private class Way(val name: String, val onDevice: Boolean, val fed: Boolean = false, val focus: Boolean = false)

private fun pickListening(activity: Activity) {
    if (!allowed(activity, P9, Manifest.permission.RECORD_AUDIO, Manifest.permission.BLUETOOTH_CONNECT)) return
    val ways = recognizerChoices(activity).flatMap { (name, onDevice) ->
        listOfNotNull(
            Way("$name, its own microphone", onDevice),
            if (feedPossible()) Way("$name, fed by the app's recording", onDevice, fed = true) else null,
            Way("$name, app holds the audio focus", onDevice, focus = true),
        )
    }
    if (!feedPossible()) ProbeLog.log(P9, "a recording cannot be handed to the recognizer before Android 13")
    if (ways.isEmpty()) {
        ProbeLog.log(P9, "this phone offers no speech recognizer")
        return tell(activity, "This phone has no speech recognizer")
    }
    choose(activity, "Which way?", ways.map { it.name to { listen(activity, it) } })
}

private fun listen(activity: Activity, way: Way) {
    VoiceRuns.start(activity, P9, "Music and ${way.name}", limitMs = 4 * 60_000L) { run ->
        val app = activity.applicationContext
        val watch = AudioWatch(app, run)
        val output = watch.bluetoothOutput()
        when {
            output == null -> return@start run.finish("not measured: no Bluetooth headset, speaker or car is connected for music")
            !watch.audio.isMusicActive -> return@start run.finish("not measured: no music is playing. Start it in your music app first")
        }
        run.log("Bluetooth output: $output")
        run.show("Keep quiet for a moment and listen to the music.")
        val language = if (Locale.getDefault().language == "de") GERMAN else ENGLISH
        run.after(BEFORE_MS) {
            val before = watch.phase("listening")
            watch.forgetCaptures()
            val letFocusGo = if (way.focus) holdFocus(run, watch.audio, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK) else null
            val hooks = ListenHooks(run, watch, way, language, activity) { utterances, trouble, feed ->
                val during = watch.phase("after")
                letFocusGo?.invoke()
                val inputs = watch.otherInputs.joinToString("+").ifEmpty { "not seen" }
                run.show("Keep quiet again and listen to the music.")
                run.after(AFTER_MS) {
                    val after = watch.phase("end")
                    run.finish(
                        listOfNotNull(
                            "${way.name}, $output",
                            "before: $before",
                            "during: $during",
                            "after: $after",
                            "recognizer's microphone: $inputs",
                            feed?.let { "own recording $it" },
                            summaryOf(utterances, prompted = false),
                            trouble?.let { "ended early: $it" },
                        ).joinToString("; "),
                        "What did the music do while the phone listened?",
                        listOf("Played on as before", "Got quieter", "Paused, then came back", "Stopped", "Sounded like a phone call"),
                    )
                }
            }
            RecognitionLoop(app, run, LoopSpec(language, way.onDevice, UTTERANCES), hooks).start()
        }
    }
}

private class ListenHooks(
    private val run: VoiceRun,
    private val watch: AudioWatch,
    private val way: Way,
    private val language: String,
    activity: Activity,
    private val done: (List<Utterance>, String?, feed: String?) -> Unit,
) : LoopHooks() {
    private val app = activity.applicationContext
    private var closeFeed: (() -> Long)? = null
    private var mostTaken = 0L

    override fun prepare(intent: Intent) {
        if (way.fed && feedPossible()) feed(intent)
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun feed(intent: Intent) {
        val feed = MicFeed(app, run) { watch.ownSessions += it }
        feed.addTo(intent)
        val close: () -> Long = feed::close
        closeFeed = close
        // The end of the recording, for a recognizer that waits for one.
        run.after(FEED_MS) { if (closeFeed === close) endFeed() }
    }

    private fun endFeed() {
        closeFeed?.let { mostTaken = maxOf(mostTaken, it()) }
        closeFeed = null
    }

    override fun ready(number: Int) = run.show("SPEAK NOW ($number of $UTTERANCES)\n\n${sentence(language, number)}")

    override fun over(utterance: Utterance) {
        endFeed()
        run.show("Wait…")
    }

    override fun finished(utterances: List<Utterance>, trouble: String?) =
        done(utterances, trouble, if (way.fed) feedVerdict(mostTaken, watch.otherCapture) else null)

    private companion object {
        const val FEED_MS = 12_000L
    }
}
