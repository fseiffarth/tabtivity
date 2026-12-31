package probe.shell.web

import android.content.Context
import android.view.View
import android.webkit.WebView

/**
 * A WebView that can go on believing its window is visible (P7's second
 * variant). Off, it behaves like any WebView when the Activity stops.
 */
class ProbeWebView(context: Context) : WebView(context) {
    var keepVisible = false

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(if (keepVisible) View.VISIBLE else visibility)
    }
}
