package probe.shell.core

import android.app.Activity

/** One button on a probe's card. `run` is called on the main thread. */
class ProbeAction(val label: String, val run: (Activity) -> Unit)

/**
 * One row of the Phase 0 table in docs/android_app_plan.md.
 * `steps` is what the person does, in order, in plain words; `pass` is the
 * line the result is held to; `status` is a one-line live summary, read each
 * time the card is drawn.
 */
class Probe(
    val id: String,
    val title: String,
    val steps: List<String>,
    val pass: String,
    val actions: List<ProbeAction>,
    val status: () -> String = { "" },
)
