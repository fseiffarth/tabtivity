package probe.shell.background

/** What the page counted about itself since its Activity stopped. */
data class PageSnapshot(
    val ticks: Long,
    val spanMs: Long,
    val gapMs: Long,
    val gapAwakeMs: Long,
    val hiddenTicks: Long,
    val visibleTicks: Long,
    val fetchOk: Long,
    val fetchBad: Long,
    val sockets: Long,
    val messages: Long,
    /** Closed by the network or the other end. */
    val closed: Long,
    /** The page asked for these itself. */
    val closedByPage: Long,
    val lastMessageMs: Long,
    val firstCloseMs: Long,
    val closeCode: Int,
    val bridge: Boolean,
    val posted: Long,
    val postErrors: Long,
)

/** What the app counted over the same time. */
class PageRun(val keepVisible: Boolean, val cpuAwake: Boolean) {
    var watchedMs = 0L
    var asleepMs = 0L
    var asked = 0L
    var answered = 0L
    var slowestAnswerMs = 0L
    var bridgeMessages = 0L
    var checks = 0L
    var screenOffChecks = 0L
    var micMissing = 0L
    var reloads = 0L
    /** Sum over the page's lives: a reload starts its counters again. */
    var last: PageSnapshot? = null
    var lastAtMs = 0L

    fun answer(latencyMs: Long) {
        answered++
        slowestAnswerMs = maxOf(slowestAnswerMs, latencyMs)
    }

    fun heard(snapshot: PageSnapshot, atMs: Long) {
        last = snapshot
        lastAtMs = atMs
    }

    fun title() = "keepVisible ${if (keepVisible) "on" else "off"}, ${if (cpuAwake) "processor kept awake" else "no wake lock"}"

    /** `early` is null when the full time was watched. */
    fun describe(early: String?): List<String> = buildList {
        add("${title()}: ${if (early == null) "watched the full" else "ENDED EARLY ($early) after"} ${span(watchedMs)}")
        val page = last
        if (page == null) {
            add("page: no word from the page since its Activity stopped")
        } else {
            val awakeSeconds = (page.spanMs - asleepMs).coerceAtLeast(0) / 1_000
            add(
                "timer: ${page.ticks} ticks of 1 s in ${span(page.spanMs)} (about $awakeSeconds possible while the phone was awake), " +
                    "longest gap ${span(page.gapMs)}, without phone sleep ${span(page.gapAwakeMs)}",
            )
            add("visibilityState: visible in ${page.visibleTicks} ticks, hidden in ${page.hiddenTicks}")
            add("fetch /healthz: ${page.fetchOk} ok, ${page.fetchBad} failed")
            add(
                if (page.sockets + page.closed + page.closedByPage == 0L) {
                    "WebSocket: none seen, so not tested"
                } else {
                    "WebSocket: ${page.sockets} open, ${page.messages} messages" +
                        (if (page.lastMessageMs >= 0) " (last after ${span(page.lastMessageMs)})" else "") +
                        ", ${page.closed} closed from outside, ${page.closedByPage} closed by the page itself" +
                        (if (page.firstCloseMs >= 0) " (first after ${span(page.firstCloseMs)}, code ${page.closeCode})" else "")
                },
            )
            add(
                if (!page.bridge) "bridge: the page has no nativeBridge, so not tested"
                else "bridge: $bridgeMessages of ${page.posted} messages arrived, ${page.postErrors} errors",
            )
            if (page.closedByPage > 0) add("careful: the page closed a socket itself (its lock, or no answer for 45 s); that alone is not Android's doing")
            if (watchedMs - lastAtMs > 90_000) add("careful: the page was last heard ${span(watchedMs - lastAtMs)} before the end; its numbers stop there")
        }
        add("evaluateJavascript: $answered of $asked answered, slowest ${span(slowestAnswerMs)}")
        add("phone: asleep ${span(asleepMs)}, screen off in $screenOffChecks of $checks checks")
        if (reloads > 0) add("careful: the page was reloaded $reloads times; its numbers are from after the last reload")
        if (micMissing > 0) add("careful: the microphone service was not running in $micMissing of $checks checks")
        if (checks > 0 && screenOffChecks * 10 < checks * 9) add("careful: the screen was on for part of the time")
        if (asleepMs * 10 > watchedMs) add("careful: the phone slept, which stops every timer; repeat with the processor kept awake to see the page alone")
    }
}
