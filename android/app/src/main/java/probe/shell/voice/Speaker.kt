package probe.shell.voice

import android.content.Context
import android.media.AudioAttributes
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import java.util.Locale

/** TextToSpeech for one run; shut down with it. Main thread only. */
class Speaker(context: Context, private val run: VoiceRun, engine: String? = null, private val ready: (Speaker?) -> Unit) {
    private var answered = false
    private var lastId = 0
    private val waiting = mutableMapOf<String, Pending>()

    private class Pending(val askedAt: Long, val done: (ok: Boolean, startedAfterMs: Long?) -> Unit) {
        var startedAt: Long? = null
    }

    // The listener may fire inside the constructor, before `tts` is set: it only posts.
    val tts: TextToSpeech = TextToSpeech(context.applicationContext, { status -> run.after(0) { answer(status == TextToSpeech.SUCCESS) } }, engine)

    init {
        run.onRelease { shutdown() }
        run.after(INIT_LIMIT_MS) { answer(false) }
    }

    private fun answer(ok: Boolean) {
        if (answered) return
        answered = true
        if (ok) {
            tts.setOnUtteranceProgressListener(progress)
            tts.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
        }
        ready(if (ok) this else null)
    }

    private val progress = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String) {
            val now = SystemClock.elapsedRealtime()
            run.after(0) { waiting[utteranceId]?.startedAt = now }
        }

        override fun onDone(utteranceId: String) = end(utteranceId, true)

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String) = end(utteranceId, false)

        override fun onError(utteranceId: String, errorCode: Int) = end(utteranceId, false)

        override fun onStop(utteranceId: String, interrupted: Boolean) = end(utteranceId, false)
    }

    private fun end(id: String, ok: Boolean) {
        run.after(0) {
            waiting.remove(id)?.let { it.done(ok, it.startedAt?.minus(it.askedAt)) }
        }
    }

    /** False when the engine has no data for the language. */
    fun use(language: String): Boolean = tts.setLanguage(Locale.forLanguageTag(language)) >= TextToSpeech.LANG_AVAILABLE

    fun use(voice: Voice): Boolean = tts.setVoice(voice) == TextToSpeech.SUCCESS

    fun voices(): List<Voice> = try {
        tts.voices?.filterNotNull().orEmpty()
    } catch (error: Exception) {
        run.log("the engine gave no voice list: $error")
        emptyList()
    }

    fun say(text: String, done: (ok: Boolean, startedAfterMs: Long?) -> Unit) {
        val id = "say-${++lastId}"
        waiting[id] = Pending(SystemClock.elapsedRealtime(), done)
        if (tts.speak(text, TextToSpeech.QUEUE_ADD, null, id) != TextToSpeech.SUCCESS) end(id, false)
        run.after(SAY_LIMIT_MS) { end(id, false) }
    }

    fun shutdown() {
        waiting.clear()
        tts.stop()
        tts.shutdown()
    }

    private companion object {
        const val INIT_LIMIT_MS = 10_000L
        const val SAY_LIMIT_MS = 30_000L
    }
}
