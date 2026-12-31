package probe.shell.background

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PageStatsTest {
    private val snapshot = PageSnapshot(
        ticks = 1795, spanMs = 1_800_000, gapMs = 1_100, gapAwakeMs = 1_050, hiddenTicks = 1795, visibleTicks = 0, fetchOk = 29, fetchBad = 0,
        sockets = 1, messages = 90, closed = 0, closedByPage = 0, lastMessageMs = 1_795_000, firstCloseMs = -1, closeCode = 0, bridge = true, posted = 180, postErrors = 0,
    )

    private fun run() = PageRun(keepVisible = false, cpuAwake = false).apply {
        watchedMs = 1_800_000
        checks = 60
        screenOffChecks = 60
        asked = 60
        repeat(60) { answer(20) }
        bridgeMessages = 180
        heard(snapshot, 1_800_000)
    }

    private fun PageRun.text(early: String? = null) = describe(early).joinToString("\n")

    @Test
    fun aCleanRunHasNoWarnings() {
        val text = run().text()
        assertFalse(text, text.contains("careful"))
        assertTrue(text, text.contains("watched the full 30 min"))
        assertTrue(text, text.contains("hidden in 1795"))
        assertTrue(text, text.contains("180 of 180"))
    }

    @Test
    fun aSilentPageIsSaid() {
        val run = run().apply { last = null }
        assertTrue(run.text().contains("no word from the page"))
        val stale = run().apply { heard(snapshot, 300_000) }
        assertTrue(stale.text(), stale.text().contains("last heard 25 min before the end"))
    }

    @Test
    fun whatWasNotThereIsNotTested() {
        val text = run().apply { heard(snapshot.copy(bridge = false, sockets = 0), 1_800_000) }.text()
        assertTrue(text, text.contains("none seen, so not tested"))
        assertTrue(text, text.contains("no nativeBridge, so not tested"))
    }

    @Test
    fun aSocketThePageClosedIsNotBlamedOnAndroid() {
        val text = run().apply { heard(snapshot.copy(sockets = 0, closedByPage = 1, firstCloseMs = 180_000, closeCode = 1005), 1_800_000) }.text()
        assertTrue(text, text.contains("0 closed from outside, 1 closed by the page itself (first after 3 min, code 1005)"))
        assertTrue(text, text.contains("not Android's doing"))
    }

    @Test
    fun anEarlyEndAndPhoneSleepAreSaid() {
        val text = run().apply {
            watchedMs = 600_000
            asleepMs = 300_000
        }.text("the page was opened again")
        assertTrue(text, text.contains("ENDED EARLY (the page was opened again) after 10 min"))
        assertTrue(text, text.contains("the phone slept"))
    }
}
