package probe.shell.web

/**
 * The live page, shared between the web probes (which own the Activity) and
 * P7 (which watches the page after the Activity has stopped). Main thread only.
 */
object WebSession {
    /** The desktop page's view while its Activity exists, stopped or not. */
    var view: ProbeWebView? = null

    /** Messages the page's harness sends through the bridge: raw JSON text. */
    private val listeners = mutableListOf<(String) -> Unit>()

    fun listen(listener: (String) -> Unit): () -> Unit {
        listeners.add(listener)
        return { listeners.remove(listener) }
    }

    fun deliver(json: String) = listeners.toList().forEach { it(json) }
}
