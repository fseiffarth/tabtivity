package probe.shell.web

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewAssetLoader.AssetsPathHandler
import androidx.webkit.WebViewCompat
import org.json.JSONObject

/** Local pages on https origins that never leave the phone (`.invalid` resolves nowhere). */
object BenchPages {
    /** The bridge is for this one only. */
    const val HOME = "https://one.probe.invalid"

    /** Another origin on the same site, as two desktops of one private network are. */
    const val OTHER = "https://two.probe.invalid"

    /** Another origin on another site. */
    const val OTHER_SITE = "https://probe-other.invalid"

    class Arrival(val json: JSONObject, val mainFrame: Boolean, val home: Boolean)

    interface Listener {
        fun loaded(view: WebView)
        fun arrived(view: WebView, arrival: Arrival)
        fun stopped(view: WebView)
    }

    /** Needs WEB_MESSAGE_LISTENER; with a profile also MULTI_PROFILE. */
    @SuppressLint("RequiresFeature")
    fun create(activity: Activity, profile: String?, listener: Listener): WebView {
        val view = WebView(activity)
        // A listener may destroy the view, which must not happen inside its own callback.
        val main = Handler(Looper.getMainLooper())
        // Before anything else touches the view, or it is refused.
        if (profile != null) WebViewCompat.setProfile(view, profile)
        view.settings.confine()
        val assets = AssetsPathHandler(activity)
        val loaders = listOf(HOME, OTHER, OTHER_SITE).map { origin ->
            WebViewAssetLoader.Builder()
                .setDomain(origin.removePrefix("https://"))
                .addPathHandler("/") { path -> assets.handle("web/bench/$path") }
                .build()
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val scheme = request.url.scheme
                if (scheme != "https" && scheme != "http") return null
                return loaders.firstNotNullOfOrNull { it.shouldInterceptRequest(request.url) } ?: refusal()
            }

            override fun onPageFinished(view: WebView, url: String?) = listener.loaded(view)

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                main.post { listener.stopped(view) }
                return true
            }
        }
        WebViewCompat.addWebMessageListener(view, "nativeBridge", setOf(HOME)) { from, message, source, isMainFrame, _ ->
            val text = if (message.type == WebMessageCompat.TYPE_STRING) message.data else null
            val json = runCatching { JSONObject(text.orEmpty()) }.getOrNull()
            if (json != null) main.post { listener.arrived(from, Arrival(json, isMainFrame, source.isOf(HOME))) }
        }
        return view
    }
}
