/**
 * The `client`-class commands the browser client deliberately has no adapter
 * for, each with why no user can trip over that: the control is hidden or
 * explained there, or the caller already copes with the refusal.
 *
 * `__tests__/transport/BrowserClientCommands.test.ts` holds the app to it: a
 * `client` command called from `src/` needs a case in `clientAdapters.ts` or a
 * row here, so a new one cannot reach the browser unnoticed.
 */

const OWN_WINDOW = "the Connect window's own command; no browser page calls it";
const EXTERNAL_APPS = "launching and tracking apps on the machine the user sits at; the refusal is shown or swallowed";
const DRAG_OUT = "OS drag-and-drop out of the window; a browser drag stays in the page";
const THIS_MACHINE = "a reading of the machine the user sits at; the meter stays empty";
const PRINTERS = "the Print Manager says the browser prints; PDF Print uses the browser's dialog";
const VOICE = "a server has no microphone; `voiceInputOffered` hides input, read-aloud and settings";
const LIVE_BROWSER = "the live web page is a window of the desktop; the pane shows the refusal sentence";
const IDE = "an IDE on this machine; the menu rows come from the refused detection";

export const BROWSER_HIDDEN: Readonly<Record<string, string>> = {
  connect_forget: OWN_WINDOW,
  connect_open: OWN_WINDOW,
  connect_open_download: OWN_WINDOW,
  connect_pair: OWN_WINDOW,
  connect_status: OWN_WINDOW,
  connect_ws_close: OWN_WINDOW,
  connect_ws_open: OWN_WINDOW,
  connect_ws_send: OWN_WINDOW,

  close_tracked_window: EXTERNAL_APPS,
  embed_capability: EXTERNAL_APPS,
  launch_app: EXTERNAL_APPS,
  list_installed_apps: EXTERNAL_APPS,
  resolve_app_icon: EXTERNAL_APPS,
  untrack_window: EXTERNAL_APPS,

  cancel_file_drag: DRAG_OUT,
  drag_preview_icon: DRAG_OUT,
  start_file_drag: DRAG_OUT,
  take_dropped_paths: "the macOS window's own; a browser drop has no path to give",
  pty_drop_files: "a browser drop has no path; the terminal says so and points at upload or paste",

  gpu_memory_snapshot: THIS_MACHINE,
  gpu_process_snapshot: THIS_MACHINE,
  machine_load_snapshot: THIS_MACHINE,
  network_conn_type: THIS_MACHINE,
  network_identity: THIS_MACHINE,
  network_wifi_ssid: THIS_MACHINE,
  workspace_info: THIS_MACHINE,

  print_job_cancel: PRINTERS,
  print_jobs_cancel_all: PRINTERS,
  print_html_native: PRINTERS,
  print_pdf_native: PRINTERS,
  print_set_default: PRINTERS,
  print_set_enabled: PRINTERS,
  print_system_snapshot: PRINTERS,
  print_test_page: PRINTERS,

  voice_gpu_retry: VOICE,
  voice_listen_pause: VOICE,
  voice_listen_start: VOICE,
  voice_listen_stop: VOICE,
  voice_model_install_script: VOICE,
  voice_model_remove: VOICE,
  voice_natural_install_script: VOICE,
  voice_natural_remove: VOICE,
  voice_speak: VOICE,
  voice_speak_stop: VOICE,
  voice_status: VOICE,

  browser_capabilities: LIVE_BROWSER,
  browser_clear_data: LIVE_BROWSER,
  browser_close_live: LIVE_BROWSER,
  browser_download_decide: LIVE_BROWSER,
  browser_list_live: LIVE_BROWSER,
  browser_open_live: LIVE_BROWSER,

  detect_project_ides: IDE,
  open_project_in_ide: IDE,
  set_ide_launcher: IDE,

  set_project_agent_privacy: "decision D4: the local-models-only controls are hidden in a browser",
  agent_global_open: "the button is hidden in a browser (Settings, agent accounts)",
  sync_handoff_reveal: "the button is hidden in a browser",
  mail_contacts_import_thunderbird: "the button is hidden in a browser",
  agent_next_prompt: "the caller treats a refusal as no suggestion",
  mobile_attach_desktop_image: "the phone bridge of a desktop window; see `MobileBridgeHost`",
  mobile_desktop_images: "the phone bridge of a desktop window; see `MobileBridgeHost`",
  webview_renderer_restart: "the watchdog never asks: a browser manages its own renderer",
};
