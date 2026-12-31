package probe.shell.background

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SseParserTest {
    private fun parse(text: String, size: Int = text.length.coerceAtLeast(1)): List<String> {
        val parser = SseParser()
        return text.toByteArray().toList().chunked(size)
            .flatMap { parser.feed(it.toByteArray()) }
            .map { "${it.name}|${it.data}|${it.id}" }
    }

    @Test
    fun readsEventsWhereverTheBytesAreCut() {
        val text = "event: beat\ndata: {\"seq\":1}\nid: 7\n\n: comment\n\ndata: grüße\ndata: two\n\n"
        for (size in 1..text.toByteArray().size) {
            assertEquals(listOf("beat|{\"seq\":1}|7", "message|grüße\ntwo|7"), parse(text, size))
        }
    }

    @Test
    fun acceptsEveryLineEnd() {
        for (size in 1..4) assertEquals(listOf("a|1|null", "b|2|null"), parse("event:a\r\ndata:1\r\n\r\nevent:b\rdata:2\r\r", size))
    }

    @Test
    fun dropsAnEventWithoutDataAndAnUnfinishedOne() {
        assertTrue(parse("event: beat\n\ndata: half\n").isEmpty())
        assertEquals(listOf("message|x|null"), parse("event: beat\n\ndata: x\n\n"))
    }

    @Test
    fun removesOneLeadingSpaceOnly() {
        assertEquals(listOf("message|  x|null"), parse("data:   x\n\n"))
        assertEquals(listOf("message||null"), parse("data\n\n"))
    }

    @Test
    fun refusesEndlessLinesAndEvents() {
        assertThrows(StreamTooLarge::class.java) { SseParser(100).feed(ByteArray(101) { 'x'.code.toByte() }) }
        assertThrows(StreamTooLarge::class.java) { SseParser(100).feed("data: ${"y".repeat(60)}\n".repeat(2).toByteArray()) }
    }
}
