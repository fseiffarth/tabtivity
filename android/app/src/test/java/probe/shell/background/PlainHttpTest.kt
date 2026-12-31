package probe.shell.background

import java.io.EOFException
import java.io.InputStream
import java.net.ProtocolException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PlainHttpTest {
    private fun input(text: String): InputStream = text.toByteArray().inputStream()

    private fun text(response: HttpResponse) = String(response.body.readBytes())

    @Test
    fun readsTwoAnswersOnOneConnection() {
        val input = input(
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Type: Text/Plain\r\n\r\nok" +
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3;x=y\r\nabc\r\nA\r\n0123456789\r\n0\r\nTrailer: 1\r\n\r\n" +
                "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        )
        val first = PlainHttp.readResponse(input)
        assertEquals("text/plain", first.contentType)
        assertEquals("ok", text(first))
        assertTrue(first.keepAlive)
        assertEquals("abc0123456789", text(PlainHttp.readResponse(input)))
        val last = PlainHttp.readResponse(input)
        assertEquals(502, last.status)
        assertFalse(last.keepAlive)
        assertEquals("", text(last))
    }

    @Test
    fun skipsAnInterimAnswer() {
        assertEquals(204, PlainHttp.readResponse(input("HTTP/1.1 103 Early Hints\r\nLink: x\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n")).status)
    }

    @Test
    fun aCutAnswerIsAnError() {
        assertThrows(EOFException::class.java) { text(PlainHttp.readResponse(input("HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nok"))) }
        assertThrows(EOFException::class.java) { text(PlainHttp.readResponse(input("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nab"))) }
        assertThrows(EOFException::class.java) { PlainHttp.readResponse(input("HTTP/1.1 200 OK\r\n")) }
    }

    @Test
    fun refusesWhatIsNotHttp() {
        assertThrows(ProtocolException::class.java) { PlainHttp.readResponse(input("SSH-2.0-x\r\n\r\n")) }
        assertThrows(ProtocolException::class.java) { PlainHttp.readResponse(input("HTTP/1.1 200 " + "x".repeat(9000))) }
        assertThrows(ProtocolException::class.java) { text(PlainHttp.readResponse(input("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n-1\r\n"))) }
        assertThrows(ProtocolException::class.java) {
            PlainHttp.readResponse(input("HTTP/1.1 200 OK\r\nContent-Length: 70000\r\n\r\n" + "x".repeat(70_000))).drain()
        }
    }
}
