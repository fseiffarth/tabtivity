package probe.shell.voice

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

class LoopSpec(
    val language: String,
    val onDevice: Boolean,
    val utterances: Int,
    /** Only for a run the person started as one that records the words. */
    val includeWords: Boolean = false,
    /** Something is spoken before each utterance. */
    val prompted: Boolean = false,
)

/** What a probe does around each utterance. */
open class LoopHooks {
    /** Must call `go` once the recognizer may start. */
    open fun before(number: Int, go: () -> Unit) = go()
    open fun prepare(intent: Intent) = Unit
    open fun ready(number: Int) = Unit
    open fun over(utterance: Utterance) = Unit
    open fun finished(utterances: List<Utterance>, trouble: String?) = Unit
}

fun recognitionIntent(language: String): Intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)

/** SpeechRecognizer, started again for every utterance. Main thread only. */
class RecognitionLoop(
    private val context: Context,
    private val run: VoiceRun,
    private val spec: LoopSpec,
    private val hooks: LoopHooks,
) {
    private val utterances = mutableListOf<Utterance>()
    private var recognizer: SpeechRecognizer? = null
    private var current: Utterance? = null
    private var troubles = 0

    fun start() {
        run.onRelease {
            val open = current
            current = null
            destroy()
            if (open != null) hooks.over(open)
        }
        next()
    }

    private fun destroy() {
        recognizer?.destroy()
        recognizer = null
    }

    private fun next() {
        val number = utterances.size + 1
        if (number > spec.utterances) return hooks.finished(utterances, null)
        hooks.before(number) { run.guarded { listen(number) } }
    }

    private fun listen(number: Int) {
        val utterance = Utterance(number)
        utterances += utterance
        current = utterance
        val intent = recognitionIntent(spec.language)
        hooks.prepare(intent)
        val speech = recognizer ?: create().also { recognizer = it }
        speech.setRecognitionListener(Listener(utterance))
        note(utterance, SpeechEventKind.START)
        speech.startListening(intent)
        run.after(READY_LIMIT_MS) {
            if (current === utterance && utterance.at(SpeechEventKind.READY) == null) unanswered(utterance)
        }
        run.after(UTTERANCE_LIMIT_MS) { if (current === utterance) unanswered(utterance) }
    }

    private fun create(): SpeechRecognizer =
        if (spec.onDevice) SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        else SpeechRecognizer.createSpeechRecognizer(context)

    private fun note(
        utterance: Utterance,
        kind: SpeechEventKind,
        text: String? = null,
        unstable: String? = null,
        detail: String? = null,
    ) {
        utterance.events += SpeechEvent(SystemClock.elapsedRealtime(), kind, text, unstable, detail)
    }

    private fun unanswered(utterance: Utterance) {
        note(utterance, SpeechEventKind.NO_ANSWER)
        destroy()
        over(utterance, troubled = true)
    }

    private fun over(utterance: Utterance, troubled: Boolean, fatal: String? = null) {
        current = null
        run.log("${utterance.number}/${spec.utterances} ${shapeOf(utterance)}")
        if (spec.includeWords) run.log("recording ${recordingOf(utterance, spec.language, spec.onDevice)}")
        hooks.over(utterance)
        troubles = if (troubled) troubles + 1 else 0
        val trouble = fatal ?: if (troubles >= MAX_TROUBLES) "$troubles failures in a row" else null
        if (trouble != null) return hooks.finished(utterances, trouble)
        run.after(troubles * RETRY_DELAY_MS) { next() }
    }

    private inner class Listener(private val utterance: Utterance) : RecognitionListener {
        private fun on(kind: SpeechEventKind, block: () -> Unit) = run.guarded {
            if (current === utterance) block() else run.log("late event after utterance ${utterance.number}: ${kind.label}")
        }

        override fun onReadyForSpeech(params: Bundle?) = on(SpeechEventKind.READY) {
            note(utterance, SpeechEventKind.READY)
            hooks.ready(utterance.number)
        }

        override fun onBeginningOfSpeech() = on(SpeechEventKind.SPEECH) { note(utterance, SpeechEventKind.SPEECH) }

        override fun onEndOfSpeech() = on(SpeechEventKind.SPEECH_END) { note(utterance, SpeechEventKind.SPEECH_END) }

        override fun onPartialResults(partialResults: Bundle?) = on(SpeechEventKind.PARTIAL) {
            note(utterance, SpeechEventKind.PARTIAL, firstOf(partialResults), unstableOf(partialResults))
        }

        override fun onSegmentResults(segmentResults: Bundle) = on(SpeechEventKind.SEGMENT) {
            note(utterance, SpeechEventKind.SEGMENT, firstOf(segmentResults))
        }

        override fun onResults(results: Bundle?) = on(SpeechEventKind.FINAL) {
            val alternatives = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.size ?: 0
            note(utterance, SpeechEventKind.FINAL, firstOf(results), detail = if (alternatives == 1) null else "$alternatives alternatives")
            over(utterance, troubled = false)
        }

        override fun onError(error: Int) = on(SpeechEventKind.ERROR) {
            val name = speechErrorName(error)
            note(utterance, SpeechEventKind.ERROR, detail = name)
            when (error) {
                // Silence is not a fault of the recognizer; the loop just goes on.
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> over(utterance, troubled = false)
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS,
                SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
                SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE,
                SpeechRecognizer.ERROR_TOO_MANY_REQUESTS -> over(utterance, troubled = true, fatal = name)
                else -> {
                    destroy()
                    over(utterance, troubled = true)
                }
            }
        }

        override fun onRmsChanged(rmsdB: Float) = Unit
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEvent(eventType: Int, params: Bundle?) = Unit
    }

    private fun firstOf(results: Bundle?): String =
        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

    /** Undocumented extra of Google's recognizer. */
    private fun unstableOf(results: Bundle?): String? =
        results?.getStringArrayList("android.speech.extra.UNSTABLE_TEXT")?.firstOrNull()?.takeIf { it.isNotBlank() }

    private companion object {
        const val READY_LIMIT_MS = 10_000L
        const val UTTERANCE_LIMIT_MS = 40_000L
        const val RETRY_DELAY_MS = 500L
        const val MAX_TROUBLES = 3
    }
}

/** On-device first; empty when the phone has no recognizer. */
fun recognizerChoices(context: Context): List<Pair<String, Boolean>> = buildList {
    if (SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) add("on-device recognizer" to true)
    if (SpeechRecognizer.isRecognitionAvailable(context)) add("default recognizer" to false)
}

fun feedPossible() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
