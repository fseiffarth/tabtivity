//! The denials every Seatbelt profile starts with: the ways out of an
//! `(allow default)` sandbox. No later rule of a profile allows any of them
//! again (rules are last-match-wins).

/// Denied right after `(allow default)` (2442n). None of this has run on a Mac
/// from here; CI's macOS runner is what has to show it.
///
/// - `lsopen`, `appleevent-send`: starting a program outside the sandbox with
///   `open`, `open -a Terminal x.command` or any other LaunchServices launch,
///   and `osascript` / Apple Events driving another app (Terminal's `do
///   script`). Linux's fence reaches no display, session bus or portal, so
///   `xdg-open` there starts nothing either: a CLI's sign-in prints its URL in
///   the tab for the user to click, on both.
/// - `job-creation`: meant to stop `launchctl submit` / `bootstrap` starting a
///   job outside the sandbox. That it does is not yet shown.
/// - `process-info*`, allowed again for this sandbox's own processes: there is
///   no pid namespace on macOS, and another agent's process can hold a token
///   in its environment (Copilot's). That this also covers environment reads
///   through the `KERN_PROCARGS2` sysctl is not yet shown.
/// - `TIOCSTI`: queuing keystrokes on the terminal, for the unfenced login
///   shell a persistent tmux tab leaves after the agent exits (Linux denies it
///   by seccomp). The `defined?` guard means a macOS whose profile language
///   lacks the name silently goes without this one rule.
///
/// Also the probe profile of [`super::bwrap_available`], so a Mac that refuses
/// a rule starts no agent (fail closed) instead of one without it.
#[cfg(any(target_os = "macos", test))]
pub(crate) const SEATBELT_ESCAPE_DENIALS: &str = "\
(deny lsopen)
(deny appleevent-send)
(deny job-creation)
(deny process-info*)
(allow process-info* (target same-sandbox))
(if (defined? 'TIOCSTI) (deny file-ioctl (ioctl-command TIOCSTI)))
";
