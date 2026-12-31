package probe.shell.voice

import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.speech.ModelDownloadListener
import android.speech.RecognitionService
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import androidx.annotation.RequiresApi
import probe.shell.background.MicService
import probe.shell.core.Probe
import probe.shell.core.ProbeAction
import probe.shell.core.ProbeLog

private const val P8 = "P8"
private const val UTTERANCES = 8

fun speechProbe() = Probe(
    id = P8,
    title = "Speech recognition and voices",
    steps = listOf(
        "Tap \"Check languages\". If German or English is missing on the phone, tap \"Get a language\" and check again later.",
        "Turn the media volume up. Tap \"Read sentences aloud\" and pick German. Read each sentence when the box says so.",
        "Listen for a beep each time it starts to listen. Answer the question at the end.",
        "Do the same for English. If two recognizers are offered, do both.",
        "Tap \"Same with the screen off\". Press the power button when told. A voice then says when to speak. Leave the screen off until it says it has finished.",
        "Tap \"List voices\", then \"Play voices\". Add a note on which voices sound good.",
        "Last: tap \"Record sequences, words included\" once per language and read the sentences. Your words go into the report.",
    ),
    pass = "every sentence gets a final result in both languages, it is soon ready for the next one, and the same works with the screen off",
    actions = listOf(
        ProbeAction("Check languages", ::checkLanguages),
        ProbeAction("Get a language (download)", ::askDownload),
        ProbeAction("Read sentences aloud") { pickRun(it, P8, ::readSentences) },
        ProbeAction("Same with the screen off") { pickRun(it, P8, ::screenOff) },
        ProbeAction("Record sequences, words included", ::askRecording),
        ProbeAction("List voices", ::listVoices),
        ProbeAction("Play voices", ::playVoices),
        ProbeAction("Stop") { VoiceRuns.stop() },
    ),
    status = { VoiceRuns.status(P8) },
)

/** Language and recognizer, of those this phone has. */
fun pickRun(activity: Activity, probe: String, start: (Activity, String, Boolean) -> Unit) {
    if (!microphoneAllowed(activity, probe)) return
    val recognizers = recognizerChoices(activity)
    if (recognizers.isEmpty()) {
        ProbeLog.log(probe, "this phone offers no speech recognizer")
        return tell(activity, "This phone has no speech recognizer")
    }
    choose(
        activity,
        "Which one?",
        listOf(GERMAN, ENGLISH).flatMap { language ->
            recognizers.map { (name, onDevice) ->
                "${languageName(language)}, $name" to { start(activity, language, onDevice) }
            }
        },
    )
}

private fun kind(onDevice: Boolean) = if (onDevice) "on-device" else "default recognizer"

private fun readSentences(activity: Activity, language: String, onDevice: Boolean) =
    sentenceRun(activity, language, onDevice, includeWords = false)

private fun askRecording(activity: Activity) {
    if (!microphoneAllowed(activity, P8)) return
    AlertDialog.Builder(activity)
        .setTitle("Record your words?")
        .setMessage(
            "This run writes the words it hears into the log, and they go into the report you send. " +
                "Read only the sentences shown, and make sure nobody else is talking.",
        )
        .setPositiveButton("Record my words") { _, _ ->
            pickRun(activity, P8) { screen, language, onDevice -> sentenceRun(screen, language, onDevice, includeWords = true) }
        }
        .setNegativeButton("Cancel", null)
        .show()
}

private fun sentenceRun(activity: Activity, language: String, onDevice: Boolean, includeWords: Boolean) {
    val name = "${languageName(language)}, ${kind(onDevice)}" + if (includeWords) ", WORDS INCLUDED" else ""
    VoiceRuns.start(activity, P8, name, limitMs = 6 * 60_000L) { run ->
        val spec = LoopSpec(language, onDevice, UTTERANCES, includeWords)
        fun waitText(number: Int) = "Wait… ($number of $UTTERANCES)\n\nNext: ${sentence(language, number)}"
        run.show(waitText(1))
        RecognitionLoop(activity.applicationContext, run, spec, object : LoopHooks() {
            override fun ready(number: Int) = run.show("SPEAK NOW ($number of $UTTERANCES)\n\n${sentence(language, number)}")

            override fun over(utterance: Utterance) = run.show(waitText(minOf(utterance.number + 1, UTTERANCES)))

            override fun finished(utterances: List<Utterance>, trouble: String?) = run.finish(
                "$name: ${summaryOf(utterances, prompted = false)}${trouble?.let { "; ended early: $it" }.orEmpty()}",
                "Did you hear a beep when it started to listen?",
                listOf("Every time", "Sometimes", "Never"),
            )
        }).start()
    }
}

/** The last pauses are long: a phone left alone for a while is stricter than one just locked. */
private val screenOffPauses = listOf(0L, 0L, 0L, 20_000L, 60_000L, 120_000L)

private fun screenOff(activity: Activity, language: String, onDevice: Boolean) {
    val name = "Screen off, ${languageName(language)}, ${kind(onDevice)}"
    VoiceRuns.start(activity, P8, name, limitMs = 12 * 60_000L, keepInBackground = true) { run ->
        val app = activity.applicationContext
        if (!MicService.running) {
            MicService.start(activity, "Speech recognition with the screen off")
            run.onRelease { MicService.stop(app) }
        }
        val power = app.getSystemService(PowerManager::class.java)
        val awake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "probe:speech")
        awake.acquire(12 * 60_000L)
        run.onRelease { if (awake.isHeld) awake.release() }
        val watch = AudioWatch(app, run)
        run.show("Getting ready…")
        Speaker(app, run) { speaker ->
            when {
                speaker == null || !speaker.use(language) ->
                    run.finish("not measured: no ${languageName(language)} voice for the spoken prompts")
                else -> awaitService(run) {
                    awaitScreenOff(run, power) { ScreenOffRun(activity, run, language, onDevice, speaker, watch, power).start() }
                }
            }
        }
    }
}

private fun awaitService(run: VoiceRun, deadline: Long = SystemClock.elapsedRealtime() + 5_000, go: () -> Unit) {
    when {
        MicService.running -> go()
        SystemClock.elapsedRealtime() > deadline -> run.finish("not measured: the microphone service did not start")
        else -> run.after(250) { awaitService(run, deadline, go) }
    }
}

private fun awaitScreenOff(
    run: VoiceRun,
    power: PowerManager,
    deadline: Long = SystemClock.elapsedRealtime() + 60_000,
    go: () -> Unit,
) {
    run.show("Press the power button now to turn the screen off.\n\nThen wait for the voice.")
    when {
        !power.isInteractive -> run.after(3_000, go)
        SystemClock.elapsedRealtime() > deadline -> run.finish("not measured: the screen was not turned off")
        else -> run.after(500) { awaitScreenOff(run, power, deadline, go) }
    }
}

private class ScreenOffRun(
    activity: Activity,
    private val run: VoiceRun,
    private val language: String,
    private val onDevice: Boolean,
    private val speaker: Speaker,
    private val watch: AudioWatch,
    private val power: PowerManager,
) : LoopHooks() {
    private val app = activity.applicationContext
    private val keyguard = app.getSystemService(KeyguardManager::class.java)
    private var offAtReady = false
    private var dark = 0
    private var darkAndHeard = 0

    fun start() {
        watch.forgetCaptures()
        RecognitionLoop(app, run, LoopSpec(language, onDevice, screenOffPauses.size, prompted = true), this).start()
    }

    override fun before(number: Int, go: () -> Unit) {
        val pause = screenOffPauses[number - 1]
        if (pause > 0) run.log("waiting ${pause / 1000} s before utterance $number")
        run.after(pause) {
            speaker.say(spokenPrompt(language, number, screenOffPauses.size)) { ok, _ ->
                if (!ok) run.log("the spoken prompt failed")
                run.after(200, go)
            }
        }
    }

    override fun ready(number: Int) {
        offAtReady = !power.isInteractive
    }

    override fun over(utterance: Utterance) {
        val off = offAtReady && !power.isInteractive
        offAtReady = false
        if (off) dark++
        if (off && utterance.heard) darkAndHeard++
        run.log(
            "${utterance.number}: screen ${if (off) "off" else "NOT off all the time"}, " +
                "locked ${keyguard.isKeyguardLocked}, microphone service ${if (MicService.running) "running" else "NOT running"}",
        )
    }

    override fun finished(utterances: List<Utterance>, trouble: String?) {
        val result = listOfNotNull(
            "screen off: $darkAndHeard of $dark utterances recognized while the screen was off",
            "recognizer's microphone ${watch.otherInputs.joinToString("+").ifEmpty { "not seen" }}, muted by Android: ${if (watch.otherCaptureMuted) "yes" else "not seen"}",
            summaryOf(utterances, prompted = true),
            "the app held a wake lock",
            trouble?.let { "ended early: $it" },
        ).joinToString("; ")
        speaker.say(spokenEnd(language)) { _, _ -> run.finish(result) }
    }
}

// Languages

private fun checkLanguages(activity: Activity) {
    ProbeLog.log(P8, "recognition available: ${SpeechRecognizer.isRecognitionAvailable(activity)}, on-device: ${SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)}")
    val services = activity.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
    ProbeLog.log(P8, "recognition services: ${services.joinToString { it.serviceInfo.packageName }.ifEmpty { "none" }}")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
        ProbeLog.log(P8, "installed languages cannot be asked before Android 13; a run shows it")
        return tell(activity, "Android 13 is needed to ask. Start a run instead.")
    }
    VoiceRuns.start(activity, P8, "Check languages", limitMs = 60_000) { run ->
        val questions = recognizerChoices(activity).flatMap { choice -> listOf(GERMAN, ENGLISH).map { choice to it } }
        askSupport(activity, run, questions, mutableListOf())
    }
}

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun askSupport(
    activity: Activity,
    run: VoiceRun,
    questions: List<Pair<Pair<String, Boolean>, String>>,
    answers: MutableList<String>,
) {
    val (choice, language) = questions.firstOrNull()
        ?: return run.finish(answers.joinToString("; ").ifEmpty { "no recognizer to ask" })
    val (name, onDevice) = choice
    val app = activity.applicationContext
    val recognizer = if (onDevice) SpeechRecognizer.createOnDeviceSpeechRecognizer(app) else SpeechRecognizer.createSpeechRecognizer(app)
    run.onRelease { recognizer.destroy() }
    var answered = false
    fun answer(text: String) = run.guarded {
        if (answered) return@guarded
        answered = true
        recognizer.destroy()
        answers += "${languageName(language)}, $name: $text"
        askSupport(activity, run, questions.drop(1), answers)
    }
    run.show("Asking the $name about ${languageName(language)}…")
    recognizer.checkRecognitionSupport(recognitionIntent(language), activity.mainExecutor, object : RecognitionSupportCallback {
        override fun onSupportResult(support: RecognitionSupport) {
            val short = language.substringBefore('-')
            fun List<String>.matching() = filter { it.startsWith(short) }.joinToString(" ").ifEmpty { "none" }
            answer(
                "installed ${support.installedOnDeviceLanguages.matching()}, being installed ${support.pendingOnDeviceLanguages.matching()}, " +
                    "can be installed ${support.supportedOnDeviceLanguages.matching()}, online ${support.onlineLanguages.matching()}",
            )
        }

        override fun onError(error: Int) = answer(speechErrorName(error))
    })
    run.after(10_000) { answer("no answer in 10 s") }
}

private fun askDownload(activity: Activity) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || !SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)) {
        ProbeLog.log(P8, "no on-device recognizer that can be asked for a download")
        return tell(activity, "This phone cannot be asked for a download")
    }
    choose(activity, "Download which language?", listOf(GERMAN, ENGLISH).map { languageName(it) to { download(activity, it) } })
}

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun download(activity: Activity, language: String) {
    val name = "Download ${languageName(language)}"
    VoiceRuns.start(activity, P8, name, limitMs = 10 * 60_000L, keepInBackground = true) { run ->
        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(activity.applicationContext)
        run.onRelease { recognizer.destroy() }
        run.show("Asked for the download. The phone may ask you to agree.")
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            recognizer.triggerModelDownload(recognitionIntent(language))
            run.after(10_000) { run.finish("$name: asked for; this Android version reports no progress, use Check languages later") }
            return@start
        }
        val asked = SystemClock.elapsedRealtime()
        recognizer.triggerModelDownload(recognitionIntent(language), activity.mainExecutor, object : ModelDownloadListener {
            private var shown = -1

            override fun onProgress(completedPercent: Int) = run.guarded {
                run.show("Downloading: $completedPercent %")
                if (completedPercent / 25 != shown) run.log("download at $completedPercent %")
                shown = completedPercent / 25
            }

            override fun onSuccess() = run.guarded { run.finish("$name: installed after ${(SystemClock.elapsedRealtime() - asked) / 1000} s") }
            override fun onScheduled() = run.guarded { run.finish("$name: the phone will do it later, use Check languages then") }
            override fun onError(error: Int) = run.guarded { run.finish("$name: ${speechErrorName(error)}") }
        })
    }
}

// Voices

private fun Voice.missing() = features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) == true

private fun List<Voice>.speaking(language: String) = filter { it.locale.language == language.substringBefore('-') }

private fun listVoices(activity: Activity) {
    VoiceRuns.start(activity, P8, "List voices", limitMs = 90_000) { run ->
        run.show("Asking the speech engines…")
        Speaker(activity, run) { first ->
            if (first == null) return@Speaker run.finish("no speech engine answered")
            val engines = first.tts.engines.map { it.name }
            run.log("speech engines: ${engines.joinToString()}; default ${first.tts.defaultEngine}")
            first.shutdown()
            listEngines(activity, run, engines, mutableListOf())
        }
    }
}

private fun listEngines(activity: Activity, run: VoiceRun, engines: List<String>, found: MutableList<String>) {
    val engine = engines.firstOrNull() ?: return run.finish(found.joinToString("; ").ifEmpty { "no voices" })
    Speaker(activity, run, engine) { speaker ->
        if (speaker == null) {
            found += "$engine: no answer"
        } else {
            val voices = speaker.voices()
            listOf(GERMAN, ENGLISH).forEach { language ->
                val (network, local) = voices.speaking(language).partition { it.isNetworkConnectionRequired }
                val (missing, installed) = local.partition { it.missing() }
                found += "$engine, ${languageName(language)}: ${installed.size} on the phone, ${missing.size} not downloaded, ${network.size} over the network"
                voices.speaking(language).sortedByDescending { it.quality }.take(12).forEach {
                    run.log(
                        "voice ${it.name} ${it.locale.toLanguageTag()} quality ${it.quality} latency ${it.latency} " +
                            if (it.isNetworkConnectionRequired) "network" else if (it.missing()) "not downloaded" else "on the phone",
                    )
                }
            }
            speaker.shutdown()
        }
        listEngines(activity, run, engines.drop(1), found)
    }
}

private fun playVoices(activity: Activity) {
    VoiceRuns.start(activity, P8, "Play voices", limitMs = 3 * 60_000L) { run ->
        run.show("Starting the speech engine…")
        Speaker(activity, run) { speaker ->
            if (speaker == null) return@Speaker run.finish("no speech engine answered")
            val voices = speaker.voices().filterNot { it.missing() }
            val samples = listOf(GERMAN, ENGLISH).flatMap { language ->
                val (network, local) = voices.speaking(language).sortedByDescending { it.quality }.partition { it.isNetworkConnectionRequired }
                listOf(Sample(language, "on the phone", local.firstOrNull()), Sample(language, "over the network", network.firstOrNull()))
            }
            playNext(run, speaker, samples, mutableListOf())
        }
    }
}

private class Sample(val language: String, val place: String, val voice: Voice?)

private fun playNext(run: VoiceRun, speaker: Speaker, samples: List<Sample>, results: MutableList<String>) {
    val sample = samples.firstOrNull() ?: return run.finish(results.joinToString("; "))
    val label = "${languageName(sample.language)} ${sample.place}"
    fun next(result: String) {
        results += "$label: $result"
        playNext(run, speaker, samples.drop(1), results)
    }
    val voice = sample.voice ?: return next("no such voice")
    if (!speaker.use(voice)) return next("${voice.name} refused")
    run.show("Now playing: $label\n${voice.name}")
    speaker.say(sentence(sample.language, 1)) { ok, startedAfter ->
        run.after(700) { next("${voice.name} ${if (ok) "played, sound after $startedAfter ms" else "FAILED"}") }
    }
}
