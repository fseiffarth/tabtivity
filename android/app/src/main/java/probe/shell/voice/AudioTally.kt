package probe.shell.voice

/** What was seen in one phase of a run, sampled several times a second. */
class AudioTally {
    var samples = 0
        private set
    private var music = 0
    private var a2dp = 0
    private var a2dpKnown = 0
    private var sco = 0
    private val modes = linkedSetOf<String>()

    /** `a2dpPlaying` is null when it could not be read. */
    fun add(musicActive: Boolean, a2dpPlaying: Boolean?, scoOn: Boolean, mode: String) {
        samples++
        if (musicActive) music++
        if (a2dpPlaying != null) a2dpKnown++
        if (a2dpPlaying == true) a2dp++
        if (scoOn) sco++
        modes += mode
    }

    override fun toString(): String = if (samples == 0) "not sampled" else listOf(
        "music active $music/$samples",
        if (a2dpKnown == 0) "A2DP not readable" else "A2DP playing $a2dp/$a2dpKnown",
        "SCO on $sco/$samples",
        "mode ${modes.joinToString("+")}",
    ).joinToString(", ")
}

/** A pipe holds this much before anyone reads: less proves nothing. */
const val PIPE_BYTES = 64 * 1024

/**
 * Whether the recognizer listened to the recording it was handed. There is no
 * API to ask, so it is read off what happened.
 */
fun feedVerdict(mostAcceptedBytes: Long, otherCapture: Boolean): String = when {
    otherCapture -> "not used: a microphone was opened by another app while the recording was on offer"
    mostAcceptedBytes > PIPE_BYTES -> "used: the recognizer read it and no other app opened a microphone"
    else -> "unclear: too little was read to tell ($mostAcceptedBytes bytes taken by the pipe)"
}
