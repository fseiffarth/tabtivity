package probe.shell.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairingLinkTest {
    @Test
    fun theDesktopsLinkGivesAddressAndCode() {
        val link = " https://desk.example:8443/#pair=main%3A12345678\n"
        assertEquals("main%3A12345678", PairingLink.codeOf(link))
        assertEquals("https://desk.example:8443/", PairingLink.addressOf(link))
        assertEquals("12345678", PairingLink.codeOf("https://desk.example/#pair=12345678"))
    }

    @Test
    fun anythingElseIsRefused() {
        listOf(
            "", "12345678", "https://desk.example/", "http://desk.example/#pair=12345678",
            "https://desk.example/#pair=", "https://desk.example/#pair=12345678&x=1",
            "https://desk.example/#pair=1234'5678", "WIFI:S:home;T:WPA;P:secret;;",
        ).forEach { assertNull(it, PairingLink.codeOf(it)) }
    }
}
