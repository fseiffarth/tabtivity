package probe.shell.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioTallyTest {
    @Test
    fun tallyCountsEachReading() {
        val tally = AudioTally()
        assertEquals("not sampled", tally.toString())
        tally.add(musicActive = true, a2dpPlaying = null, scoOn = false, mode = "normal")
        assertEquals("music active 1/1, A2DP not readable, SCO on 0/1, mode normal", tally.toString())
        tally.add(musicActive = false, a2dpPlaying = true, scoOn = true, mode = "in communication")
        tally.add(musicActive = true, a2dpPlaying = false, scoOn = false, mode = "normal")
        assertEquals("music active 2/3, A2DP playing 1/2, SCO on 1/3, mode normal+in communication", tally.toString())
    }

    @Test
    fun aFullPipeProvesNoReader() {
        assertTrue(feedVerdict(PIPE_BYTES.toLong(), otherCapture = false).startsWith("unclear"))
        assertTrue(feedVerdict(PIPE_BYTES + 1L, otherCapture = false).startsWith("used"))
        assertTrue(feedVerdict(PIPE_BYTES + 1L, otherCapture = true).startsWith("not used"))
    }

    @Test
    fun names() {
        assertEquals("ERROR_LANGUAGE_UNAVAILABLE", speechErrorName(13))
        assertEquals("error 99", speechErrorName(99))
        assertEquals("built-in microphone", deviceName(15))
        assertEquals("unknown", deviceName(null))
        assertTrue(isBluetoothOutput(8))
        assertEquals("Android Auto", carConnectionName(2))
    }
}
