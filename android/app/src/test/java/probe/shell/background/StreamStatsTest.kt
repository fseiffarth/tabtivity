package probe.shell.background

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import probe.shell.background.StreamStats.Field
import probe.shell.background.StreamStats.Flag

class StreamStatsTest {
    private val hour = StreamStats.HOUR_MS
    private val start = 5_000_000L

    private fun stats() = StreamStats(start, 12 * hour).apply { advance(start, 100) }

    private fun StreamStats.at(offset: Long, slept: Long = 100) = apply { advance(start + offset, slept) }

    @Test
    fun splitsTimeAtTheHour() {
        val stats = stats()
        stats.set(Flag.DOZE, true)
        stats.at(hour + hour / 2, 100 + 3 * hour / 4)
        assertEquals(2, stats.hourCount)
        assertEquals(hour + hour / 2, stats.total(Field.DOZE))
        assertEquals(3 * hour / 4, stats.total(Field.ASLEEP))
        assertEquals(144, stats.expected(0))
        assertEquals(72, stats.expected(1))
        assertTrue(stats.hourLine(1), stats.hourLine(1).contains("beats 0/72"))
    }

    @Test
    fun aSilentHourShowsItsGapBeforeItEnds() {
        val stats = stats().at(25_000)
        stats.hello("a", 0, 1, 0, 25_000, 0)
        stats.beat(0, 2, 0)
        stats.at(2 * hour)
        assertTrue(stats.hourLine(1), stats.hourLine(1).contains("gap 119 min"))
    }

    @Test
    fun countsLateLostAndMissed() {
        val stats = stats().at(1_000)
        // The server's clock has another zero: only differences count.
        stats.hello("a", 900_000, 10, 3, 25_000, 0)
        stats.at(26_000).beat(925_000, 11, 0)
        stats.at(61_000).beat(950_000, 12, 0)
        assertEquals(1, stats.total(Field.LATE))
        stats.at(76_000).beat(975_000, 15, 0)
        assertEquals(2, stats.total(Field.LOST))
        assertEquals(3_000L, stats.at(80_000).notice(976_000, 5))
        assertEquals(1, stats.total(Field.NOTICES_MISSED))
        assertEquals(1, stats.total(Field.NOTICE_10S))
        // The same server after an outage: what it sent meanwhile was lost.
        stats.at(200_000).hello("a", 1_099_000, 20, 7, 25_000, 0)
        assertEquals(7, stats.total(Field.LOST))
        assertEquals(3, stats.total(Field.NOTICES_MISSED))
    }

    @Test
    fun aRestartedServerStartsANewComparison() {
        val stats = stats().at(1_000)
        stats.hello("a", 1_000_000, 50, 5, 25_000, 90_000)
        stats.beat(1_000_000, 51, 100_000)
        assertEquals(10_000, stats.serverStallMs)
        stats.at(30_000).hello("b", 5, 0, 0, 25_000, 0)
        assertEquals(1, stats.serverRestarts)
        assertEquals(0, stats.total(Field.LOST))
        stats.at(31_000).beat(1_005, 1, 0)
        assertEquals(0, stats.total(Field.LATE))
    }

    @Test
    fun survivesSavingAtAnyPoint() {
        val stats = stats()
        stats.labels["mode"] = "stream\twith tab"
        stats.set(Flag.SCREEN_ON, true)
        stats.at(1_000).hello("a", 7, 1, 0, 25_000, 0)
        stats.beat(8, 2, 0)
        stats.cause("dropped: network lost")
        val copy = StreamStats.load(stats.save())!!
        assertEquals(stats.save().replace("stream\twith tab", "stream with tab"), copy.save())
        assertTrue(copy.has(Flag.SCREEN_ON))
        assertNull(copy.ended)
        assertNull(StreamStats.load("nonsense"))
        assertNull(StreamStats.load(""))
    }

    @Test
    fun aKilledRunShowsTheDeadTimeAndNeverLooksComplete() {
        val stats = StreamStats.load(stats().at(1_000).apply { set(Flag.CONNECTED, true) }.save())!!
        stats.resumed(start + 13 * hour, 100)
        assertEquals(13 * hour - 1_000, stats.total(Field.DEAD))
        assertEquals(0, stats.total(Field.CONNECTED))
        assertEquals(1, stats.deaths)
        assertFalse(stats.has(Flag.DEAD))
        assertTrue(stats.caveats().any { it.contains("gone 1 times") })
        assertTrue(stats.headline(), stats.headline().contains("app died 1 times"))
        assertNull(stats.ended)
    }

    @Test
    fun saysWhenANightProvesLittle() {
        val stats = stats()
        stats.set(Flag.CHARGING, true)
        stats.at(12 * hour)
        stats.ended = StreamStats.REACHED
        val caveats = stats.caveats().joinToString()
        for (word in listOf("charging 100%", "never reported deep Doze", "hardly slept")) assertTrue(caveats, caveats.contains(word))
        assertFalse(caveats.contains("planned time"))
    }

    @Test
    fun writesSpans() {
        assertEquals(listOf("850 ms", "75 s", "12 min", "3 h 5 min"), listOf(850L, 75_000, 720_000, 3 * hour + 300_000).map(::span))
    }
}
