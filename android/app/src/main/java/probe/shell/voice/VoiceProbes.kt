package probe.shell.voice

import probe.shell.core.Probe

fun voiceProbes(): List<Probe> = listOf(speechProbe(), bluetoothProbe(), carProbe())
