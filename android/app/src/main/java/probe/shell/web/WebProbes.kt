package probe.shell.web

import probe.shell.core.Probe
import probe.shell.core.ProbeAction
import probe.shell.core.ProbeSettings

private fun page(label: String, task: String) = ProbeAction(label) { WebActivity.open(it, task) }

private fun result(key: String): () -> String = { ProbeSettings.prefs.getString("web.$key.result", null) ?: "Not run yet" }

fun webProbes(): List<Probe> {
    TestProfiles.sweepLastRun()
    return listOf(
        Probe(
            "P1", "Pairing survives a restart",
            listOf(
                "On the desktop open Settings, Mobile, and press Add device. A QR appears.",
                "Tap Scan pairing QR at the top of this screen, point at the QR, and finish the pairing. Without a camera: save the address at the top, tap Open the page, and type the code.",
                "Wait until you see your projects. Tap Check storage now.",
                "Open the phone's Settings, Apps, Phone probe, and tap Force stop.",
                "Open this app, tap Open the page, wait 15 seconds. Unlock it if it asks. Tap the round button, then P1: check storage now.",
                "Restart the phone and do step 5 again.",
                "Read the two lines above: after a restart and after a reboot.",
            ),
            "the device key and the service worker survived both, and the page signs in again without a new pairing. The session cookie ends after 12 hours by itself.",
            listOf(page("Open the page", WebActivity.OPEN), page("Paste pairing link", WebActivity.PAIR), page("Check storage now", WebActivity.STORAGE)),
            StorageCheck::status,
        ),
        Probe(
            "P2", "Everyday use of the page",
            listOf(
                "Pair first (P1).",
                "Tap Open the checklist. Pick a line, read it, tap Try it now.",
                "Try it in the page. Tap the round button, then P2: checklist, and mark the line Works or Fails.",
                "Do all lines. The app counts connections, files and copies by itself.",
            ),
            "every line works. Terminal, PDF, pen, files, download and copy matter most.",
            listOf(page("Open the checklist", WebActivity.PARITY), page("Open the page", WebActivity.OPEN)),
            ParityList::status,
        ),
        Probe(
            "P3", "What the page may use",
            listOf(
                "Pair first (P1). Wait until you see your projects.",
                "Tap Test the APIs. A white card shows one test at a time.",
                "Tap Run this test. If a sheet or a question opens, answer or close it. Go on until the card is gone.",
                "If the card stays grey, wait up to one minute.",
                "The last test opens the browser. Come back to this app after it.",
            ),
            "the table is complete. \"Absent\" and \"refuses\" are results, not failures: they say what the app must do itself.",
            listOf(page("Test the APIs", WebActivity.APIS)),
            result("p3"),
        ),
        Probe(
            "P4", "Keyboard, edges and back",
            listOf(
                "Tap Run the layout test. A yellow box appears and the keyboard opens and closes twice. If it does not open, tap the yellow box.",
                "Turn the phone sideways and run it again.",
                "Open a tab with a terminal and tap its text box. Is the box above the keyboard, and is the last line visible? Add a note.",
                "Tap the round button, choose Use padded view (or Use edge-to-edge) and look at step 3 again.",
                "Open a project, a tab and a sheet. Swipe back three times. Each swipe must close one thing. At the project list the next swipe leaves.",
            ),
            "in at least one of the two views nothing is hidden by the keyboard or the bars, and back closes one thing at a time.",
            listOf(page("Run the layout test", WebActivity.LAYOUT), page("Open the page", WebActivity.OPEN)),
            result("p4"),
        ),
        Probe(
            "P5", "Who gets the app's bridge",
            listOf("Tap Run. No desktop and no network is needed.", "Wait for the line that starts with \"result\"."),
            "6 as wanted, 0 wrong, 0 not measured.",
            listOf(ProbeAction("Run") { BenchActivity.open(it, "P5") }),
            result("p5"),
        ),
        Probe(
            "P12", "Two desktops, two stores",
            listOf("Tap Run. No desktop and no network is needed.", "Wait for the line that starts with \"result\"."),
            "4 kept apart, 0 shared, 0 not measured.",
            listOf(ProbeAction("Run") { BenchActivity.open(it, "P12") }),
            result("p12"),
        ),
    )
}
