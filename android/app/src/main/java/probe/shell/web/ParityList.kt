package probe.shell.web

import android.app.Activity
import android.app.AlertDialog
import probe.shell.core.ProbeLog
import probe.shell.core.ProbeSettings

/** P2: the guided list. The person looks; the counts back it up. */
object ParityList {
    private class Item(val id: String, val title: String, val task: String)

    private val items = listOf(
        Item("socket", "Terminal", "Open a project and a tab with a terminal. Type a short command. Does the text show at once and does the answer come?"),
        Item("scroll", "Terminal scrolling", "Scroll the terminal up and down with a finger. Is the text sharp and does it follow?"),
        Item("wake", "Coming back", "With the terminal open, turn the screen off for one minute. Turn it on. Does the terminal go on without a reload?"),
        Item("pdf", "PDF in Mark up", "Open a PDF in Mark up. Do its pages show?"),
        Item("pen", "Pen", "In Mark up, draw a line with a pen, or a finger if you have no pen. Does the line follow, and does it stay?"),
        Item("files", "Attach files", "In a tab, attach two files from the phone in one go. Do both arrive?"),
        Item("camera", "Take a photo", "In a tab, choose the camera and take a photo. Does the photo arrive?"),
        Item("download", "Download", "Download a file from the page. Open it from the phone's Downloads. Is it complete?"),
        Item("copy", "Copy", "Copy something in the page with its own copy button. Paste it in another app. Is it the same text?"),
        Item("paste", "Paste", "Copy a word in another app. Paste it into a text box of the page. Does it arrive?"),
        Item("link", "Outside link", "Tap a link to another website in the page. Does it open in the browser, not here?"),
    )

    private fun mark(item: Item) = ProbeSettings.prefs.getString("web.p2.${item.id}", null)

    fun status(): String {
        val works = items.count { mark(it) == "works" }
        val fails = items.filter { mark(it) == "fails" }.joinToString(", ") { it.title }
        return "Checked: $works of ${items.size} work" + if (fails.isEmpty()) "" else "; fails: $fails"
    }

    fun show(activity: Activity) {
        val labels = items.map { "${it.title}: ${mark(it) ?: "not checked"}" }.toTypedArray<CharSequence>()
        AlertDialog.Builder(activity).setTitle("What works in the page?")
            .setItems(labels) { _, index -> ask(activity, items[index]) }
            .setNegativeButton("Close", null).show()
    }

    private fun ask(activity: Activity, item: Item) {
        fun answer(value: String) {
            ProbeSettings.prefs.edit().putString("web.p2.${item.id}", value).apply()
            ProbeLog.log("P2", "${item.title}: $value")
            show(activity)
        }
        AlertDialog.Builder(activity).setTitle(item.title).setMessage("${item.task}\n\nClose this, try it, then come back here.")
            .setPositiveButton("Works") { _, _ -> answer("works") }
            .setNegativeButton("Fails") { _, _ -> answer("fails") }
            .setNeutralButton("Try it now", null).show()
    }
}
