package probe.shell.core

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.zxing.integration.android.IntentIntegrator
import probe.shell.web.WebActivity
import java.io.File

/** The list of probes: steps, buttons, a verdict each, and the report. */
class MainActivity : Activity() {
    private class Card(val probe: Probe, val heading: TextView, val status: TextView, val tail: TextView)

    private val cards = mutableListOf<Card>()
    private var stopListening: (() -> Unit)? = null
    private lateinit var desktopField: EditText

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(32))
        }
        val scroll = ScrollView(this).apply {
            clipToPadding = false
            addView(column)
        }
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(scroll)

        column.addView(text("Phone probe", 22f, bold = true))
        column.addView(text(deviceSummary().joinToString("\n"), 13f))
        column.addView(button("Scan pairing QR") { scan() })
        column.addView(text("On the desktop: Settings, Mobile, Add device. The scan fills in the address and the code.", 13f))
        desktopField = EditText(this)
        column.addView(addressField("Desktop address (https://…)", ProbeSettings.origin, desktopField) { ProbeSettings.origin = it })
        column.addView(addressField("Stream test address (optional, P6)", ProbeSettings.streamOrigin) { ProbeSettings.streamOrigin = it })
        column.addView(row(button("Send report") { sendReport() }, button("Clear log") { confirmClear() }))
        allProbes().forEach { column.addView(card(it)) }
    }

    private fun scan() {
        @Suppress("DEPRECATION")
        IntentIntegrator(this)
            .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
            .setPrompt("Point at the QR on the desktop")
            .setBeepEnabled(false)
            .setOrientationLocked(false)
            .initiateScan()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val result = IntentIntegrator.parseActivityResult(requestCode, resultCode, data) ?: return
        val link = result.contents
        if (link == null) {
            ProbeLog.log("P1", "QR scan ended without a code")
            return
        }
        val code = PairingLink.codeOf(link)
        val address = PairingLink.addressOf(link)?.let(ProbeSettings::originOf)
        if (code == null || address == null) {
            ProbeLog.log("P1", "a scanned QR was refused: not a pairing link")
            Toast.makeText(this, "This is not the QR from Add device", Toast.LENGTH_LONG).show()
            return
        }
        val saved = ProbeSettings.origin
        if (saved == null || saved == address) {
            pair(address, code)
        } else {
            AlertDialog.Builder(this)
                .setTitle("Use another desktop?")
                .setMessage("The QR is for $address. The saved address is $saved.")
                .setPositiveButton("Use the new one") { _, _ -> pair(address, code) }
                .setNegativeButton("Cancel", null)
                .show()
        }
    }

    private fun pair(address: String, code: String) {
        ProbeSettings.origin = address
        desktopField.setText(address)
        desktopField.error = null
        ProbeLog.log("P1", "a pairing QR was scanned")
        WebActivity.pair(this, code)
    }

    override fun onStart() {
        super.onStart()
        refresh()
        stopListening = ProbeLog.listen { refresh() }
        window.decorView.postDelayed(statusTick, STATUS_MS)
    }

    /** A long run's status changes without logging anything. */
    private val statusTick = object : Runnable {
        override fun run() {
            refresh()
            window.decorView.postDelayed(this, STATUS_MS)
        }
    }

    override fun onStop() {
        stopListening?.invoke()
        stopListening = null
        window.decorView.removeCallbacks(statusTick)
        super.onStop()
    }

    private var refreshQueued = false

    /** At most twice a second: a probe may log in bursts. */
    private fun refresh() {
        if (refreshQueued) return
        refreshQueued = true
        window.decorView.postDelayed({
            refreshQueued = false
            val byProbe = ProbeLog.lines().groupBy { ProbeLog.probeOf(it) }
            cards.forEach { card ->
                val mark = when (ProbeSettings.verdict(card.probe.id)) {
                    "pass" -> "  ✓ passed"
                    "fail" -> "  ✗ failed"
                    else -> ""
                }
                card.heading.text = "${card.probe.id} · ${card.probe.title}$mark"
                card.status.text = card.probe.status()
                card.status.visibility = if (card.status.text.isEmpty()) View.GONE else View.VISIBLE
                card.tail.text = byProbe[card.probe.id].orEmpty().takeLast(6).joinToString("\n") { it.drop(6) }
                card.tail.visibility = if (card.tail.text.isEmpty()) View.GONE else View.VISIBLE
            }
        }, 500)
    }

    private fun card(probe: Probe): View {
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        val heading = text("${probe.id} · ${probe.title}", 17f, bold = true).apply {
            setPadding(0, dp(18), 0, dp(6))
            setOnClickListener { body.visibility = if (body.visibility == View.GONE) View.VISIBLE else View.GONE }
        }
        val status = text("", 14f)
        val tail = text("", 11f).apply {
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
        }
        body.addView(text(probe.steps.mapIndexed { index, step -> "${index + 1}. $step" }.joinToString("\n"), 14f))
        body.addView(text("Passes when: ${probe.pass}", 14f))
        probe.actions.forEach { action ->
            body.addView(button(action.label) {
                ProbeLog.log(probe.id, "tapped: ${action.label}")
                try {
                    action.run(this)
                } catch (error: Exception) {
                    ProbeLog.log(probe.id, "action failed: $error")
                    Toast.makeText(this, error.toString(), Toast.LENGTH_LONG).show()
                }
            })
        }
        body.addView(row(
            button("Passed") { setVerdict(probe, "pass") },
            button("Failed") { setVerdict(probe, "fail") },
            button("Add note") { askNote(probe) },
        ))
        body.addView(tail)
        cards.add(Card(probe, heading, status, tail))
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(heading)
            addView(status)
            addView(body)
        }
    }

    private fun setVerdict(probe: Probe, value: String) {
        ProbeSettings.setVerdict(probe.id, if (ProbeSettings.verdict(probe.id) == value) null else value)
    }

    private fun askNote(probe: Probe) {
        val input = EditText(this)
        AlertDialog.Builder(this)
            .setTitle("${probe.id}: what happened?")
            .setView(input)
            .setPositiveButton("Save") { _, _ ->
                val note = input.text.toString().trim()
                if (note.isNotEmpty()) ProbeLog.log(probe.id, "note: $note")
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun confirmClear() {
        AlertDialog.Builder(this)
            .setMessage("Delete every logged result?")
            .setPositiveButton("Delete") { _, _ ->
                ProbeLog.clear()
                refresh()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    /** Shares the whole log as a text file through the system's chooser. */
    private fun sendReport() {
        val verdicts = allProbes().map { "${it.id} ${it.title}: ${ProbeSettings.verdict(it.id) ?: "no verdict"} ${it.status()}".trim() }
        val report = (deviceSummary() + "" + verdicts.map(ProbeLog::redact) + "" + ProbeLog.lines().map(ProbeLog::redact)).joinToString("\n")
        val file = File(cacheDir, "report/phone-probe-report.txt")
        file.parentFile?.mkdirs()
        file.writeText(report)
        val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
        val send = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = ClipData.newRawUri(null, uri)
        startActivity(Intent.createChooser(send, "Send report"))
    }

    private fun addressField(label: String, value: String?, input: EditText = EditText(this), save: (String?) -> Unit): View {
        input.apply {
            hint = label
            setText(value.orEmpty())
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            isSingleLine = true
        }
        val store = button("Save") {
            val typed = input.text.toString()
            val origin = ProbeSettings.originOf(typed)
            if (origin == null && typed.isNotBlank()) {
                input.error = "An https:// address is needed"
            } else {
                save(origin)
                input.setText(origin.orEmpty())
                Toast.makeText(this, if (origin == null) "Cleared" else "Saved", Toast.LENGTH_SHORT).show()
            }
        }
        return LinearLayout(this).apply {
            addView(input, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(store)
        }
    }

    private fun text(value: String, size: Float, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size
        if (bold) typeface = Typeface.DEFAULT_BOLD
        setPadding(0, dp(3), 0, dp(3))
    }

    private fun button(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        setOnClickListener { onClick() }
    }

    private fun row(vararg views: View) = LinearLayout(this).apply {
        views.forEach { addView(it, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f)) }
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private companion object {
        const val STATUS_MS = 10_000L
    }
}
