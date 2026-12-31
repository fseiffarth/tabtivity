package probe.shell.background

import java.io.ByteArrayOutputStream

class SseEvent(val name: String, val data: String, val id: String?)

class StreamTooLarge(what: String) : java.io.IOException(what)

/**
 * Server-sent events from raw bytes, cut anywhere. Line ends are LF, CRLF or
 * CR. A line or event above [maxBytes] throws: the stream's sender is not
 * trusted with this app's memory.
 */
class SseParser(private val maxBytes: Int = 64 * 1024) {
    private val line = ByteArrayOutputStream()
    private var afterCr = false
    private var first = true
    private var name = ""
    private var id: String? = null
    private val data = StringBuilder()
    private var hasData = false

    fun feed(bytes: ByteArray, count: Int = bytes.size): List<SseEvent> {
        val events = mutableListOf<SseEvent>()
        for (index in 0 until count) {
            val byte = bytes[index].toInt()
            val skip = afterCr && byte == LF
            afterCr = byte == CR
            when {
                skip -> Unit
                byte == CR || byte == LF -> endLine()?.let(events::add)
                line.size() >= maxBytes -> throw StreamTooLarge("line over $maxBytes bytes")
                else -> line.write(byte)
            }
        }
        return events
    }

    private fun endLine(): SseEvent? {
        var text = line.toString(Charsets.UTF_8.name())
        line.reset()
        if (first) text = text.removePrefix("\uFEFF")
        first = false
        if (text.isEmpty()) return dispatch()
        val colon = text.indexOf(':')
        if (colon == 0) return null
        val field = if (colon < 0) text else text.substring(0, colon)
        val value = if (colon < 0) "" else text.substring(colon + 1).removePrefix(" ")
        when (field) {
            "event" -> name = value
            "id" -> if ('\u0000' !in value) id = value
            "data" -> {
                if (data.length + value.length > maxBytes) throw StreamTooLarge("event over $maxBytes characters")
                if (hasData) data.append('\n')
                data.append(value)
                hasData = true
            }
        }
        return null
    }

    /** An event without a data line is dropped, as the format asks. */
    private fun dispatch(): SseEvent? {
        val event = if (hasData) SseEvent(name.ifEmpty { "message" }, data.toString(), id) else null
        name = ""
        data.setLength(0)
        hasData = false
        return event
    }

    private companion object {
        const val LF = 10
        const val CR = 13
    }
}
