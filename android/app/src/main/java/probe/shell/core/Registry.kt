package probe.shell.core

import probe.shell.background.backgroundProbes
import probe.shell.voice.voiceProbes
import probe.shell.web.webProbes

/** Every probe, in the plan's order. */
fun allProbes(): List<Probe> =
    (webProbes() + backgroundProbes() + voiceProbes()).sortedBy { it.id.drop(1).toInt() }
