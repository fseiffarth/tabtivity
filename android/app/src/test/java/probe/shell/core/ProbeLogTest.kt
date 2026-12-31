package probe.shell.core

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class ProbeLogTest {
    @After
    fun reset() {
        ProbeLog.privateHosts = { emptyList() }
    }

    @Test
    fun codesTokensAndCookiesAreHidden() {
        listOf(
            "https://x.test/?t=1#pair=SECRETX", "https://x.test/%23pair=SECRETX", "https://x.test/#pair%3DSECRETX",
            "next=%2F%23pair%3DSECRETX", "pair=SECRETX", "ticket=SECRETX", "{\"token\":\"SECRETX\"}", "{\"code\": \"SECRETX\"}",
            "Cookie: session=SECRETX", "Set-Cookie: a=1; b=SECRETX", "Authorization: Bearer SECRETX", "__Host-session=SECRETX; Path=/",
        ).forEach { assertFalse(it, ProbeLog.redact(it).contains("SECRETX")) }
    }

    @Test
    fun theDesktopsNamesAndAddressesAreHidden() {
        ProbeLog.privateHosts = { listOf("desk.example.org", "desk") }
        assertEquals("Unable to resolve host \"[desktop]\"", ProbeLog.redact("Unable to resolve host \"desk.example.org\""))
        assertEquals("https://[desktop]:8443/a", ProbeLog.redact("https://desk.example.org:8443/a"))
        assertEquals("to [desktop]/", ProbeLog.redact("to DESK/"))
        assertEquals("to [desktop]", ProbeLog.redact("to box.tail1234.ts.net")) // privacy-check: ok
        assertEquals("[desktop] and [desktop]", ProbeLog.redact("100.101.102.103 and fd7a:115c:a1e0::1")) // privacy-check: ok
    }

    @Test
    fun resultsStayReadable() {
        ProbeLog.privateHosts = { listOf("desk.example.org", "desk") }
        listOf(
            "desktop page: a message from a frame was rejected", "answer 401, kind 3", "Android 16 (API 36), WebView 131.0.6778.200",
            "device key survived, session cookie LOST", "error code -2, net::ERR_NAME_NOT_RESOLVED",
        ).forEach { assertEquals(it, ProbeLog.redact(it)) }
    }

    @Test
    fun oneEventIsOneLine() {
        val line = ProbeLog.oneLine("x\r12-31 10:00:00.000 P1 forged\n\u2028\u202Eend")
        assertEquals(1, line.lines().size)
        assertFalse(line.any { it.isISOControl() || it == '\u2028' || it == '\u202E' })
        assertEquals(6000 + " …cut".length, ProbeLog.oneLine("a".repeat(9000)).length)
    }
}
