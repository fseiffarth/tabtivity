package probe.shell.web

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings
import java.io.ByteArrayInputStream

fun Uri?.isOf(origin: String): Boolean =
    this != null && scheme.equals("https", ignoreCase = true) && ProbeSettings.originOf(toString()) == origin

private fun Uri.isWeb() = scheme.equals("https", ignoreCase = true) || scheme.equals("http", ignoreCase = true)

fun refusal() = WebResourceResponse("text/plain", "utf-8", 403, "Refused", emptyMap(), ByteArrayInputStream(ByteArray(0)))

@SuppressLint("SetJavaScriptEnabled")
fun WebSettings.confine() {
    javaScriptEnabled = true
    domStorageEnabled = true
    allowFileAccess = false
    allowContentAccess = false
    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    setGeolocationEnabled(false)
}

/** Opens an address in the browser, never in another app that claims it. */
fun openOutside(activity: Activity, uri: Uri, reason: String): Boolean {
    if (!uri.isWeb()) {
        ProbeLog.log("P2", "$reason: an address of type ${uri.scheme} was not opened")
        return false
    }
    val intent = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    // An installed web app takes its own addresses; only a browser matches this.
    intent.selector = Intent(Intent.ACTION_VIEW, Uri.fromParts("http", "", null)).addCategory(Intent.CATEGORY_BROWSABLE)
    return try {
        activity.startActivity(intent)
        ProbeLog.log("P2", "$reason: opened in the browser")
        true
    } catch (_: ActivityNotFoundException) {
        ProbeLog.log("P2", "$reason: no browser took it")
        false
    }
}

/** Keeps the view on one origin. Callbacks arrive on the main thread. */
class ConfinedClient(
    private val activity: Activity,
    private val origin: String,
    private val listener: Listener,
) : WebViewClient() {
    interface Listener {
        fun loadStarted()
        fun loadFinished()
        fun loadFailed(reason: String)
        fun rendererGone(crashed: Boolean)
    }

    private val main = Handler(Looper.getMainLooper())

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url
        if (uri.isOf(origin)) return false
        if (request.isForMainFrame && (request.hasGesture() || request.isRedirect)) {
            openOutside(activity, uri, "link to another address (tap: ${request.hasGesture()})")
        } else if (request.isForMainFrame) {
            ProbeLog.log("P2", "a move to another address without a tap was blocked")
        } else {
            ProbeLog.log("P2", "a frame's move to another address was blocked")
        }
        return true
    }

    /** The call above misses form posts and a frame's first load; this one misses redirects. */
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (!request.url.isWeb() || request.url.isOf(origin)) return null
        val what = if (request.isForMainFrame) "page" else "part"
        main.post { ProbeLog.log("P2", "a $what from another address was blocked") }
        return refusal()
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
        // What neither call above sees: a form post redirected elsewhere.
        if (url != null && Uri.parse(url).isWeb() && !Uri.parse(url).isOf(origin)) {
            view.stopLoading()
            listener.loadFailed("the page moved to another address")
            return
        }
        listener.loadStarted()
    }

    override fun onPageFinished(view: WebView, url: String?) = listener.loadFinished()

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) listener.loadFailed("error ${error.errorCode}, ${error.description}")
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (request.isForMainFrame) ProbeLog.log("P2", "the page was answered with ${response.statusCode}")
    }

    @SuppressLint("WebViewClientOnReceivedSslError")
    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        handler.cancel()
        listener.loadFailed("the certificate was refused (kind ${error.primaryError})")
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        listener.rendererGone(detail.didCrash())
        return true
    }
}

/** The service worker's own requests pass none of the calls above. */
class ConfinedWorker(private val origin: String) : ServiceWorkerClient() {
    override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
        if (request.url.isWeb() && !request.url.isOf(origin)) refusal() else null
}

/**
 * Stands in for the window a page asks to open: it takes the first address
 * the page sends it to, hands that to the browser and goes away.
 */
class NewWindows(private val activity: Activity) {
    private val open = mutableListOf<WebView>()
    private val main = Handler(Looper.getMainLooper())
    var asked = 0
        private set

    fun accept(message: Message, tapped: Boolean): Boolean {
        val transport = message.obj as? WebView.WebViewTransport ?: return false
        asked += 1
        if (open.size >= 3) close(open.first())
        val window = WebView(activity)
        window.settings.allowFileAccess = false
        window.settings.allowContentAccess = false
        var taken = false
        fun take(uri: Uri) {
            if (taken || !open.contains(window)) return
            taken = true
            openOutside(activity, uri, "new window (tap: $tapped)")
            main.post { close(window) }
        }
        window.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                take(request.url)
                return true
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (!request.url.isWeb()) return null
                if (request.isForMainFrame) main.post { take(request.url) }
                return refusal()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                close(window)
                return true
            }
        }
        open.add(window)
        transport.webView = window
        message.sendToTarget()
        return true
    }

    fun closeAll() = open.toList().forEach(::close)

    private fun close(window: WebView) {
        if (open.remove(window)) window.destroy()
    }
}
