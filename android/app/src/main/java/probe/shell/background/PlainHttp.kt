package probe.shell.background

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ProtocolException
import java.net.Socket
import java.net.URI
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

class HttpResponse(val status: Int, val contentType: String, val keepAlive: Boolean, val body: InputStream) {
    /** Reads the rest so the connection can carry the next request. */
    fun drain(limit: Int = 64 * 1024) {
        val buffer = ByteArray(4096)
        var total = 0
        while (true) {
            val count = body.read(buffer)
            if (count < 0) return
            total += count
            if (total > limit) throw ProtocolException("answer too large")
        }
    }
}

/**
 * One HTTP/1.1 connection over TLS, GET only. The platform's client is not
 * used because it silently replaces a dead pooled connection, and how often a
 * connection dies is what P6 counts.
 */
class PlainHttp private constructor(private val raw: Socket, private val socket: SSLSocket, private val hostHeader: String) {
    private val input = BufferedInputStream(socket.inputStream)

    fun get(path: String, accept: String, timeoutMs: Int): HttpResponse {
        socket.soTimeout = timeoutMs
        val request = "GET $path HTTP/1.1\r\nHost: $hostHeader\r\nAccept: $accept\r\nCache-Control: no-store\r\nUser-Agent: probe\r\n\r\n"
        socket.outputStream.run {
            write(request.toByteArray(Charsets.US_ASCII))
            flush()
        }
        return readResponse(input)
    }

    /**
     * Waits this long for each read. The kernel's clock for it stands still
     * while the phone is suspended, so a dead connection can go unnoticed for
     * longer than this in real time.
     */
    fun readTimeout(ms: Int) {
        socket.soTimeout = ms
    }

    /** The raw socket: closing the TLS one first would write to a peer that may be gone. */
    fun close() {
        try {
            raw.close()
        } catch (_: IOException) {
        }
    }

    companion object {
        /** `onSocket` gets the raw socket before anything blocks on it, so another thread can close it. */
        fun open(origin: String, timeoutMs: Int, onSocket: (Socket) -> Unit): PlainHttp {
            val uri = URI(origin)
            val port = if (uri.port == -1) 443 else uri.port
            var failure: IOException? = null
            for (address in InetAddress.getAllByName(uri.host)) {
                val raw = Socket()
                try {
                    onSocket(raw)
                    raw.connect(InetSocketAddress(address, port), timeoutMs)
                    raw.soTimeout = timeoutMs
                    val tls = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(raw, uri.host, port, true) as SSLSocket
                    // A bare SSLSocket checks the chain but not the host name.
                    tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
                    tls.startHandshake()
                    return PlainHttp(raw, tls, if (port == 443) uri.host else "${uri.host}:$port")
                } catch (error: IOException) {
                    raw.close()
                    failure = error
                }
            }
            throw failure ?: IOException("no address")
        }

        fun readResponse(input: InputStream): HttpResponse {
            while (true) {
                val statusLine = readLine(input)
                val status = Regex("HTTP/1\\.[01] (\\d{3})(?: .*)?").matchEntire(statusLine)?.groupValues?.get(1)?.toInt()
                    ?: throw ProtocolException("not an HTTP answer")
                val headers = HashMap<String, String>()
                while (true) {
                    val line = readLine(input)
                    if (line.isEmpty()) break
                    if (headers.size >= 100) throw ProtocolException("too many headers")
                    headers[line.substringBefore(':').trim().lowercase()] = line.substringAfter(':', "").trim()
                }
                if (status in 100..199) continue
                val length = headers["content-length"]?.toLongOrNull()
                val chunked = headers["transfer-encoding"].equals("chunked", ignoreCase = true)
                val body = when {
                    status == 204 || status == 304 -> LimitedBody(input, 0)
                    chunked -> ChunkedBody(input)
                    length != null -> LimitedBody(input, length)
                    else -> input
                }
                val close = headers["connection"].equals("close", ignoreCase = true) || body === input
                return HttpResponse(status, headers["content-type"].orEmpty().lowercase(), !close, body)
            }
        }

        fun readLine(input: InputStream, max: Int = 8192): String {
            val line = ByteArrayOutputStream()
            while (true) {
                val byte = input.read()
                if (byte < 0) throw EOFException()
                if (byte == '\n'.code) return line.toString(Charsets.ISO_8859_1.name()).removeSuffix("\r")
                if (line.size() >= max) throw ProtocolException("header line too long")
                line.write(byte)
            }
        }
    }
}

private abstract class Body : InputStream() {
    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xff
    }
}

private class LimitedBody(private val input: InputStream, private var left: Long) : Body() {
    override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
        if (left <= 0) return -1
        val count = input.read(bytes, offset, minOf(length.toLong(), left).toInt())
        if (count < 0) throw EOFException()
        left -= count
        return count
    }
}

private class ChunkedBody(private val input: InputStream) : Body() {
    private var left = 0L
    private var started = false
    private var ended = false

    override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
        if (ended) return -1
        if (left == 0L) {
            if (started && PlainHttp.readLine(input).isNotEmpty()) throw ProtocolException("bad chunk end")
            started = true
            left = PlainHttp.readLine(input).substringBefore(';').trim().toLongOrNull(16)?.takeIf { it >= 0 }
                ?: throw ProtocolException("bad chunk size")
            if (left == 0L) {
                while (PlainHttp.readLine(input).isNotEmpty()) Unit
                ended = true
                return -1
            }
        }
        val count = input.read(bytes, offset, minOf(length.toLong(), left).toInt())
        if (count < 0) throw EOFException()
        left -= count
        return count
    }
}
