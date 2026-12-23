//! The desktop window's host code: what `run()` in `lib.rs` puts around the
//! command list. The parts compiled without the `desktop` feature are pure
//! decisions their tests hold on every build.

pub(super) mod macos_menu;
#[cfg(feature = "desktop")]
pub(super) mod run_events;
#[cfg(feature = "desktop")]
pub(super) mod startup;
pub(super) mod webview_crash;
#[cfg(feature = "desktop")]
pub(super) mod window;
