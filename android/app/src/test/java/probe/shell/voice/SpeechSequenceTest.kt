package probe.shell.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechSequenceTest {
    private fun utterance(number: Int, vararg events: SpeechEvent) = Utterance(number).apply { this.events += events }

    private val whole = utterance(
        1,
        SpeechEvent(1_000, SpeechEventKind.START),
        SpeechEvent(1_200, SpeechEventKind.READY),
        SpeechEvent(2_000, SpeechEventKind.SPEECH),
        SpeechEvent(2_500, SpeechEventKind.PARTIAL, "secret one"),
        SpeechEvent(3_000, SpeechEventKind.PARTIAL, "secret one two", unstable = "three"),
        SpeechEvent(3_500, SpeechEventKind.SPEECH_END),
        SpeechEvent(3_900, SpeechEventKind.FINAL, "Secret one, two."),
    )
    private val silent = utterance(
        2,
        SpeechEvent(4_000, SpeechEventKind.START),
        SpeechEvent(4_150, SpeechEventKind.READY),
        SpeechEvent(9_000, SpeechEventKind.ERROR, detail = "ERROR_NO_MATCH"),
    )

    @Test
    fun relationsBetweenReadings() {
        assertEquals("first", relation(null, "how are"))
        assertEquals("extends", relation("how are", "How are you"))
        assertEquals("same", relation("how are", "how are"))
        assertEquals("same words, other spelling", relation("how are you", "How are you?"))
        assertEquals("shorter", relation("how are you", "how"))
        assertEquals("revises from word 2", relation("how are you", "how is it"))
        assertEquals("different", relation("how are you", "stop"))
        assertEquals("empty", relation("how are you", " "))
        assertEquals("extends", relation("zeig mir die", "Zeig mir die Änderungen"))
    }

    @Test
    fun aShapeHasNoWords() {
        val shape = shapeOf(whole)
        assertEquals(
            "+0 start, +200 ready, +1000 speech, +1500 partial 2w 10c (first), " +
                "+2000 partial 3w 14c (extends) unstable 1w, +2500 end, +2900 final 3w 16c (same words, other spelling)",
            shape,
        )
        assertFalse(shape.contains("secret", ignoreCase = true))
        assertFalse(summaryOf(listOf(whole, silent), prompted = false).contains("secret", ignoreCase = true))
        assertEquals("nothing happened", shapeOf(Utterance(1)))
    }

    @Test
    fun timings() {
        assertEquals(200L, whole.startToReady)
        assertEquals(500L, whole.speechToFirstPartial)
        assertEquals(400L, whole.endToFinal)
        assertNull(silent.endToFinal)
        assertEquals(listOf(250L), finalToNextReady(listOf(whole, silent)))
        assertEquals(listOf<Long?>(null), finalToNextReady(listOf(silent, whole)))
    }

    @Test
    fun durationsNameTheirCount() {
        assertEquals("not measured", durations(listOf(null)))
        assertEquals("median 5 ms (5 to 5, n=1)", durations(listOf(5, null)))
        assertEquals("median 20 ms (10 to 90, n=3)", durations(listOf(90, 10, 20)))
        assertEquals("median 15 ms (10 to 20, n=2)", durations(listOf(20, 10)))
    }

    @Test
    fun summaryCountsResultsAndErrors() {
        val summary = summaryOf(listOf(whole, silent, silent), prompted = false)
        assertTrue(summary, summary.startsWith("1 of 3 utterances recognized; "))
        assertTrue(summary, summary.contains("errors: ERROR_NO_MATCH x2"))
        assertTrue(summary, summary.contains("2 partial results"))
        assertTrue(summaryOf(listOf(whole, silent), prompted = true).contains("final to next ready not measured"))
        assertTrue(summaryOf(emptyList(), prompted = false).contains("errors: none"))
    }

    @Test
    fun aBlankFinalIsNotHeard() {
        assertFalse(utterance(1, SpeechEvent(0, SpeechEventKind.FINAL, "")).heard)
        assertTrue(whole.heard)
    }

    @Test
    fun recordingIsJson() {
        val one = utterance(
            3,
            SpeechEvent(10, SpeechEventKind.START),
            SpeechEvent(30, SpeechEventKind.FINAL, "say \"hi\"\n\\"),
        )
        assertEquals(
            """{"lang":"de-DE","onDevice":true,"utterance":3,"events":[{"t":0,"kind":"start"},{"t":20,"kind":"final","text":"say \"hi\"\u000a\\"}]}""",
            recordingOf(one, GERMAN, onDevice = true),
        )
    }
}
