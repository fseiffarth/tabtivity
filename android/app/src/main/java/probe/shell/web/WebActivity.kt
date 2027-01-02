package probe.shell.web

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Window
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ServiceWorkerController
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import probe.shell.core.MainActivity
import probe.shell.core.PairingLink
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

/** The real desktop page, confined to its origin. */
class WebActivity : Activity(), ConfinedClient.Listener {
    companion object {
        private const val TASK = "task"
        private const val CODE = "code"
        const val OPEN = "open"
        const val PAIR = "pair"
        const val STORAGE = "storage"
        const val PARITY = "parity"
        const val APIS = "apis"
        const val LAYOUT = "layout"

        private const val PICK = 1
        private const val MICROPHONE = 2
        private const val CAMERA = 3
        private const val MAX_MESSAGE = 64 * 1024
        private const val BRIDGE = "nativeBridge"

        /** For this run of the app. */
        private var pageMayListen = false

        fun open(from: Activity, task: String) =
            from.startActivity(Intent(from, WebActivity::class.java).putExtra(TASK, task))

        /** Opens the page with a scanned code filled in. */
        fun pair(from: Activity, code: String) =
            from.startActivity(Intent(from, WebActivity::class.java).putExtra(TASK, PAIR).putExtra(CODE, code))
    }

    private val main = Handler(Looper.getMainLooper())
    private var origin: String? = null
    private var web: ProbeWebView? = null
    private lateinit var holder: FrameLayout
    private lateinit var trouble: LinearLayout
    private lateinit var troubleText: TextView
    private lateinit var handle: TextView
    private lateinit var chooser: FileChooser
    private lateinit var windows: NewWindows
    private var downloads: PageDownloads? = null
    private var harness: PageHarness? = null
    private var layout: LayoutTest? = null
    private var stopListening: (() -> Unit)? = null

    private var padded = false
    private var failed = false
    private var loaded = false
    private var forgetHistory = false
    private var waitingTask: String? = null

    /** A code the page has not loaded with yet; Try again sends it too. */
    private var pairingCode: String? = null
    private var microphoneRequest: PermissionRequest? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        WindowCompat.enableEdgeToEdge(window)
        padded = ProbeSettings.prefs.getBoolean("web.padded", false)
        chooser = FileChooser(this, PICK, CAMERA)
        windows = NewWindows(this)
        setContentView(buildLayout())
        listenForBack()

        val address = ProbeSettings.origin
        origin = address
        if (address == null) {
            showTrouble("There is no desktop address yet. Go back and enter it on the first screen.")
        } else {
            if (savedInstanceState == null) intent.getStringExtra(CODE)?.let {
                intent.removeExtra(TASK)
                intent.removeExtra(CODE)
                expectPairing(it)
            }
            buildPage(address)
        }
        // After process death the old Intent comes back with its task.
        if (savedInstanceState == null) take(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (ProbeSettings.origin != origin) {
            // Another desktop now: start over with a view bound to it.
            finish()
            startActivity(Intent(intent).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        }
        take(intent)
    }

    override fun onStart() {
        super.onStart()
        harness?.startCounting()
    }

    /** No WebView.onPause here: P7 measures the page after this. */
    override fun onStop() {
        harness?.logCounts(onlyChanges = true)
        harness?.stopCounting()
        CookieManager.getInstance().flush()
        super.onStop()
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        stopListening?.invoke()
        layout?.close()
        harness?.close()
        windows.closeAll()
        chooser.cancel()
        dropPage()
        super.onDestroy()
    }

    private fun dropPage() {
        val page = web ?: return
        web = null
        if (WebSession.view === page) WebSession.view = null
        holder.removeView(page)
        page.destroy()
    }

    /* ---------- the page ---------- */

    private fun buildPage(address: String) {
        val page = ProbeWebView(this)
        page.settings.confine()
        page.settings.setSupportMultipleWindows(true)
        ServiceWorkerController.getInstance().serviceWorkerWebSettings.apply {
            allowFileAccess = false
            allowContentAccess = false
        }
        ServiceWorkerController.getInstance().setServiceWorkerClient(ConfinedWorker(address))
        val saver = PageDownloads(this, address)
        val probes = PageHarness(this, address, { web }, saver, windows)
        downloads = saver
        harness = probes
        layout = LayoutTest(this, probes, { web }, { padded }, ::setPadded)
        page.webViewClient = ConfinedClient(this, address, this)
        page.webChromeClient = Chrome(address)
        page.setDownloadListener { url, agent, disposition, type, _ -> saver.start(url, agent, disposition, type) }
        addBridge(page, address)
        stopListening?.invoke()
        stopListening = WebSession.listen(probes::onMessage)
        holder.addView(page, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        web = page
        WebSession.view = page
        StorageCheck.loading(probes.cookiePresent())
        page.loadUrl(startUrl(address))
    }

    @SuppressLint("RequiresFeature")
    private fun addBridge(page: ProbeWebView, address: String) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(page, BRIDGE, setOf(address)) { _, message, source, isMainFrame, _ ->
                val text = if (message.type == WebMessageCompat.TYPE_STRING) message.data else null
                when {
                    !isMainFrame || !source.isOf(address) -> ProbeLog.log("P5", "desktop page: a message from a frame was rejected")
                    text == null || text.length > MAX_MESSAGE -> ProbeLog.log("P5", "desktop page: a message of the wrong kind or size was dropped")
                    else -> WebSession.deliver(text)
                }
            }
        } else {
            ProbeLog.log("P3", "this WebView has no message listener: the page checks cannot report. Update Android System WebView")
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            val counter = assets.open("web/start.js").bufferedReader().use { it.readText() }
            WebViewCompat.addDocumentStartJavaScript(page, counter, setOf(address))
        } else {
            ProbeLog.log("P2", "this WebView cannot run a script before the page: sockets are not counted")
        }
    }

    private inner class Chrome(private val address: String) : WebChromeClient() {
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message) =
            windows.accept(resultMsg, isUserGesture)

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams) =
            chooser.open(callback, params)

        override fun onPermissionRequest(request: PermissionRequest) {
            val audio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
            if (!audio || !request.origin.isOf(address)) {
                ProbeLog.log("P3", "the page asked for ${request.resources.size} permission(s) it does not get")
                request.deny()
            } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                askMicrophone(request)
            } else {
                microphoneRequest?.deny()
                microphoneRequest = request
                requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MICROPHONE)
            }
        }

        /** The page's errors can carry its address; none of it goes to the system log. */
        override fun onConsoleMessage(message: ConsoleMessage) = true

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (microphoneRequest === request) microphoneRequest = null
        }
    }

    /** Android's permission covers the whole app, other probes too: the page gets its own yes. */
    private fun askMicrophone(request: PermissionRequest) {
        val audio = arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
        if (pageMayListen) {
            request.grant(audio)
            return
        }
        AlertDialog.Builder(this).setMessage("Let the desktop page use the microphone until the app is closed?")
            .setPositiveButton("Allow") { _, _ ->
                pageMayListen = true
                request.grant(audio)
            }
            .setNegativeButton("Refuse") { _, _ -> request.deny() }
            .setOnCancelListener { request.deny() }
            .show()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        if (requestCode == CAMERA) {
            chooser.cameraAnswered(grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED)
            return
        }
        if (requestCode != MICROPHONE) return
        val request = microphoneRequest ?: return
        microphoneRequest = null
        val granted = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
        ProbeLog.log("P3", "microphone permission for the page: ${if (granted) "granted" else "refused"}")
        pageMayListen = granted
        if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == PICK) chooser.finish(resultCode, data)
    }

    /* ---------- loading ---------- */

    /** `failed` stays: WebView may announce its own error page as a load. */
    override fun loadStarted() {
        loaded = false
        harness?.pageReplaced()
    }

    override fun loadFinished() {
        // It is also called after an error, and for a page being replaced.
        if (failed || loaded || !web?.url?.let(Uri::parse).isOf(origin.orEmpty())) return
        loaded = true
        pairingCode = null
        trouble.visibility = View.GONE
        if (forgetHistory) {
            forgetHistory = false
            web?.clearHistory()
        }
        StorageCheck.loaded()
        ProbeLog.log("P2", "the page loaded")
        val task = waitingTask
        waitingTask = null
        main.postDelayed({
            if (task != null && task != OPEN) perform(task) else harness?.checkStorage("at load")
        }, 1500)
    }

    override fun loadFailed(reason: String) {
        failed = true
        ProbeLog.log("P2", "the page did not load: $reason")
        showTrouble("Cannot reach the desktop.\n\nCheck that the phone's private network app is connected and that the desktop is on.\n\n($reason)")
    }

    override fun rendererGone(crashed: Boolean) {
        ProbeLog.log("P2", "the page's process ended (${if (crashed) "crash" else "stopped by the system"})")
        layout?.close()
        harness?.pageReplaced()
        harness?.close()
        loaded = false
        dropPage()
        showTrouble("The page stopped. Tap Try again to open it.")
    }

    private fun showTrouble(text: String) {
        troubleText.text = text
        trouble.visibility = View.VISIBLE
    }

    private fun reload() {
        val address = origin
        if (address == null) {
            leave()
        } else if (web == null) {
            failed = false
            trouble.visibility = View.GONE
            buildPage(address)
        } else if (failed) {
            failed = false
            trouble.visibility = View.GONE
            web?.loadUrl(startUrl(address))
        } else {
            web?.reload()
        }
    }

    /* ---------- tasks ---------- */

    private fun take(intent: Intent?) {
        val task = intent?.getStringExtra(TASK) ?: return
        // A rebuilt Activity must not run it again.
        intent.removeExtra(TASK)
        val code = intent.getStringExtra(CODE)
        intent.removeExtra(CODE)
        when {
            origin == null || task == OPEN -> Unit
            task == PAIR -> if (code == null) askPairingLink() else openPairing(code)
            task == PARITY -> ParityList.show(this)
            loaded -> perform(task)
            else -> waitingTask = task
        }
    }

    private fun perform(task: String) {
        if (!loaded) {
            Toast.makeText(this, "The page is not loaded yet", Toast.LENGTH_SHORT).show()
            return
        }
        when (task) {
            STORAGE -> {
                harness?.checkStorage("checked by hand")
                Toast.makeText(this, "Checking. This can take 10 seconds.", Toast.LENGTH_SHORT).show()
            }
            APIS -> harness?.startTable()
            LAYOUT -> layout?.start()
        }
    }

    private fun askPairingLink() {
        val address = origin ?: return
        val input = EditText(this).apply {
            hint = "https://…/#pair=…"
            // No keyboard learns it.
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        AlertDialog.Builder(this).setTitle("Paste the pairing link")
            .setMessage("Make it on the desktop with Add device. It works for five minutes.")
            .setView(input)
            .setPositiveButton("Open") { _, _ ->
                val link = input.text.toString().trim()
                val code = PairingLink.codeOf(link)
                if (code == null || PairingLink.addressOf(link)?.let(ProbeSettings::originOf) != address) {
                    ProbeLog.log("P1", "a pasted link was refused: no code in it, or another address")
                    Toast.makeText(this, "This is not a pairing link for the saved address", Toast.LENGTH_LONG).show()
                } else {
                    openPairing(code)
                }
            }
            .setNegativeButton("Cancel", null).show()
    }

    private fun openPairing(code: String) {
        val address = origin ?: return
        val page = web
        if (page == null) {
            Toast.makeText(this, "Open the page first", Toast.LENGTH_LONG).show()
            return
        }
        expectPairing(code)
        failed = false
        trouble.visibility = View.GONE
        page.loadUrl(startUrl(address))
    }

    private fun expectPairing(code: String) {
        ProbeLog.log("P1", "a pairing link was opened")
        pairingCode = code
        forgetHistory = true
    }

    /** The page reads a code only as it loads; the query makes this a new
     *  load rather than a jump inside the page. */
    private fun startUrl(address: String) =
        pairingCode?.let { "$address/?t=${System.currentTimeMillis()}#pair=$it" } ?: "$address/"

    /* ---------- layout ---------- */

    private fun setPadded(value: Boolean) {
        padded = value
        ProbeSettings.prefs.edit().putBoolean("web.padded", value).apply()
        ViewCompat.requestApplyInsets(holder)
    }

    private fun buildLayout(): View {
        holder = FrameLayout(this)
        val types = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
        ViewCompat.setOnApplyWindowInsetsListener(holder) { view, insets ->
            if (!padded) {
                view.setPadding(0, 0, 0, 0)
                insets
            } else {
                val room = insets.getInsets(types)
                view.setPadding(room.left, room.top, room.right, room.bottom)
                // Zeroed, not consumed: a WebView that hears nothing keeps its old padding.
                WindowInsetsCompat.Builder(insets)
                    .setInsets(WindowInsetsCompat.Type.systemBars(), Insets.NONE)
                    .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
                    .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                    .build()
            }
        }

        troubleText = TextView(this).apply { textSize = 17f }
        trouble = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(32), dp(32), dp(32), dp(32))
            setBackgroundColor(themeColor(android.R.attr.colorBackground))
            isClickable = true
            visibility = View.GONE
            addView(troubleText)
            addView(button("Try again") { reload() })
            addView(button("Leave") { leave() })
        }

        handle = TextView(this).apply {
            text = "⋮"
            textSize = 20f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            contentDescription = "Probe menu"
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(0xFF22313F.toInt())
            }
            alpha = 0.55f
            setOnClickListener { showMenu() }
        }
        val place = FrameLayout.LayoutParams(dp(40), dp(40), Gravity.END or Gravity.CENTER_VERTICAL)
        ViewCompat.setOnApplyWindowInsetsListener(handle) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            (view.layoutParams as FrameLayout.LayoutParams).setMargins(bars.left, bars.top, bars.right, bars.bottom)
            view.requestLayout()
            insets
        }
        return FrameLayout(this).apply {
            addView(holder, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            addView(trouble, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            addView(handle, place)
        }
    }

    private fun showMenu() {
        val entries = listOf<Pair<String, () -> Unit>>(
            "P1: check storage now" to { perform(STORAGE) },
            "P1: paste pairing link" to { askPairingLink() },
            "P2: checklist" to { ParityList.show(this) },
            "P2: log the counts now" to { harness?.logCounts() ?: Unit },
            "P3: test the APIs" to { perform(APIS) },
            "P4: layout test" to { perform(LAYOUT) },
            "P4: measure now" to { if (loaded) layout?.measure() ?: Unit else perform(LAYOUT) },
            (if (padded) "Use edge-to-edge" else "Use padded view") to {
                setPadded(!padded)
                ProbeLog.log("P4", "view is now ${if (padded) "padded" else "edge-to-edge"}")
            },
            "Move this button" to {
                val place = handle.layoutParams as FrameLayout.LayoutParams
                place.gravity = (if (place.gravity and Gravity.END == Gravity.END) Gravity.START else Gravity.END) or Gravity.CENTER_VERTICAL
                handle.requestLayout()
            },
            "Reload the page" to { reload() },
            "Probe list (page stays open)" to { showProbeList() },
            "Leave" to { leave() },
        )
        PopupMenu(this, handle).apply {
            entries.forEachIndexed { index, entry -> menu.add(0, index, index, entry.first) }
            setOnMenuItemClickListener {
                entries[it.itemId].second()
                true
            }
            show()
        }
    }

    /** This Activity stops but lives on, which is what P7 looks at. */
    private fun showProbeList() =
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))

    private fun leave() {
        // The list below this one goes when the page is opened again over it.
        if (isTaskRoot) startActivity(Intent(this, MainActivity::class.java))
        finish()
    }

    /* ---------- back ---------- */

    private fun listenForBack() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        }
    }

    @Deprecated("Called below Android 13 only")
    @SuppressLint("GestureBackNavigation", "MissingSuperCall")
    override fun onBackPressed() = goBack()

    private fun goBack() {
        val page = web
        val before = page?.copyBackForwardList()
        if (page == null || before == null || trouble.visibility == View.VISIBLE || !page.canGoBack()) {
            ProbeLog.log("P4", "back: nothing to go back to in the page (entry ${before?.currentIndex} of ${before?.size}), leaving")
            leave()
            return
        }
        page.goBack()
        main.postDelayed({
            val after = web?.copyBackForwardList() ?: return@postDelayed
            ProbeLog.log("P4", "back: page entry ${before.currentIndex} to ${after.currentIndex}, of ${after.size}")
        }, 600)
    }

    /* ---------- small helpers ---------- */

    private fun button(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        layoutParams = LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = dp(12) }
        setOnClickListener { onClick() }
    }

    private fun themeColor(attribute: Int): Int {
        val value = android.util.TypedValue()
        theme.resolveAttribute(attribute, value, true)
        return if (value.resourceId != 0) getColor(value.resourceId) else value.data
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
