package probe.shell.background

/** "850 ms", "75 s", "12 min", "3 h 5 min". */
fun span(ms: Long): String = when {
    ms < 1_000 -> "$ms ms"
    ms < 120_000 -> "${ms / 1_000} s"
    ms < 2 * 3_600_000L -> "${ms / 60_000} min"
    else -> "${ms / 3_600_000} h ${ms / 60_000 % 60} min"
}

/**
 * What one P6 run measured, summed per hour. Pure: the caller passes the
 * phone's clock (`elapsedRealtime`, which runs through sleep). Saved as text
 * after every event, so a killed process loses nothing it had received.
 */
class StreamStats(val startedAt: Long, val plannedMs: Long) {
    enum class Field {
        BEATS, LATE, LOST, LONGEST_GAP, DROPS, FAILED_TRIES, NET_CHANGES,
        NOTICES, NOTICES_MISSED, NOTICE_2S, NOTICE_10S, NOTICE_60S, NOTICE_SLOWER, NOTICE_SLOWEST,
        OBSERVED, ASLEEP, CONNECTED, SCREEN_ON, DOZE, LIGHT_DOZE, CHARGING, BLOCKED, DEAD, BATTERY,
    }

    /** States that last; [advance] adds their time to the hour's field. */
    enum class Flag(val field: Field) {
        CONNECTED(Field.CONNECTED), SCREEN_ON(Field.SCREEN_ON), DOZE(Field.DOZE), LIGHT_DOZE(Field.LIGHT_DOZE),
        CHARGING(Field.CHARGING), BLOCKED(Field.BLOCKED), DEAD(Field.DEAD),
    }

    private val hours = ArrayList<LongArray>()
    private val flags = HashSet<Flag>()
    val labels = LinkedHashMap<String, String>()
    val causes = LinkedHashMap<String, Long>()

    var lastSeenAt = startedAt
        private set
    private var sleptAtLast = -1L
    private var lastBeatAt = startedAt
    private var intervalMs = 25_000L
    private var serverRun = ""
    private var baseline = Long.MAX_VALUE
    private var lastSeq = 0L
    private var lastNotice = 0L
    private var lastStall = 0L
    var serverStallMs = 0L
        private set
    var serverRestarts = 0L
        private set
    var loggedHours = 0
    var deaths = 0L
        private set

    /** Null while the run is open. Only [REACHED] means it lasted its full time. */
    var ended: String? = null

    val elapsed get() = lastSeenAt - startedAt
    val hourCount get() = hours.size

    fun total(field: Field) = hours.sumOf { it[field.ordinal] }

    private fun most(field: Field) = hours.maxOfOrNull { it[field.ordinal] } ?: 0

    /** Not saved: only the wording depends on it. */
    var lightDozeReadable = true

    fun has(flag: Flag) = flag in flags

    /**
     * Moves the clock to `now`. `slept` is the phone's total time asleep since
     * boot; what was added since the last call is spread over the time passed.
     */
    fun advance(now: Long, slept: Long) {
        val from = lastSeenAt
        if (now <= from) {
            if (sleptAtLast < 0) sleptAtLast = slept
            hour(from)
            return
        }
        val asleep = if (sleptAtLast < 0) 0 else (slept - sleptAtLast).coerceIn(0, now - from)
        var at = from
        while (at < now) {
            val index = (at - startedAt) / HOUR_MS
            val until = minOf(now, startedAt + (index + 1) * HOUR_MS)
            val row = hour(at)
            row.add(Field.OBSERVED, until - at)
            row.add(Field.ASLEEP, asleep * (until - at) / (now - from))
            flags.forEach { row.add(it.field, until - at) }
            row.raise(Field.LONGEST_GAP, until - lastBeatAt)
            at = until
        }
        lastSeenAt = now
        sleptAtLast = slept
    }

    fun set(flag: Flag, on: Boolean) {
        if (on) flags.add(flag) else flags.remove(flag)
    }

    fun count(field: Field, by: Long = 1) = hour(lastSeenAt).add(field, by)

    fun battery(hourIndex: Int, percent: Int) {
        hours.getOrNull(hourIndex)?.set(Field.BATTERY.ordinal, percent.toLong())
    }

    fun cause(text: String) {
        causes[text] = (causes[text] ?: 0) + 1
    }

    /** First event of a connection: says what the server sent while nobody listened. */
    fun hello(run: String, serverTime: Long, seq: Long, notice: Long, interval: Long, stall: Long) {
        intervalMs = interval.coerceIn(1_000, 600_000)
        if (run != serverRun) {
            if (serverRun.isNotEmpty()) serverRestarts++
            serverRun = run
            baseline = Long.MAX_VALUE
            lastStall = stall
        } else {
            count(Field.LOST, (seq - lastSeq).coerceAtLeast(0))
            count(Field.NOTICES_MISSED, (notice - lastNotice).coerceAtLeast(0))
        }
        lastSeq = seq
        lastNotice = notice
        stalled(stall)
        lateness(serverTime)
    }

    fun beat(serverTime: Long, seq: Long, stall: Long) {
        count(Field.LOST, (seq - lastSeq - 1).coerceAtLeast(0))
        lastSeq = seq
        stalled(stall)
        received(lateness(serverTime))
    }

    /** `stall` is the server's running total since it started. */
    private fun stalled(stall: Long) {
        serverStallMs += (stall - lastStall).coerceAtLeast(0)
        lastStall = stall
    }

    /** Returns how late the notice came, compared with the fastest message so far. */
    fun notice(serverTime: Long, number: Long): Long {
        count(Field.NOTICES_MISSED, (number - lastNotice - 1).coerceAtLeast(0))
        lastNotice = number
        val late = lateness(serverTime)
        count(Field.NOTICES)
        count(
            when {
                late <= 2_000 -> Field.NOTICE_2S
                late <= 10_000 -> Field.NOTICE_10S
                late <= 60_000 -> Field.NOTICE_60S
                else -> Field.NOTICE_SLOWER
            },
        )
        hour(lastSeenAt).raise(Field.NOTICE_SLOWEST, late)
        return late
    }

    /** Keep-alive mode: the phone's own timer was due `lateMs` before the answer came. */
    fun answered(lateMs: Long) = received(lateMs)

    private fun received(late: Long) {
        count(Field.BEATS)
        if (late > LATE_MS) count(Field.LATE)
        lastBeatAt = lastSeenAt
    }

    /**
     * The two clocks have no common zero, so the smallest difference ever seen
     * stands for "no delay". Two clocks drift by a second or two in 12 h; that
     * can only make a message look later than it was, never earlier.
     */
    private fun lateness(serverTime: Long): Long {
        val lag = lastSeenAt - serverTime
        baseline = minOf(baseline, lag)
        return lag - baseline
    }

    /** The process was gone: the time since the last save counts as dead, not as measured. */
    fun resumed(now: Long, slept: Long) {
        deaths++
        flags.clear()
        flags.add(Flag.DEAD)
        advance(now, slept)
        flags.clear()
    }

    fun expected(hourIndex: Int) = hours[hourIndex][Field.OBSERVED.ordinal] / intervalMs

    private fun expected() = total(Field.OBSERVED) / intervalMs

    fun hourLine(index: Int): String {
        val row = hours[index]
        fun value(field: Field) = row[field.ordinal]
        fun share(field: Field) = "${percent(value(field), value(Field.OBSERVED))}%"
        val notices = if (value(Field.NOTICES) + value(Field.NOTICES_MISSED) == 0L) "" else {
            ", notices ${value(Field.NOTICES)} (missed ${value(Field.NOTICES_MISSED)}, slowest ${span(value(Field.NOTICE_SLOWEST))})"
        }
        return "hour ${index + 1} (${span(value(Field.OBSERVED))}): beats ${value(Field.BEATS)}/${expected(index)}, late ${value(Field.LATE)}, " +
            "lost ${value(Field.LOST)}, gap ${span(value(Field.LONGEST_GAP))}, drops ${value(Field.DROPS)}, failed tries ${value(Field.FAILED_TRIES)}, " +
            "network changes ${value(Field.NET_CHANGES)}$notices; connected ${share(Field.CONNECTED)}, doze ${share(Field.DOZE)}, " +
            "light doze ${if (lightDozeReadable) share(Field.LIGHT_DOZE) else "not readable"}, asleep ${share(Field.ASLEEP)}, screen on ${share(Field.SCREEN_ON)}, " +
            "charging ${share(Field.CHARGING)}, network blocked ${share(Field.BLOCKED)}, app dead ${share(Field.DEAD)}, battery ${value(Field.BATTERY)}%"
    }

    fun headline(): String = labels.values.joinToString(" · ") + ": ${span(elapsed)} of ${span(plannedMs)}, " +
        "beats ${total(Field.BEATS)}/${expected()}, late ${total(Field.LATE)}, longest gap ${span(most(Field.LONGEST_GAP))}, " +
        "drops ${total(Field.DROPS)}, app died $deaths times"

    fun details(): List<String> = buildList {
        if (total(Field.NOTICES) + total(Field.NOTICES_MISSED) > 0) {
            add(
                "notices: ${total(Field.NOTICE_2S)} within 2 s, ${total(Field.NOTICE_10S)} within 10 s, ${total(Field.NOTICE_60S)} within 60 s, " +
                    "${total(Field.NOTICE_SLOWER)} slower, ${total(Field.NOTICES_MISSED)} missed, slowest ${span(most(Field.NOTICE_SLOWEST))}",
            )
        }
        if (causes.isNotEmpty()) add("events: " + causes.entries.joinToString { "${it.key} ×${it.value}" })
        caveats().forEach { add("careful: $it") }
    }

    /** What makes the numbers say less than they seem to. */
    fun caveats(): List<String> = buildList {
        val observed = total(Field.OBSERVED)
        fun share(field: Field) = percent(total(field), observed)
        if (ended != REACHED) add("this run did not last its planned time")
        if (plannedMs < 12 * HOUR_MS) add("a short trial only checks the setup")
        if (deaths > 0) add("the app was gone $deaths times, ${span(total(Field.DEAD))} in all")
        if (share(Field.CHARGING) > 5) add("the phone was charging ${share(Field.CHARGING)}% of the time, and does not doze then")
        if (share(Field.SCREEN_ON) > 5) add("the screen was on ${share(Field.SCREEN_ON)}% of the time")
        if (total(Field.DOZE) == 0L) add("the phone never reported deep Doze, so Doze is not tested")
        if (total(Field.ASLEEP) < observed / 20) add("the phone's processor hardly slept")
        if (most(Field.LONGEST_GAP) > 5 * 60_000 && share(Field.ASLEEP) > 30 && total(Field.BLOCKED) == 0L) {
            add(
                "a long gap while the phone slept and Android reported no blocked network: this test sets no alarm to notice a dead " +
                    "connection, so the gap alone does not prove that the battery exemption is needed",
            )
        }
        if (Flag.CONNECTED !in flags) add("the run ended without a connection; what the server sent after the last drop is not in the missed counts")
        if (serverStallMs > 0) add("the computer itself paused for ${span(serverStallMs)}")
        if (serverRestarts > 0) add("the test server was restarted $serverRestarts times; what was missed then is not counted")
    }

    private fun hour(at: Long): LongArray {
        val index = ((at - startedAt) / HOUR_MS).toInt()
        while (hours.size <= index) hours.add(LongArray(Field.entries.size))
        return hours[index]
    }

    private fun LongArray.add(field: Field, by: Long) {
        this[field.ordinal] += by
    }

    private fun LongArray.raise(field: Field, to: Long) {
        this[field.ordinal] = maxOf(this[field.ordinal], to)
    }

    fun save(): String = buildString {
        fun line(vararg parts: Any) = append(parts.joinToString("\t") { it.toString().replace(Regex("[\t\n\r]"), " ") }).append('\n')
        line("run", startedAt, plannedMs, lastSeenAt, sleptAtLast, lastBeatAt, intervalMs, baseline, lastSeq, lastNotice, serverStallMs, serverRestarts, loggedHours, deaths, lastStall)
        line("server", serverRun)
        line("flags", flags.joinToString(",") { it.name })
        labels.forEach { (key, value) -> line("label", key, value) }
        causes.forEach { (key, value) -> line("cause", key, value) }
        hours.forEach { line("hour", it.joinToString(",")) }
        ended?.let { line("ended", it) }
    }

    companion object {
        const val HOUR_MS = 3_600_000L
        const val LATE_MS = 5_000L
        const val REACHED = "planned time reached"

        fun percent(part: Long, whole: Long) = if (whole <= 0) 0 else part * 100 / whole

        /** Null for anything this version did not write. */
        fun load(text: String): StreamStats? = try {
            val lines = text.lines().filter { it.isNotEmpty() }.map { it.split('\t') }
            val run = lines.first { it[0] == "run" }.drop(1).map { it.toLong() }
            StreamStats(run[0], run[1]).apply {
                lastSeenAt = run[2]
                sleptAtLast = run[3]
                lastBeatAt = run[4]
                intervalMs = run[5]
                baseline = run[6]
                lastSeq = run[7]
                lastNotice = run[8]
                serverStallMs = run[9]
                serverRestarts = run[10]
                loggedHours = run[11].toInt()
                deaths = run[12]
                lastStall = run[13]
                for (line in lines) when (line[0]) {
                    "server" -> serverRun = line[1]
                    "flags" -> line[1].split(',').filter { it.isNotEmpty() }.forEach { flags.add(Flag.valueOf(it)) }
                    "label" -> labels[line[1]] = line[2]
                    "cause" -> causes[line[1]] = line[2].toLong()
                    "hour" -> hours.add(line[1].split(',').map { it.toLong() }.toLongArray().also { require(it.size == Field.entries.size) })
                    "ended" -> ended = line[1]
                }
            }
        } catch (_: RuntimeException) {
            null
        }
    }
}
