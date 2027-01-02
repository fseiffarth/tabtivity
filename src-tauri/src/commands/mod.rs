pub mod agent_privacy;
pub mod agent_prompts;
pub mod agent_tasks;
pub mod agents;
pub mod app_update;
pub mod apps;
pub mod assistant;
pub mod boxes;
pub mod brand_migration;
pub mod browser;
pub mod caldav;
pub mod calendar;
// Window/OS-only (`client`): not in the server daemon's build.
#[cfg(feature = "desktop")]
pub mod clipboard;
pub mod cockpit_results;
pub mod copilot;
pub mod crash;
pub mod credentials;
pub mod debug;
pub mod default_apps;
pub mod exec_trust;
pub mod disk_usage;
pub mod format;
pub mod fs;
pub mod fs_watch;
pub mod git;
pub mod git_autopilot;
pub mod git_fork;
pub mod git_hosting;
pub mod git_peer;
pub mod git_publish;
pub mod git_pull;
pub mod global_machines;
pub mod hpc_ws;
// Window/OS-only (`client`): not in the server daemon's build.
#[cfg(feature = "desktop")]
pub mod ide;
pub mod checkpoints;
pub mod tab_archive;
pub mod local_loss;
pub mod local_runtime;
pub mod mail;
pub mod markdown;
pub mod markup_mcp;
pub mod markups;
pub mod model_speed;
pub mod inbox_download;
pub mod mobile_control;
pub mod monitor;
pub mod net_usage;
pub mod network;
pub mod ollama;
pub mod openvpn;
pub mod os_clock;
pub mod pdf_clip;
pub mod pdf_markup;
pub mod persist_lane;
pub mod port_forward;
pub mod power;
// Window/OS-only (`client`): not in the server daemon's build.
#[cfg(feature = "desktop")]
pub mod presenter;
// Agent print requests approved in a print preview (window or browser).
pub mod print_mcp;
// Window/OS-only (`client`): not in the server daemon's build.
#[cfg(feature = "desktop")]
pub mod dropped_files;
#[cfg(feature = "desktop")]
pub mod print_html;
#[cfg(feature = "desktop")]
pub mod print_native;
// Window/OS-only (`client`): not in the server daemon's build.
#[cfg(feature = "desktop")]
pub mod printing;
pub mod project_docs;
pub mod project_runtime;
// Full project export/import — move a project to another computer
// (docs/context/project_transfer.md).
pub mod project_transfer;
pub mod projects;
pub mod python;
pub mod remote;
pub mod remote_runtime;
pub mod remote_unpair;
pub mod root_mcp;
pub mod sample_project;
pub mod search;
pub mod settings;
pub mod share;
pub mod shared_calendar;
pub mod sheets;
pub mod skills;
pub mod slurm;
// Dictionary spell check for the native editors (services::spell).
pub mod spell;
pub mod sqlite;
pub mod ssh;
// Window/OS-only (`client`): not in the server daemon's build.
#[cfg(feature = "desktop")]
pub mod subwindow;
// Connect to a server (hosted plan §7.2, P5): a window and its socket bridge.
#[cfg(feature = "desktop")]
pub mod connect;
pub mod sync;
pub mod sync_handoff;
pub mod synctex;
// Tab messaging's user surface; the lane is served by the window and a server
// daemon (`Runtime::serves_tabs`).
pub mod tabs_mcp;
pub mod tfevents;
pub mod terminal;
pub mod tex;
pub mod timer;
pub mod usage_stats;
// Project VMs (docs/vm_projects_plan.md): doctor/boot/shutdown/knobs + the
// "Download to…" SFTP exit for mirrorless remote projects.
pub mod vm;
// Window/OS-only (`client`): not in the server daemon's build. The desktop's
// speech engine (docs/desktop_voice_plan.md).
#[cfg(feature = "desktop")]
pub mod voice;
pub mod workspace;
