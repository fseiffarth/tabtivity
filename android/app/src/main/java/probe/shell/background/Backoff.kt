package probe.shell.background

import kotlin.random.Random

/** Reconnect delays: 1 s, doubling to a cap of 60 s, each spread by up to 20 %. */
class Backoff(private val random: Random = Random.Default) {
    private var failures = 0

    fun next(): Long {
        val base = minOf(FIRST_MS shl minOf(failures, 10), CAP_MS)
        failures++
        return minOf((base * (0.8 + 0.4 * random.nextDouble())).toLong(), CAP_MS)
    }

    fun reset() {
        failures = 0
    }

    companion object {
        const val FIRST_MS = 1_000L
        const val CAP_MS = 60_000L
    }
}
