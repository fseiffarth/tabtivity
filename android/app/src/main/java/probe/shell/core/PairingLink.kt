package probe.shell.core

/** The link in the desktop's Add device QR: `https://host/#pair=<code>`. */
object PairingLink {
    private val SHAPE = Regex("^(https://[^#\\s]+)#pair=([A-Za-z0-9_:%]{8,64})$")

    /** The code as the link spells it (still encoded), or null. */
    fun codeOf(link: String): String? = SHAPE.find(link.trim())?.groupValues?.get(2)

    /** The address in front of the code, or null. */
    fun addressOf(link: String): String? = SHAPE.find(link.trim())?.groupValues?.get(1)
}
