package probe.shell.background

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackoffTest {
    @Test
    fun doublesUpToTheCap() {
        val backoff = Backoff(Random(1))
        for (base in listOf(1_000L, 2_000, 4_000, 8_000, 16_000, 32_000)) {
            assertTrue(backoff.next() in (base * 0.8).toLong()..(base * 1.2).toLong())
        }
        repeat(100) { assertTrue(backoff.next() in 48_000..Backoff.CAP_MS) }
    }

    @Test
    fun startsAgainAfterAReset() {
        val backoff = Backoff(Random(1))
        repeat(8) { backoff.next() }
        backoff.reset()
        assertEquals(1_000.0, backoff.next().toDouble(), 200.0)
    }
}
