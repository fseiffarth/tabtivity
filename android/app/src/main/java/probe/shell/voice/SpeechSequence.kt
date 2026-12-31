package probe.shell.voice

import java.util.Locale

/** What a recognizer can tell about one utterance, in the words the report uses. */
enum class SpeechEventKind(val label: String) {
    START("start"),
    READY("ready"),
    SPEECH("speech"),
    PARTIAL("partial"),
    SPEECH_END("end"),
    FINAL("final"),
    SEGMENT("segment"),
    ERROR("error"),
    NO_ANSWER("no answer"),
}

/** `atMs` is on one clock for the whole run. `text` stays in memory unless the run records words. */
class SpeechEvent(
    val atMs: Long,
    val kind: SpeechEventKind,
    val text: String? = null,
    /** Google's recognizer hands the still changing tail over separately. */
    val unstable: String? = null,
    val detail: String? = null,
)

/** One startListening() and all it brought. */
class Utterance(val number: Int) {
    val events = mutableListOf<SpeechEvent>()

    fun at(kind: SpeechEventKind): Long? = events.firstOrNull { it.kind == kind }?.atMs

    private fun between(from: SpeechEventKind, to: SpeechEventKind): Long? {
        val start = at(from) ?: return null
        val end = at(to) ?: return null
        return end - start
    }

    val startToReady get() = between(SpeechEventKind.START, SpeechEventKind.READY)
    val speechToFirstPartial get() = between(SpeechEventKind.SPEECH, SpeechEventKind.PARTIAL)
    val endToFinal get() = between(SpeechEventKind.SPEECH_END, SpeechEventKind.FINAL)
    val heard get() = events.any { it.kind == SpeechEventKind.FINAL && !it.text.isNullOrBlank() }
    val error get() = events.firstOrNull { it.kind == SpeechEventKind.ERROR || it.kind == SpeechEventKind.NO_ANSWER }
}

fun wordsOf(text: String): List<String> = text.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }

/** The page compares two readings without case and punctuation, so this does too. */
private fun wordKey(word: String) = word.lowercase(Locale.ROOT).filter { it.isLetterOrDigit() }

/** How a reading stands to the one before it. */
fun relation(previous: String?, next: String): String {
    val now = wordsOf(next).map(::wordKey)
    if (now.isEmpty()) return "empty"
    val before = wordsOf(previous.orEmpty()).map(::wordKey)
    if (before.isEmpty()) return "first"
    val shared = now.zip(before).takeWhile { (a, b) -> a == b }.size
    return when {
        now == before -> if (next == previous) "same" else "same words, other spelling"
        shared == before.size -> "extends"
        shared == now.size -> "shorter"
        shared > 0 -> "revises from word ${shared + 1}"
        else -> "different"
    }
}

/** One utterance as a line of the report: order, timing and shape, never the words. */
fun shapeOf(utterance: Utterance): String {
    val start = utterance.events.firstOrNull()?.atMs ?: return "nothing happened"
    var previous: String? = null
    return utterance.events.joinToString(", ") { event ->
        val parts = mutableListOf("+${event.atMs - start} ${event.kind.label}")
        event.text?.let { text ->
            parts += "${wordsOf(text).size}w ${text.length}c"
            parts += "(${relation(previous, text)})"
            if (text.isNotBlank()) previous = text
        }
        event.unstable?.let { parts += "unstable ${wordsOf(it).size}w" }
        event.detail?.let { parts += it }
        parts.joinToString(" ")
    }
}

/** One utterance with its words, as JSON a test of the speech shim can read back. */
fun recordingOf(utterance: Utterance, language: String, onDevice: Boolean): String {
    val start = utterance.events.firstOrNull()?.atMs ?: 0
    val events = utterance.events.joinToString(",") { event ->
        buildString {
            append("{\"t\":").append(event.atMs - start)
            append(",\"kind\":").append(quoted(event.kind.label))
            event.text?.let { append(",\"text\":").append(quoted(it)) }
            event.unstable?.let { append(",\"unstable\":").append(quoted(it)) }
            event.detail?.let { append(",\"detail\":").append(quoted(it)) }
            append('}')
        }
    }
    return "{\"lang\":${quoted(language)},\"onDevice\":$onDevice,\"utterance\":${utterance.number},\"events\":[$events]}"
}

fun quoted(text: String): String = buildString {
    append('"')
    text.forEach { char ->
        when {
            char == '"' || char == '\\' -> append('\\').append(char)
            char < ' ' -> append(String.format(Locale.ROOT, "\\u%04x", char.code))
            else -> append(char)
        }
    }
    append('"')
}

/** "median 210 ms (180 to 400, n=8)"; says so when there is nothing to count. */
fun durations(values: List<Long?>): String {
    val sorted = values.filterNotNull().sorted()
    if (sorted.isEmpty()) return "not measured"
    val middle = sorted.size / 2
    val median = if (sorted.size % 2 == 1) sorted[middle] else (sorted[middle - 1] + sorted[middle]) / 2
    return "median $median ms (${sorted.first()} to ${sorted.last()}, n=${sorted.size})"
}

/** Final of one utterance to the ready of the next: how long the microphone is deaf between two. */
fun finalToNextReady(utterances: List<Utterance>): List<Long?> = utterances.zipWithNext { one, next ->
    val final = one.at(SpeechEventKind.FINAL)
    val ready = next.at(SpeechEventKind.READY)
    if (final == null || ready == null) null else ready - final
}

/** `prompted`: a spoken prompt stood between two utterances, so that gap says nothing. */
fun summaryOf(utterances: List<Utterance>, prompted: Boolean): String {
    val errors = utterances.mapNotNull { it.error }
        .groupingBy { it.detail ?: it.kind.label }.eachCount()
        .entries.joinToString { "${it.key} x${it.value}" }
    val partials = utterances.sumOf { one -> one.events.count { it.kind == SpeechEventKind.PARTIAL } }
    return listOf(
        "${utterances.count { it.heard }} of ${utterances.size} utterances recognized",
        "start to ready ${durations(utterances.map { it.startToReady })}",
        "speech to first partial ${durations(utterances.map { it.speechToFirstPartial })}",
        "end of speech to final ${durations(utterances.map { it.endToFinal })}",
        if (prompted) "final to next ready not measured, a prompt is spoken in between"
        else "final to next ready ${durations(finalToNextReady(utterances))}",
        "$partials partial results",
        "errors: ${errors.ifEmpty { "none" }}",
    ).joinToString("; ")
}
