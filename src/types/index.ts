import type { LinkOpenTarget } from "./browser";
import type { PyMainVerdict } from "../lib/terminal/pythonMainCache";
import type { AgentCron } from "../lib/agents/agentCron";
import type { CursorPack } from "../lib/theme/cursorPacks";
import type { TranslationKey } from "../lib/i18n";
import type { TrustRequest } from "../lib/execTrust";
import { MOBILE_ACCESS_KEY, MOBILE_DEVICES_KEY, MOBILE_HOST_KEY } from "../lib/brand";

export interface GlobalAppEntry {
  exec: string;
  visible: boolean;
  [key: string]: unknown;
}

/**
 * Per-file-type native-viewer preferences (#48). Keys are snake_case to match
 * the Rust `ViewerPref` serde serialization so settings.json round-trips. Keyed
 * by a viewer-type id (see VIEWER_PREF_TYPES in fileUtils).
 */
/**
 * Completion-length mode for local autocomplete (#45 modes), mirroring the Rust
 * `CompletionMode`: how much the model is asked to complete at the caret.
 *  - `"sentence"` — finish the current word/sentence/line (default).
 *  - `"block"` — finish the current code block / paragraph (multi-line).
 *  - `"scope"` — complete the whole enclosing function or scope.
 */
export type AutocompleteMode = "sentence" | "block" | "scope";
/** When an editor asks for a suggestion: after a typing pause, or only on request. */
export type AutocompleteTrigger = "auto" | "manual";

/**
 * Category of an editor proofreading issue. Drives the underline colour in the
 * editor overlay; the dictionary spell check only ever reports `"spelling"`.
 *  - `"spelling"` — a misspelled word / typo (red).
 *  - `"grammar"` — a grammar or punctuation mistake (blue).
 *  - `"style"` — a style/wording suggestion (green).
 */
export type GrammarCategory = "spelling" | "grammar" | "style";

/**
 * One proofreading issue returned by the dictionary spell check (`spell_check`),
 * mirroring the Rust `GrammarIssue`. `bad` is the exact offending substring (the frontend
 * locates it in the draft to draw the underline); `line` is its 1-based line in
 * the checked text, used as a disambiguation hint when resolving the range.
 */
export interface GrammarIssue {
  line: number;
  bad: string;
  suggestion: string;
  category: GrammarCategory;
  message: string;
}

export interface ViewerPref {
  /** Whether this native viewer is used at all. Absent/true → render in-app;
   *  false → the type opts out and its files open in the external default app. */
  enabled?: boolean;
  /** Whether Ctrl+Space local autocomplete is enabled for this type (#45). */
  autocomplete?: boolean;
  /** Default completion-length mode for this type (#45 modes). Cycled live
   *  in-editor with Shift+Tab while a suggestion is showing; absent → "sentence". */
  autocomplete_mode?: AutocompleteMode;
  /** Whether the dictionary (Hunspell) spell check is enabled for this type.
   *  Needs no model — deterministic, milliseconds, offline. Default OFF: red
   *  underlines nobody asked for are noise in a code editor. */
  spell_check?: boolean;
  /** Whether the TeX editor typesets the snippet under the pointer and shows it
   *  in a hover card (#tex-hover-preview). Read only for the `"tex"` entry, and
   *  absent means ON — the opposite default to the two toggles above, which are
   *  opt-in because they call a model. */
  hover_preview?: boolean;
  /** Editor font size in px for this type's in-app code editor. Adjusted from
   *  the viewer's A−/A+ controls (or Ctrl +/−/0); unset falls back to 12px. */
  font_size?: number;
}

/**
 * A serializable keyboard chord (Group L / #62). Mirrors the Rust `ChordDescriptor`
 * and `src/lib/shortcuts/shortcuts.ts`'s `ChordDescriptor`. `key` is a normalized
 * `KeyboardEvent.key`; modifier flags default to false when absent.
 */
export interface KeyboardChord {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
  altGr?: boolean;
}

/** A custom OpenAI-compatible endpoint (`Settings::agent_api_custom_endpoints`,
 *  backend `schema::settings::CustomEndpoint`). Slot `n` is the provider
 *  `custom-<n>`; its key is in the keyring, its limit in
 *  `agent_api_token_limits`. Never a secret. */
export interface CustomEndpoint {
  slot: number;
  label: string;
  base_url: string;
  models: string[];
}

/** A saved local-model runtime as `settings.json` holds it
 *  (`Settings::local_runtimes`, backend `schema::settings::LocalRuntimeSetting`).
 *  Unvalidated: the UI reads `list_local_runtimes` instead. */
export interface LocalRuntimeSetting {
  id: string;
  kind: string;
  base_url: string;
  listener_uid?: number;
  label?: string;
}

/** The runtime kinds (`services::local_runtime::RuntimeKind`). */
export type LocalRuntimeKind = "llama_server" | "lmstudio" | "lemonade" | "omlx" | "openai_compat";

/** One answer of the runtime seam: known, or a reason code (`WHY_*` in
 *  `services::local_runtime`) the UI words. */
export type RuntimeAnswer<T> = { state: "known"; value: T } | { state: "unsupported"; value: string };

/** `list_local_runtimes` / `add_local_runtime` row. `kind` is as saved (a
 *  kind this build does not know arrives as written, status `unsupported_kind`). */
export interface LocalRuntimeInfo {
  id: string;
  kind: string;
  label: string | null;
  /** Canonical `http://host:port[/prefix]`; null unless status is `ok`. */
  baseUrl: string | null;
  listenerUid: number | null;
  remote: boolean;
  status: "ok" | "unsupported_kind" | "invalid";
  /** The error string (`local_runtime_*` code, `: ` detail) unless `ok`. */
  problem: string | null;
  /** A runtime on a connected machine (`services::local_runtime::host_bound`
   *  `HostInfo`): which machine, its state, whether a key is saved. Absent for
   *  a runtime on this computer. */
  host?: RuntimeHostInfo;
  /** Whether a key is saved, for a runtime on this computer that takes one (oMLX);
   *  absent for any other. The key itself never crosses. */
  hasKey?: boolean;
  /** How many requests one loaded model answers at once, for a runtime that takes the
   *  setting (llama.cpp on this computer, LM Studio); absent for any other. */
  parallel?: number;
}

/** The one state vocabulary of a runtime on a connected machine (plan decision 16). */
export type RuntimeHostState =
  | "unsupported_os"
  | "host_disconnected"
  | "tunnel_down"
  | "listener_refused"
  | "owner_unknown"
  | "not_answering"
  | "needs_key"
  | "ok";

/** Where the machine of a host-bound runtime is configured. */
export type RuntimeHostSource =
  | { kind: "project_host"; projectId: string; hostId: string }
  | { kind: "global_machine"; id: string };

/** What a host-bound runtime listed last (`tunnel::LastListing`): the + menu
 *  shows it with nothing dialled. `at` is seconds since the epoch. */
export interface RuntimeLastListing {
  models: { id: string; contextLength?: number }[];
  routes?: { chat?: boolean; responses?: boolean; messages?: boolean };
  at: number;
}

/** `LocalRuntimeInfo.host`. Never the key, never an SSH host name where the machine has a label. */
export interface RuntimeHostInfo {
  /** The machine's display label. */
  label: string;
  remotePort: number;
  state: RuntimeHostState;
  /** A key is saved (the key itself never crosses). */
  hasKey: boolean;
  source: RuntimeHostSource;
  /** With `listener_refused`: whose listener the owner check found. */
  note?: { uid: number; account?: string | null };
  lastListing?: RuntimeLastListing;
}

/** A machine as the renderer names it to the runtime commands: ids only. */
export type RuntimeMachine =
  | { source: "project"; projectId: string; hostId?: string }
  | { source: "machine"; machineId: string };

/** `remote_runtime_hosts` row: a machine a runtime may name. */
export interface RemoteRuntimeHost {
  source: "project" | "machine";
  projectId?: string;
  hostId?: string;
  machineId?: string;
  label: string;
  connected: boolean;
  hasRuntime: boolean;
}

/** What Add, Connect tunnel and a key change answer. */
export interface RemoteRuntimeAnswer {
  runtime: LocalRuntimeInfo;
  problem?: string;
}

/** What "Find models on <machine>" found (`find_remote_runtime`). */
export type FindRuntimeAnswer =
  | { found: "added"; runtime: LocalRuntimeInfo; problem?: string }
  | { found: "other_account"; uid: number; account?: string | null }
  | { found: "nobody" }
  | { found: "owner_unknown" };

export type RuntimeEndpointState = "present" | "absent" | "unknown";

/** `probe_local_runtime` / `probe_local_runtime_url`. */
export interface LocalRuntimeProbe {
  engine: RuntimeAnswer<{ engine: string; version: string | null }>;
  endpoints: RuntimeAnswer<{ chat: RuntimeEndpointState; responses: RuntimeEndpointState; messages: RuntimeEndpointState; infill: RuntimeEndpointState }>;
  modelCount: RuntimeAnswer<number>;
}

/** One model of a runtime (`services::local_runtime::RuntimeModel`). */
export interface RuntimeModel {
  id: string;
  size: number | null;
  contextLength: number | null;
}

/** `list_runtime_models`. */
export interface RuntimeModelList {
  models: RuntimeAnswer<RuntimeModel[]>;
  resident: RuntimeAnswer<string[]>;
  /** `known` when a model can be loaded and unloaded from here, else the reason code. */
  load: RuntimeAnswer<null>;
  /** The ids Delete works on, or why the runtime has no delete (`no_delete_api`, `not_router`).
   *  A listed model missing from a `known` list is one the runtime will not remove. */
  removable: RuntimeAnswer<string[]>;
}

/** `local_runtime_process`: what the panel can offer for starting the runtime. */
export interface RuntimeProcessState {
  /** `known` when this app can start it from here, else the reason code (`not_installed`
   *  turns into an install offer). */
  start: RuntimeAnswer<null>;
  /** This run started it and still holds it, so Stop works. */
  owned: boolean;
}

/** `local_runtime_install_offer`: an install the backend runs in the install sandbox
 *  (the command and its address never leave it). */
export interface RuntimeInstallOffer {
  /** The pinned upstream version, when the install pins one. */
  version: string | null;
}

/** `local_runtime_update_offer`: a newer program than the app's own copy. A pinned kind (llama.cpp,
 *  Lemonade) names both versions; LM Studio has no pin, so both are null: the update reruns the
 *  vendor's installer, and nobody knows beforehand whether a newer one exists. */
export interface RuntimeUpdateOffer {
  /** The version folder the app's copy sits in, null for an unpinned kind. */
  installed: string | null;
  /** The version this app release pins, null for an unpinned kind. */
  target: string | null;
}

/** The `local-runtime-install-progress` event of an install (or an update): one output line. */
export interface RuntimeInstallEvent {
  id: string;
  line: string;
}

/** The `local-runtime-pull-progress` event of a download. */
export interface RuntimePullEvent {
  id: string;
  model: string;
  /** `starting`, `downloading` or `done`. */
  status: string;
  completed: number | null;
  total: number | null;
}

/**
 * A user-defined "custom agent" — an arbitrary CLI the user wants offered in the
 * add-tab menu's Agents group alongside the built-in agents (Claude, Codex, …).
 * It is just a launch command: Tabtivity spawns `cmd` (+ `args`, `env`) in the
 * project directory as an `agent` tab. Persisted in `Settings.custom_agents` and
 * added/removed from the "＋ Add agent…" dialog.
 *
 * Unlike a built-in agent it carries no install command and no session-capture
 * machinery. The one optional capability is `resumeArgs`: a "continue the most
 * recent session" flag (e.g. `["--continue"]`) that, when set, promotes the tab
 * to the *cwd-continue* resume tier — it survives a restart and respawns with
 * these args (exactly how Qwen/OpenCode resume). Unset ⇒ launch-only, dropped on
 * restart like Gemini/Aider.
 */
export interface CustomAgent {
  /** Stable id minted at creation; also the persisted map key / React key. */
  id: string;
  /** Display label in the Agents menu. */
  label: string;
  /** Binary/command to spawn. Probed on PATH (or as a file path when it contains
   *  a separator) for the menu's installed/greyed state. */
  cmd: string;
  /** Optional launch args, prepended before any resume args. */
  args?: string[];
  /** Optional environment variables set on the tab's process. */
  env?: Record<string, string>;
  /** Optional "continue last session" flag(s). When non-empty the tab is
   *  restart-resumable (see the interface note). */
  resumeArgs?: string[];
  /** Optional one-line install command (e.g. `npm install -g @scope/pkg`). When
   *  the agent's binary isn't found, the manage dialog offers a one-click button
   *  that runs this in a fresh root terminal tab (Tabtivity's install-via-tab
   *  policy — never a copy-it-yourself step). */
  installCmd?: string;
}

/** The views of the shared file viewer's switcher (`ProjectFilesView`), named
 *  here because the side panel persists its last one in `Settings`. */
export type FilesPanelView =
  | "files"
  | "windows"
  | "git"
  | "agents"
  | "orange"
  | "sessions"
  | "archive"
  | "jobs"
  | "remarks"
  | "todo"
  | "clis";

/** `Settings.assistant_settings` (Rust `schema::settings::AssistantSettings`):
 *  the chat assistant's options. Every key optional; an absent block is the
 *  defaults. */
export interface AssistantSettings {
  /** The CLI a new chat starts with (an assistant CLI id). */
  default_cli?: string;
  /** The model a new chat starts with. */
  default_model?: string;
  /** Warm start (`lib/assistantWarm`): start the saved cloud-CLI chat in the
   *  background once the window has settled. Absent is on; only `false` is
   *  written. Frontend-only: the Rust struct keeps it in its flattened
   *  `extra`, so it round-trips without a backend field. */
  preload?: boolean;
  /** Where the web lane's `web_search` looks (plan decision 7). Unset: none. */
  search?: {
    /** `"searxng"` or `"ollama"`. */
    kind?: "searxng" | "ollama";
    /** The SearXNG instance's base URL. The Ollama key is in the keychain. */
    searxng_url?: string;
  };
}

export interface Settings {
  /** The file's revision (headless owner plan, H1): every write moves it, and
   * the whole-document `save_settings` fallback is refused when the file moved
   * on since this object was loaded. `patch_settings` never needs it. */
  rev?: number;
  debug?: boolean;
  [MOBILE_HOST_KEY]?: {
    enabled: boolean;
    display_name?: string;
    port?: number;
    serve_origin?: string;
    /** A paired phone may mark read/unread and star. Unset is off. */
    mail_actions?: boolean;
    /** A paired phone may read mail at all. Unset is ON (what pairing always
     * meant); an explicit false hides accounts, folders and bodies. */
    mail_read?: boolean;
    /** A paired phone may send a plain-text reply whose recipient the desktop
     * derives from the original. Unset is off; independent of `mail_actions`. */
    mail_reply?: boolean;
    /** A paired phone may reach the root console's tabs. Unset is off; the
     * sidecar also holds it closed while root-agent writes are not staged
     * behind the fence (`docs/context/root_console.md`, "On the phone"). */
    root_access?: boolean;
    /** A paired phone may browse and read (never change) its Mobile projects'
     * files. Unset is off; read by the sidecar per request. */
    project_files?: boolean;
    /** A paired phone may add new files to a plain folder of its Mobile
     * projects ("Upload here"; never overwrites, no dot folders). Unset is off;
     * only in effect while `project_files` is on too. Read by the sidecar per
     * request. */
    project_uploads?: boolean;
    /** A paired phone may resolve a remote project's diverged files from its
     * Diverged list (take a side, upload a new file, complete a deletion).
     * Unset is off; only in effect while `project_files` is on too. Read by
     * the sidecar per request. */
    project_sync?: boolean;
    /** A paired phone's PDF reader may write remarks and highlights into a
     * project PDF (Annotate; appended, never over a file changed since it was
     * read). Unset is off; only in effect while `project_files` is on too. Read
     * by the sidecar per request. */
    project_remarks?: boolean;
    /** Quitting Tabtivity leaves the Mobile host running (headless owner). Unset
     * is off; read by the quit path. */
    stay_after_quit?: boolean;
    /** Serve the desktop app to a browser on this machine (hosted plan P2,
     * Settings → Mobile → Browser access). Unset is off; loopback only; read
     * by the sidecar at start. */
    browser_client?: boolean;
    /** Paired phones may see and open shell tabs at all; each phone's own
     * switch (its device record's `shell_tabs`) must allow it too. Unset is
     * off (the phone is agents-only); read by the sidecar per catalog load
     * and repeated by the desktop bridge. */
    shell_tabs?: boolean;
    /** A paired phone may list and attach this desktop's clipboard image and
     * newest screenshots, downloads and pictures (+ → Desktop). Unset is off;
     * read by the sidecar per request and repeated by the window's commands. */
    desktop_images?: boolean;
    /** A paired phone may list the Ollama models installed here and load or
     * unload them (never download or delete). Unset is on; an explicit false
     * closes the routes. Read by the sidecar per request and repeated by the
     * desktop bridge (`lib/mobileLocalModels`). */
    local_models?: boolean;
    /** A paired phone may use the chat assistant. Unset is ON; an explicit
     * false closes it. Only in effect while the experimental `assistant` flag
     * is on. Read by the sidecar per catalog load and repeated by the desktop
     * bridge. Every writer of this block must carry it (a settings patch is
     * shallow: a block that omits it drops it). */
    assistant_access?: boolean;
    /** The paired phones that may use the chat assistant, as a project's or
     * box's list (device ids). Absent is every phone, also those paired later;
     * an empty list, none. Narrows `assistant_access`, never opens it. Carried
     * by every writer of this block, like `assistant_access`. */
    assistant_devices?: string[];
    /** The paired phones that may open the root console (device ids). Unlike
     * every other list this one is opt-in: absent or empty is no phone, so a
     * phone paired later starts off root. Narrows `root_access`, never opens
     * it. Carried by every writer of this block, like `assistant_devices`. */
    root_devices?: string[];
    /** The other desktops' phone-host origins (same tailnet,
     * `https://<machine>.<tailnet>.ts.net[:port]`) whose phone app may frame
     * this desktop's phone UI and be framed by it
     * (`docs/phone_multi_desktop_plan.md`). The sidecar re-validates every
     * entry per request and drops a bad one. Carried by every writer of this
     * block, like `root_devices`. */
    linked_desktops?: string[];
  };
  /** Show Tabtivity Mobile's host-connection control in the desktop header. This
   * defaults to on when Mobile itself is enabled; an explicit false hides it. */
  mobile_indicator?: boolean;
  /** Server mode only (hosted plan §6.7): the features this user switched off
   * for themselves (`"mail"`, `"calendar"`, `"todo"`). Ignored on the desktop. */
  disabled_features?: string[];
  /** Is the header's machine-state cluster (connection, battery, Mobile, VPN,
   * Machines, CPU/RAM/GPU) expanded into the bar? Unset means collapsed to a
   * single summary lamp; anything non-nominal shows itself regardless. */
  header_status_expanded?: boolean;
  /** Keep the top bar in the layout in the window's fullscreen mode instead of
   * auto-hiding it at the screen edge. Unset means auto-hide. */
  header_fullscreen_pinned?: boolean;
  /** Top-bar placement overrides by item id (`lib/headerPins`): `true` keeps the
   * item in the bar while the chevron is collapsed, `false` folds it behind the
   * chevron. An id that is absent follows the built-in default. */
  header_pins?: Record<string, boolean>;
  /** The header's Mobile setup guide has been opened once; from then on the
   * dimmed phone icon folds like any readout (`lib/headerPins`). */
  mobile_setup_seen?: boolean;
  /** Top-bar item ids in the order the user dragged them (`lib/headerPins`).
   * An id that is absent keeps its built-in place after the listed ones. */
  header_order?: string[];
  /** Project ids kept off the "All projects" strip (`lib/projects/barHidden`).
   *  Still open, still in their boxes' slices and in search. */
  bar_hidden_projects?: string[];
  /** Box ids whose members are kept off the "All projects" strip. */
  bar_hidden_boxes?: string[];
  /** Hide mode: the "All projects" strip shows only the project in scope
   *  (`lib/projects/barHidden`). Absent = off. */
  bar_solo?: boolean;
  /** Default printer per network, keyed by `networkKey()` in
   *  `lib/window/printerNetworkDefaults`. Joining a keyed network makes that
   *  printer the user's default. Unset/empty → nothing is ever switched. */
  printer_network_defaults?: Record<string, { printer: string; label: string }>;
  /** The default (first) host of Settings → Git Hosting, kept for older
   *  builds; the list itself is `git_hosts`, edited through `lib/gitHosts`.
   *  Tokens never reach the renderer. */
  git_profile_url?: string;
  git_hosts?: string[];
  color_scheme?: string;
  /** UI language for Tabtivity's interface. Unset/unknown falls back to English.
   *  Applied live via `lib/i18n` (`applyLanguage`); the backend round-trips it. */
  language?: "en" | "de" | "es" | "fr" | "it";
  /** App-wide clock: `true` = 24-hour, `false` = 12-hour AM/PM. **Unset is not
   *  `false`** — it means "not chosen", and the clock then follows the OS's
   *  12/24-hour setting (`lib/osClock`), or `language` when the OS has no
   *  opinion. Read through `lib/timeFormat`'s `useUse24h()`, never off
   *  `settings` directly, or the default is what gets missed. */
  time_format_24h?: boolean;
  /** The MAIN window's UI zoom factor (helps on high-DPI/4K monitors). `1` (or
   *  unset) is 100% — the default look; applied as the webview's native zoom.
   *  Clamped to [0.5, 3]. Zoom is **per window**: a detached popout persists its
   *  own zoom on its layout entry (see `DetachedGroup.zoom`), not here. */
  ui_zoom?: number;
  /** Custom accent color (`#rrggbb`) overriding the active theme's `--accent`
   *  across every theme; unset = the theme's own. Applied as inline root CSS
   *  vars by `stores/settings.applyAccent` — the hover/active/pill tokens all
   *  derive from `--accent`, so one override recolors them together. */
  ui_accent?: string;
  /** Corner style override: `"square"` or `"rounded"`; unset = the active
   *  theme's own radius tokens. Applied by `stores/settings.applyCorners`. */
  ui_corners?: CornerStyle;
  /** The interface (`docs/context/lantern_ui.md`): unset or `"classic"` = the
   *  Classic UI, `"lantern"` = Lantern. Applied as `data-ui` on `<html>` by
   *  `stores/settings.applyUiStyle`; read in components through `useUiStyle()`. */
  ui_style?: UiStyle;
  /** Lantern's "Calm motion" switch; unset = off. `useLanternCalm()` folds in
   *  `prefers-reduced-motion` and the CPU paint path as well. */
  lantern_calm?: boolean;
  /** Custom mouse-cursor pack (`lib/theme/cursorPacks`); unset = the system cursors.
   *  Applied by `stores/settings.applyCursor`, which draws the art from the
   *  LIVE theme — so the pointer follows the theme, the custom accent and the
   *  Theme Customizer's token overrides rather than being a fixed asset.
   *  Round-trips through the backend's `extra` catch-all — no Rust field
   *  needed, like `ui_theme_vars`.
   *
   *  `null`, not `undefined`, is how the pack is switched back OFF: a patch
   *  crosses the IPC as JSON, which drops an `undefined` property outright, so
   *  the key would simply not be in the patch and the stored pack would stand
   *  (`ollama_models_path` clears itself the same way). */
  ui_cursor?: CursorPack | null;
  /** Per-token color overrides from the Theme Customizer, keyed by CSS custom
   *  property (`{"--bg-panel": "#101820"}`). Only the `lib/theme/themeTokens` catalog
   *  names, holding `#rrggbb`/`#rrggbbaa`, are honoured — see
   *  `stores/settings.normalizeThemeVars`, which is what stands between a
   *  hand-edited settings.json and an arbitrary inline-CSS write. Cross-theme
   *  like `ui_accent`, and applied after it, so a hand-picked `--accent-hover`
   *  beats the one derived from the accent. Round-trips through the backend's
   *  `extra` catch-all — no Rust field needed. */
  ui_theme_vars?: Record<string, string>;
  /** Saved looks from the Theme Customizer: the whole appearance — base theme,
   *  accent, per-token overrides and corner style — under a name, so a palette
   *  you built can be put away and brought back instead of being the one thing
   *  the app can hold at a time. Validated on read the way `ui_theme_vars` is
   *  (`stores/settings.normalizeThemePresets`), since a stored preset reaches
   *  the root style the moment it is loaded. Round-trips through the backend's
   *  `extra` catch-all — no Rust field needed. */
  ui_theme_presets?: ThemePreset[];
  /** Calendar: first column of the week — `0` = Sunday, `1` = Monday (default). */
  calendar_week_start?: 0 | 1;
  /** Calendar: the view a fresh calendar tab opens on. Default `"month"`. */
  calendar_default_view?: CalendarViewKind;
  /** **Retired** — the calendar-only 24-hour switch, superseded by the app-wide
   *  `time_format_24h`. Nothing writes it; `lib/timeFormat.ts` reads it once as
   *  a fallback so a user who had set it keeps that clock everywhere. */
  calendar_time_format_24h?: boolean;
  /** Calendar: first/last hour the day and week grids scroll to. Default 8/20. */
  calendar_day_start_hour?: number;
  calendar_day_end_hour?: number;
  /** Calendar: minutes-before reminder pre-filled on a new event. `0` = none. */
  calendar_default_reminder_minutes?: number;
  /** Calendar: put a 📅 button in the header that opens the calendar overlay,
   *  badged with the events left today. Default true (absent → shown). The twin of the header's
   *  mail button, with no experimental gate above it — the calendar is a shipped
   *  feature and reads nothing off the network. */
  calendar_global_app?: boolean;
  /** To-do board: put a ☑ button in the header that opens the global todo board
   *  overlay, badged with what is due today. Default true (absent → shown).
   *
   *  A plain setting rather than an experimental flag, for `calendar_global_app`'s
   *  reasons: the board reads one already-shipped local file (`calendar.json` —
   *  its cards *are* the calendar's tasks) and reaches no network. Its one
   *  network-adjacent half, the urgent-mail rail, is already gated by
   *  `mail_client`, so a second experimental flag would gate the same thing twice
   *  — and an experimental flag used to mean "on in debug", which would have put
   *  a third header button in every developer's window unasked. */
  todo_board?: boolean;
  /** Root console: whether Tabtivity serves its own MCP tools to root agents
   *  (`services::root_mcp`). **Default true** — absent means on. Off hands new
   *  root agents no endpoint and refuses the ones already holding the token. */
  root_mcp?: boolean;
  schedule_mcp?: boolean;
  /** Agent-requested pushes (`services::git_push_mcp`). Absent means off. */
  git_push_mcp?: boolean;
  /** The read-only "Ask Tabtivity" help MCP (`tabtivity-help`) in local agent tabs.
   *  **Default true** — absent means on. Switched in the intro wizard. */
  help_mcp?: boolean;
  /** Self-only cockpit tools for eligible local agent tabs. Absent = on. */
  cockpit_mcp?: boolean;
  /** The markup questions MCP (`services::markup_mcp`, `markup_ask`) in local
   *  project-agent tabs. **Default true** — absent means on. */
  markup_mcp?: boolean;
  /** The print requests MCP (`services::print_mcp`, `print_request`) in local
   *  project-agent tabs; every print waits for the user's Approve.
   *  **Default true** — absent means on. */
  print_mcp?: boolean;
  /** Tab messaging (`services::tabs_mcp`, `tabs_list`/`tabs_send`/`tabs_inbox`)
   *  between the local agent tabs of one project. **Default true** — absent
   *  means on. */
  tabs_mcp?: boolean;
  root_mcp_review?: "all" | "destructive" | "off";
  /** Root console: serve the MCP tools to local-model tabs only. Absent means
   *  off. On, cloud agent CLIs get no endpoint and running ones are refused. */
  root_mcp_local_only?: boolean;
  /** Root console: serve the MCP endpoint's mail tools. Absent means **off** —
   *  switched on separately from `root_mcp`, and above every per-account
   *  `agent_access`. */
  root_mcp_mail?: boolean;
  /** Root console: keep the mail tools to local-model tabs. Absent means off.
   *  On, cloud agent CLIs are neither listed nor served a mail tool and a
   *  contained reader is refused; the rest of the tools are untouched. */
  root_mcp_mail_local_only?: boolean;
  /** Root console: a local-model tab may read the mails shared with agents —
   *  marked messages only, and only while Ollama is loopback. Absent means off. */
  root_mcp_mail_local_read?: boolean;
  /** Side panel: the **Alerts** group in the file viewer — urgent mail, the
   *  calendar entries about to start, and the to-do cards whose due date is here
   *  or past, merged into one time-ordered strip. **Default true.**
   *
   *  A plain setting rather than an experimental flag, for `todo_board`'s
   *  reasons: everything it shows is already on screen somewhere else, it reads
   *  the two stores that already own that data (`calendar.json`'s events and
   *  tasks, the local mail priority index) and it opens no socket of its own.
   *
   *  **This flag IS the group's visibility**, not a preference sitting above a
   *  separate shown/hidden state, and that is what makes the default safe to
   *  invert: the toolbar's 🔔 writes this key, so closing the group persists and
   *  survives a relaunch instead of coming back at the next remount — and this
   *  viewer is mounted many times over at once (the side panel, every Files
   *  tab, every subwindow's docked column, every popout), so a per-surface flag
   *  would have to be dismissed once per surface. The button is deliberately
   *  rendered whether or not the group is on: it is the way back, and gating it
   *  on the same key would make the × a one-way door.
   *
   *  Turning it off is therefore a real off — `useAlertsFeed` returns before
   *  every read, arms no timer and collapses its store selectors to frozen
   *  empties, so a hidden group costs nothing at all.
   *
   *  The mail half is additionally gated by the existing `mail_client`
   *  experimental flag, checked *before* the read (opening the mail store
   *  creates the mail database — the rule `TodoMailRail` already follows). With
   *  mail off the group is not withdrawn: it still shows calendar entries and
   *  to-dos, which are the two sources that cost nothing but a local file. */
  files_alerts?: boolean;
  /** Alerts group: how many days ahead an event/task may be to still show.
   *  Default 7 (`lib/alerts`' `DEFAULT_LOOKAHEAD_DAYS`). A short window is what
   *  keeps the strip an alert rather than an agenda. */
  files_alerts_days?: number;
  /** Alerts group: per-source opt-outs. **All default on when the group is on** —
   *  an absent key means "show it", so an existing settings file never has to be
   *  migrated to see a source, and turning the master switch on gives the
   *  complete picture rather than an empty strip that has to be configured. */
  files_alerts_sources?: { mail?: boolean; events?: boolean; tasks?: boolean };
  /** Alerts group: the `AlertItem.id`s the user muted from a row's 🔕 (newest
   *  last, bounded by `lib/alerts`' `MAX_MUTED_ALERTS`). Here rather than in the
   *  component because the file viewer is mounted many times over at once — a
   *  per-surface mute would have to be repeated once per surface — and because a
   *  mute that came back at the next launch would be a control that doesn't
   *  work. It hides a row and nothing else: the mail stays marked, the card
   *  stays due, and the group's reveal (🔕 N) is how a mute is taken back. */
  files_alerts_muted?: string[];
  /** Mail: the experimental gate for the embedded mail client. Read through
   *  `lib/experimental` — unset is off, but on a profile not yet marked
   *  `experimental_explicit` it still follows Debug mode.
   *
   *  The ONE mail switch. It turns on the header's ✉ button and the overlay
   *  behind it, which since the mail tab was retired is the whole client; the old
   *  `mail_global_app` sub-toggle is gone, because a switch that hides the only
   *  surface while leaving the feature "on" has nothing to mean. */
  mail_client?: boolean;
  /** Mail: the account the mail overlay opens on. Falls back to the first. */
  mail_default_account?: string;
  /** Mail: minutes between automatic checks. **Unset/0 = never**, which is the
   *  default and the reason the store's "nothing connects on its own" rule still
   *  holds: only an explicit opt-in here starts a timer, and only while the
   *  header's mail button is on (`MailIndicator` owns it). */
  mail_check_interval_min?: number;
  /** Mail: load remote images without asking. **Default false, and it should
   *  stay that way** — loading them tells the sender the message was opened. */
  mail_show_remote_images?: boolean;
  /** Mail: raise an OS notification for new inbox mail. Default true. */
  mail_notify_new?: boolean;
  /** Browser: the experimental gate for the in-app browser (#61). Read through
   *  `lib/experimental` — unset is off, but on a profile not yet marked
   *  `experimental_explicit` it still follows Debug mode. */
  web_browser?: boolean;
  /** Browser: where a fresh browser tab opens. **Empty/unset is the built-in
   *  start page, not a remote request** — a home page that fires on every new
   *  tab is an outbound request nobody asked for. */
  browser_home_url?: string;
  /** Browser: non-URL address-bar text becomes this, with `%s` replaced by the
   *  percent-encoded text. Clearable — with no template, text that is not a URL
   *  is refused rather than sent to a third party. */
  browser_search_template?: string;
  /** Browser: where clicked links open (#33). Default `"external"`, chosen
   *  deliberately — the user's real browser has their logins, their extensions
   *  and their password manager, and an experimental in-app engine should not
   *  silently start receiving their links. See `lib/linkTarget`. */
  browser_link_target?: LinkOpenTarget;
  /** Browser: a restored tab loads its page at launch instead of showing the
   *  resume card. **Default false** — restoring N tabs would otherwise be N
   *  automatic outbound requests before the user has looked at the screen. */
  browser_restore_navigate?: boolean;
  /** Browser: whether the hardened **live-page window** may be opened at all.
   *
   *  **Default false, and off in debug mode too** — deliberately not read through
   *  `useExperimental`, whose unmarked-profile rule follows Debug mode.
   *  Reader mode needs no such switch: it runs no JavaScript and its bytes are
   *  sanitized in Rust. A live page runs the real web page, and two of its holes
   *  cannot be closed from app code — it can reach a service on this machine via
   *  any hostname that resolves to loopback, and `ws://` reaches one regardless
   *  because a WebSocket is not a navigation and has no CORS. The backend refuses
   *  `browser_open_live` without this, so the hidden control is the courtesy and
   *  not the boundary. */
  browser_live_pages?: boolean;
  /** The agent Tabtivity picks on its own when a feature needs exactly one and the
   *  user hasn't chosen per-instance — an agent id/cmd from `AGENT_ITEMS`
   *  (`"claude"`, `"codex"`, …). Set from the 🧠 menu's Agents section; every
   *  reader falls back to `"claude"` when unset. */
  default_agent_cmd?: string;
  /** Desktop PDF viewer Mark up prompts (`docs/done/pdf_markup_rounds_plan.md` §2.8):
   *  the Submit's instruction and the **Make these changes** follow-up;
   *  unset/blank = the defaults. */
  pdf_markup_instruction?: string;
  pdf_markup_apply?: string;
  /** How often a Submit lets the agent stop to ask about the marks, 0 (about
   *  every mark) … 4 (never); unset = the default stop (`DEFAULT_PDF_MARKUP_ASK`). */
  pdf_markup_ask?: number;
  /** A marked PDF that changes on disk loads under the marks on its own;
   *  unset = on, `false` waits for **Reload PDF**. */
  pdf_markup_auto_reload?: boolean;
  /** Subagent mode: each Submit asks the tab's agent to hand the round to a
   *  new subagent (`markupForSubagent`); unset = off. */
  pdf_markup_subagents?: boolean;
  /** **Apply marks directly** (`docs/done/pdf_markup_direct_apply_plan.md`): a
   *  Submit asks for an `apply` round backed by an undo snapshot; unset = on,
   *  `false` = the agent lists the changes first (**Make these changes**). */
  pdf_markup_direct?: boolean;
  /** Built-in agent registry ids shown without searching in the compact Agents
   *  group of the + tab menu. Set by the 🧠 menu's “+ tab” chips; a CLI installed
   *  while the app runs joins it (`noteInstalledAgents`). Unset keeps the familiar
   *  Claude/Codex/Gemini quick picks; an empty array is a deliberate choice to
   *  show agents only after searching. */
  compact_tab_agents?: string[];
  /** Built-in agent registry ids the root console's + menus offer, set by the
   *  🧠 menu's "Root" chips. Opt-in: unset or empty offers none there (root
   *  agents get the root MCP tools). */
  root_agents?: string[];
  /** Agent CLI binaries given the root MCP tools in the root console, set by
   *  the 🧠 menu's "MCP" chips (Root = may run there, MCP = runs there with the
   *  tools). Unset falls back to `root_agents`. Read at spawn by the backend. */
  root_mcp_agents?: string[];
  /** Local (Ollama) model names switched OFF for the root console by the 🧠
   *  menu's "Root" chips. Opt-out: unset means every model is offered there. */
  root_excluded_models?: string[];
  /** Local (Ollama) model names given the root MCP tools by the 🧠 menu's
   *  "MCP" chips. Opt-in: other local-model tabs get no MCP tools. Read at
   *  spawn by the backend (`services::root_mcp`). */
  ollama_mcp_models?: string[];
  /** Prefix chips per agent command for the side panel's agent composer; unset
   *  falls back to `lib/agents/agentPrefaces`' defaults, `[]` means none. */
  agent_preface_commands?: Record<string, string[]>;
  /** Model names per agent command, typed as that CLI's own `/model <name>`. */
  agent_models?: Record<string, string[]>;
  /** Native startup choices per CLI binary, applied to new agent sessions. */
  agent_launch_defaults?: Record<string, { model?: string; effort?: string }>;
  /** The agent a prompt-chart draft aimed at "New agent tab" launches (the
   *  bare command, `"claude"`); unset falls back to `default_agent_cmd`. Set
   *  from the chart's own toolbar. Rides in the backend's `extra` catch-all. */
  prompt_chart_agent?: string;
  /** The model that new tab is told to use, typed as the agent's own `/model`
   *  ahead of the prompt; unset or empty leaves the agent's default. */
  prompt_chart_model?: string;
  /** User-defined custom agents offered in the add-tab menu's Agents group,
   *  added/removed from the "＋ Add agent…" dialog. Round-trips through the
   *  backend settings `extra` catch-all — no Rust field needed. See CustomAgent. */
  custom_agents?: CustomAgent[];
  /** Built-in agent ids (the `cmd` in `AGENT_ITEMS`, e.g. `"codex"`) the user has
   *  turned off in "Manage Agents" despite being installed — hidden from every
   *  tab-choice menu (add-tab Agents group, Local Model drivers) without
   *  uninstalling the CLI. Round-trips through the backend settings `extra`
   *  catch-all — no Rust field needed. Unset/empty = nothing hidden. */
  disabled_agents?: string[];
  /** Agent CLI registry ids that get their provider's stored API key at spawn
   *  (backend `services::agent_api_keys`), set by Manage CLIs → API keys.
   *  Opt-in: unset or empty hands no key to any CLI. Never a key itself. */
  agent_api_key_clis?: string[];
  /** An older build's monthly limit in US dollars per provider id: kept as
   *  written and shown as a hint only (#2389). */
  agent_api_limits?: Record<string, number>;
  /** Monthly limit in billed tokens per provider id (`anthropic`, `gemini`)
   *  for the stored API keys (backend `services::api_usage`), enforced by the
   *  API proxy. Saving a key requires one. */
  agent_api_token_limits?: Record<string, number>;
  /** Custom OpenAI-compatible endpoints for OpenCode (`custom-<slot>` in
   *  `agent_api_token_limits`), written only by the add/remove/refresh
   *  commands (`agent_api_custom_endpoint_*`): a settings patch cannot change
   *  them. Never a key. */
  agent_api_custom_endpoints?: CustomEndpoint[];
  /** Local-model runtimes besides Ollama (Ollama is implicit, never listed).
   *  Written by `add_local_runtime`/`remove_local_runtime`; read through
   *  `list_local_runtimes`, which validates every entry. An entry may be of a
   *  kind or shape this build does not know: never read it from here. */
  local_runtimes?: LocalRuntimeSetting[];
  /** The order of the Agents group's rows, which is the order Ctrl+1–9 number
   *  them: row keys (a built-in's command, `"claude"`; a custom agent's
   *  `"custom:<id>"`). Set by Manage CLIs' ↑/↓. Unset = the default agent
   *  first, then menu order (`agentShortcutSlots`); keys it lacks follow the
   *  ones it names. Round-trips through the backend settings `extra`. */
  agent_order?: string[];
  /** New agent tabs take the name of their first prompt (`lib/agents/autoTabName`).
   *  Unset = on; only an explicit `false` turns it off. Round-trips through the
   *  backend settings `extra`. */
  agent_tab_auto_name?: boolean;
  /** The scheduled agent warm-up (Manage CLIs → Scheduled warm-up): at each
   *  configured local time, one short message is sent to that agent (in its
   *  one-shot print mode), so its usage window starts *then* rather than
   *  whenever the first real prompt happens to be typed. A global time list with per-agent
   *  participation and per-agent overrides; read through `lib/agents/agentCron.ts`,
   *  which is also where the semantics of every field live. Round-trips through
   *  the backend settings `extra` catch-all — no Rust field needed, since
   *  nothing in the backend reads it. Unset = nothing scheduled. */
  agent_cron?: AgentCron;
  /** The default local (Ollama) model. Used by any task without its own
   *  per-task assignment in `ollama_roles`, and as the legacy "active model".
   *  Chosen in the 🧠 menu (click a loaded model's name). Unset = none. */
  ollama_model?: string;
  /** Where the Ollama server is, when it is not the default `127.0.0.1:11434` —
   *  a different port (a container publishing 11435, a second server) or, with
   *  {@link ollama_allow_remote_host}, another machine. Accepts `host:port`, a
   *  bare `host`, a bare `:port` or port, and an `http://` prefix; `https://` is
   *  **refused**, because the backend transport is plaintext HTTP/1.0 over a raw
   *  socket and downgrading a URL written as TLS would put prompts in the clear.
   *  There is no UI for it yet — it is edited in `settings.json` (group S #201a,
   *  which made it do something; it was declared and read by nothing for years).
   *  Unset = the default. */
  ollama_host?: string;
  /** Permit {@link ollama_host} to name a machine that is not this one.
   *  **Default false**, and separate from the host itself because the two are
   *  different decisions: another *port* is still local inference, another
   *  *host* means every prompt and every file an agent reads leaves this
   *  machine — the opposite of what the local-model feature is for. Judged on
   *  the literal that was typed, never on what it resolves to. */
  ollama_allow_remote_host?: boolean;
  /** The uid of the account that runs the loopback Ollama, when it is not
   *  this account, root or a system account (those pass already). Set it in
   *  settings.json; a listener owned by anyone else is refused. Linux only. */
  ollama_listener_uid?: number;
  /** Where Ollama saves the models it downloads — its `OLLAMA_MODELS`
   *  directory. Unset/empty means Ollama's own default (`~/.ollama/models`, or a
   *  system-service dir when one holds models). It reaches only a server Tabtivity
   *  starts itself; a systemd-managed one is pointed at the same folder by the
   *  Settings panel's one-click drop-in (`ollama_models_dir_plan`). */
  ollama_models_path?: string | null;
  /** Context window (tokens) for a server Tabtivity starts, as
   *  `OLLAMA_CONTEXT_LENGTH`; `null` = automatic. Restart Ollama applies it. */
  ollama_context_length?: number | null;
  /** How long Ollama keeps a model loaded after its last request, as
   *  `OLLAMA_KEEP_ALIVE`: `"30m"`, `"1h"` or `"-1"` (until unloaded); `null` =
   *  Ollama's 5 minutes. A server Tabtivity starts gets it; a systemd service
   *  through the drop-in `ollama_keep_alive_plan` offers. */
  ollama_keep_alive?: string | null;
  /** How Ollama stores context and cached prompts, as `OLLAMA_KV_CACHE_TYPE`
   *  (with flash attention): `"q8_0"` or `"q4_0"`; `null` = Ollama's f16.
   *  Applied like `ollama_keep_alive` (`ollama_kv_cache_plan`). */
  ollama_kv_cache_type?: string | null;
  /** Per-task local-model assignments (🧠 menu role chips). Maps a task key —
   *  `"autocomplete"`, `"autocomplete_prose"`, `"tabs"` or `"mail"` —
   *  to the model name that should serve it (`autocomplete_prose` covers plain
   *  text, Markdown and TeX, and falls back to `autocomplete`), so several loaded models can run different jobs in parallel.
   *  A task absent here falls back to `ollama_model`, then to any loaded model.
   *  `"mail"` is written by the chip and **read by nothing yet**: the mail task it
   *  names (importance scoring, summaries) is not built. It is offered ahead of
   *  its consumer because the choice is the user's — which model may see their
   *  mail — and is the kind of thing to have answered before the feature runs,
   *  not after; the chip's tooltip says nothing reads it so far. */
  ollama_roles?: Record<string, string>;
  /** Whether the Suggestions model also completes a prompt while it is being
   *  typed (`lib/agents/nextPrompt`, backend `agent_next_prompt` `complete`).
   *  Unset is on; `false` leaves the turn-end suggestion alone. */
  prompt_autocomplete?: boolean;
  /** Missing provider retains Ollama; prose keeps its existing Ollama role. */
  code_completion_provider?: "ollama" | "copilot";
  /** The automatic autocomplete trigger's idle delay per provider, in ms; one
   *  of 100/200/400/600/1200. Missing or another value: the default (200 for
   *  both). Machine-wide, every tab of that provider. */
  autocomplete_delay_ms?: { ollama?: number; copilot?: number };
  /** Experimental entry point; this alone never authorizes cloud context. */
  copilot_completion?: boolean;
  /** Keep the Copilot language server's GitHub token in the OS keychain (one
   *  entry per app account) so a restart signs in by itself. Off by default;
   *  sign-out or switching it off deletes the entry. */
  copilot_stay_signed_in?: boolean;
  /** Tabtivity-owned consent, bound to both project id and canonical directory. */
  completion_project_policies?: Record<string, {
    directory: string;
    /** Backend-owned SSH endpoint/root identity; absent for local consent. */
    remote?: string;
    copilot: boolean;
    local_only: boolean;
    /** Copilot also serves the project's text files (Markdown, LaTeX, plain text). */
    copilot_text?: boolean;
    [key: string]: unknown;
  }>;
  /** Hunspell dictionary code (e.g. `en_US`) for the editors' dictionary spell
   *  check. Unset means the default — an installed English variant when there
   *  is one. Machine-wide (the language you write in is not per project);
   *  per-type enablement is `ViewerPref.spell_check`. */
  spell_language?: string;
  /** The **Mail AI (local)** global master switch (Group Q, #203–#208) —
   *  "Allow Mail AI features", **default off**. The per-feature toggles now live
   *  **per account** (`MailAiPrefs` in `types/mail`); this one global flag gates
   *  them all. The AI path is loopback-only and stricter than
   *  {@link ollama_allow_remote_host}: nothing about a message ever leaves this
   *  machine. Read in the backend sync (it gates per-account autoclassify) and in
   *  the UI via `lib/mail`'s `mailAiResolvable`. */
  mail_ai_allow?: boolean;
  /** Local models to load into memory when Tabtivity starts (🧠 menu "on start"
   *  chip / Ollama settings). Loading is what makes a model *usable* without a
   *  manual step, so a feature that wants one waiting — mail-importance scoring,
   *  autocomplete — finds it warm at launch. Sequential, in list order. Unset or
   *  empty = nothing is started. Round-trips through the backend's `extra`
   *  catch-all — no Rust field needed. */
  ollama_autoload_models?: string[];
  /** Whether {@link ollama_autoload_models} is honoured while Energy Saver is
   *  active. **Default false**: a resident model holds GPU/CPU memory and Ollama
   *  keeps it warm, which is exactly what Energy Saver exists to stop. When it
   *  suppresses a load the 🧠 menu says so and offers to load it anyway, rather
   *  than leaving the models silently absent. Round-trips through `extra`. */
  ollama_autoload_in_energy_saver?: boolean;
  /** Python Run/Debug arguments (#py), the raw `sys.argv` string typed into the
   *  Run button's right-click popover, keyed by the file's absolute path. Kept
   *  per file (not per tab) so every viewer of the same script shares one set of
   *  args, and here (global settings) so they survive closing the viewer and an
   *  Tabtivity restart. Round-trips through the backend's `extra` catch-all — no Rust
   *  field needed. An entry set to "" means "cleared" and is pruned. */
  python_run_args?: Record<string, string>;
  /** Cached "is this a runnable script" verdicts for `.py` files (#py), keyed by
   *  absolute path — what gates the file tree's ▶ Run button. Each entry carries
   *  the `(size, mtime)` it was computed from, so an edited file is re-read and an
   *  untouched one never is, across viewer reopens and restarts alike. Persisted
   *  here precisely because the check needs the file's *content*: on a remote
   *  listing that is an SFTP round trip per file, which is why it used to be
   *  skipped there (and ▶ wrongly shown on every `.py`). Bounded and pruned by
   *  `lib/terminal/pythonMainCache`. Round-trips through the backend's `extra` catch-all —
   *  no Rust field needed. */
  python_main_scripts?: Record<string, PyMainVerdict>;
  run_scripts_in_background?: boolean;
  /** Show the untested pills throughout the desktop UI. Defaults to off. */
  show_untested_tags?: boolean;
  /** Header resource-monitor row toggles. Each defaults ON (undefined → shown).
   *  Independent of `debug`; the pill is available in every build. */
  show_cpu_usage?: boolean;
  show_ram_usage?: boolean;
  show_gpu_usage?: boolean;
  /** Header clock: show seconds. Off by default (hh:mm only). */
  show_clock_seconds?: boolean;
  /** Settings → Voice (`lib/voice/desktopVoice`): the whisper model to
   *  dictate with (unset: `small`), the speech language (`auto` / unset: the
   *  UI language; `detect`: whisper guesses), headset mode (talking over the
   *  voice interrupts it) and the hands-free pause in ms. Renderer-side only;
   *  the backend round-trips them through its catch-all. `voice_rate` is the
   *  read-aloud speed (a multiplier, unset: 1); `voice_read_aloud` and
   *  `voice_hands_free_on` are the Chat chips' state — read answers aloud,
   *  and the hands-free loop, which needs the experimental flag below too.
   *  `voice_gpu`: whether speech may use the GPU (unset: yes);
   *  `voice_natural`: read aloud with an installed natural (Piper) voice
   *  rather than the OS voice (unset: yes). */
  voice_model?: string;
  voice_lang?: string;
  /** The candidate languages `detect` picks among: app language codes, 1 to 5
   *  (unset: the UI language and English). */
  voice_detect_langs?: string[];
  voice_gpu?: boolean;
  voice_headset?: boolean;
  voice_pause_ms?: number;
  voice_rate?: number;
  voice_natural?: boolean;
  voice_read_aloud?: boolean;
  voice_hands_free_on?: boolean;
  /** EXPERIMENTAL: the Chat's hands-free loop (`ReaderVoice`). */
  voice_hands_free?: boolean;
  /** EXPERIMENTAL: per-turn checkpoints of an agent tab's folder (`lib/agents/checkpoints`). */
  turn_checkpoints?: boolean;
  /** EXPERIMENTAL: Claude's trace spans as a second, separate token source in the
   *  recap (`services::claude_otel`, `docs/claude_otel_tokens_plan.md`). */
  claude_otel_tokens?: boolean;
  /** EXPERIMENTAL: the local-model runtimes besides Ollama (llama.cpp, LM Studio,
   *  Lemonade, oMLX, OpenAI-compatible, vLLM on a machine). Off hides every way in
   *  (`lib/agents/otherRuntimes`); saved runtimes and tabs open on one stay. */
  other_runtimes?: boolean;
  /** When true (the default), Claude agent tabs are spawned with `--remote-control`
   *  so the running session can be monitored/steered from the Claude app/web. Only
   *  Claude supports this flag; other agents ignore the setting. */
  agent_remote_control?: boolean;
  /** Round-trip only: the fence used to be switchable. It is the only mode
   *  now (`services::agent_fence`); the backend never reads this. */
  agent_fence?: boolean;
  /** Extra host toolchain/config paths exposed read-only inside the fence.
   * Unset uses the backend defaults; an explicit empty list exposes none. */
  agent_fence_paths?: string[];
  /** Opt-in access to Cargo registry credential files in exposed toolchains. */
  agent_fence_cargo_credentials?: boolean;
  /** Accepted once: agents on a platform with no fence (Windows) run with the
   *  user's full rights. Backend-enforced (`agent_fence::platform_accepted`). */
  agent_fence_platform_accepted?: boolean;
  /** The AI switch (edge rail ⏻, `lib/aiSwitch.ts`): `true` stops every new
   *  AI use machine-wide. Backend-enforced (`services::ai_switch`). */
  ai_off?: boolean;
  /** With `ai_off`: the instant (Unix ms) AI is on again by itself; unset or
   *  `null` means off until switched back on. */
  ai_off_until?: number | null;
  /** The privacy curtain (`lib/window/privacyCurtain`): while a PDF or deck is
   *  presented, cover the other app windows. Unset → on. */
  privacy_curtain_on_present?: boolean;
  /** A fenced root-console agent sees every project, box folder and remote
   *  mirror read-only (default off: a widening). The mail `attach` argument
   *  needs it; recorded per root tab at spawn. */
  root_fence_projects_readable?: boolean;
  /** When true (the default), the usage recap opens by itself on the first launch
   *  of each day. Turning it off stops the popup, not the counting — the recap
   *  stays reachable from Settings. */
  daily_stats_recap?: boolean;
  /** When true (the default; absent = on), the app looks up the CLIs' and Ollama's
   *  newest releases once a day by itself. Off: only a click in Manage CLIs or the
   *  Ollama row asks. Read by the backend at every tick (Manage CLIs). */
  daily_release_check?: boolean;
  /** Remote Claude tabs are sent the saved long-lived token too (absent = on);
   *  the host uses it only without its own login (`services::claude_token`). */
  claude_token_remote?: boolean;
  /** UTC date ("YYYY-MM-DD") the recap was last auto-shown, so it opens once a day
   *  rather than once per window. Written by the recap host. */
  daily_stats_last_shown?: string;
  /** EXPERIMENTAL, default OFF. Gives a Python file in the code viewer its Run/Debug
   *  buttons and the breakpoint gutter (#87). Off by default because Run *executes
   *  the file* — one click away from an editor — so it is opt-in. Go-to-definition
   *  is not gated: it reads, it never runs anything. */
  python_run_debug?: boolean;
  /** EXPERIMENTAL, default OFF. The native presenter ("deck",
   *  `docs/deck_presenter_plan.md`): editable object layers over a base PDF, kept
   *  in a `*.tabdeck.json` sidecar, plus the animate mode and the fullscreen
   *  presenter. Gated because it is the largest single viewer surface in the app
   *  and still moving — it registers a viewer, a file type, and a fullscreen mode. */
  deck_presenter?: boolean;
  /** EXPERIMENTAL, default OFF. Paint terminals with xterm's WebGL renderer (GPU
   *  glyph atlas — the tier VS Code ships) instead of its DOM renderer. Opt-in
   *  because it rides the GPU/driver path the DMABUF re-test failed on for this
   *  class of machine (flicker, missing content, renderer crash —
   *  `docs/typing_latency_plan.md` Step 4); a terminal whose WebGL fails, at load
   *  or via runtime context loss, demotes itself back to the DOM renderer. */
  terminal_webgl?: boolean;
  /** EXPERIMENTAL, default OFF, Linux only. Start WebKitGTK with its DMA-BUF
   *  (GPU) renderer on; read by the backend once at launch, so it applies after
   *  a restart (`docs/done/gpu_compositing_plan.md`). Like `terminal_webgl`, never
   *  carried by Debug mode. */
  gpu_compositing?: boolean;
  /** When a renderer crash on the GPU path turned `gpu_compositing` off (ISO
   *  time, written by the backend). `GpuFallbackHost` asks once whether to turn
   *  it back on; either answer clears it (`null`). */
  gpu_compositing_fallback?: string | null;
  /** EXPERIMENTAL, default OFF. The markdown relationship graph: adds a "Graph"
   *  mode to the markdown viewer that crawls the viewed document's local-file
   *  links (markdown targets recursively, everything else as a leaf) and renders
   *  them as a clickable navigation map. Purely a frontend gate — the crawl rides
   *  the same confined `read_file_text` every viewer read uses. */
  md_graph?: boolean;
  /** EXPERIMENTAL, default OFF. Project-wide per-file remarks in REMARKS.md. */
  project_remarks?: boolean;
  /** EXPERIMENTAL, default OFF. The chat assistant: chats in a scope of its
   *  own that can search and read the web and see nothing else
   *  (`docs/done/assistant_plan.md`). The backend reads the same flag
   *  (`Settings::assistant_enabled`) and refuses its commands, the spawn and
   *  the web lane while it is off. */
  assistant?: boolean;
  /** The assistant's options. Not `assistant`: that key is the flag's, and
   *  `EXPERIMENTAL_FLAGS` are the `boolean | undefined` keys of `Settings`. */
  assistant_settings?: AssistantSettings;
  /** Marker (tab cost plan step 3): this profile's experimental flags are
   *  explicit, so an unset one is off whatever `debug` says. Written once by
   *  `migrateExperimentalOnce` (`lib/experimental`), together with an explicit
   *  `true` for every flag Debug mode used to carry; absent means the profile
   *  still follows the old rule (unset → `debug`). */
  experimental_explicit?: boolean;
  /** Persistent LOCAL (tmux) sessions (TODO #85): when true (the default on Unix),
   *  a local project's shell/script tabs run inside a tmux session on the machine,
   *  so a long run keeps going if Tabtivity crashes and the tab reattaches on restart.
   *  `undefined`/`true` = on; `false` = off. On Windows it applies only with
   *  `windows_session_host` on (agent tabs then run in the session host). */
  persist_local_sessions?: boolean;
  /** EXPERIMENTAL, default OFF, Windows only. Local agent tabs run in the native
   *  session host (`docs/windows_session_host_plan.md`) so they outlive the
   *  window and a phone can attach; needs `persist_local_sessions` on too. Read
   *  through `lib/terminal/localSessions`. Never carried by Debug mode. */
  windows_session_host?: boolean;
  /** When true (the default), remote SSH/OpenVPN connections are made headlessly
   *  in the background (Tabtivity handles the password transiently). When false, they
   *  are launched as interactive terminal tabs in the Tabtivity root scope, so the
   *  password is typed directly into the live terminal and Tabtivity never handles
   *  it. Default ON (headless) preserves existing behaviour. */
  connections_headless?: boolean;
  /** Hosts marked **careful** — "this machine is shared and policed, keep
   *  Tabtivity's background load off it" — keyed by canonical SSH target
   *  (`lib/remote/machineSync`'s `targetKey`, i.e. `user@host:port`), because one login
   *  node is simultaneously a primary `remote`, a worker and a global machine.
   *  The value is the user's EXPLICIT answer; a target absent from the map is
   *  **careful** — the default for every remote machine — which is why this is a
   *  map and not a list: an explicit `false` ("this one is mine") must be
   *  distinguishable from an unanswered host, or the default would keep
   *  re-enabling itself. See `lib/remote/carefulHost.ts`. */
  careful_hosts?: Record<string, boolean>;
  /** Machines tagged **HPC** — a shared cluster login node — keyed by the same
   *  SSH target as `careful_hosts`. Ticked on the login form and shown as a badge
   *  on the machine's row in the Machines menu. Where `careful_hosts` governs how
   *  much Tabtivity *looks at*, this governs what it *does*: a tagged host is careful
   *  regardless, and its disk-usage scan, giant-folder census, background sync +
   *  lockstep loops, silent auto-connect and unannounced login-node compute are
   *  all gated behind it. See `lib/remote/hpc/hpcHost.ts`. */
  hpc_hosts?: Record<string, boolean>;
  /** Path of the stored `.ovpn` config brought up automatically **on launch** —
   *  armed from the header's VPN menu, with no project behind it. Unset/null = no
   *  tunnel starts by itself. Only one config can be armed: a tunnel reroutes the
   *  whole machine, so two would fight over the routing. */
  vpn_auto_connect?: string | null;
  /** The `.ovpn` configs the user asked Tabtivity to remember the credentials of.
   *  No secret here — those live in the OS keychain; this is the *intent*, kept
   *  because a locked keychain answers every read like an empty one, so the
   *  toggle and the connect path would otherwise read "nothing saved" over a
   *  perfectly good saved credential (see `lib/keyring.ts`). */
  vpn_saved_configs?: string[];
  /** The `.ovpn` configs with **Keep connected** on (the VPN menu's switch). The
   *  backend reads it at each connect and starts the tunnel with the options that
   *  stop OpenVPN from ending itself on an idle, ping or session timer. Off by
   *  default: it overrides what the VPN's operator asked the client to do. */
  vpn_keep_connected?: string[];
  /** When true, the header's OpenVPN indicator is shown. Default ON (unset →
   *  shown); the first-run `RemoteFeaturesPrompt` or Settings switch it off. */
  vpn_enabled?: boolean;
  /** When true, the header's global-machines indicator is shown. Default ON,
   *  like `vpn_enabled`. */
  machines_enabled?: boolean;
  /** True once the first-run "Using VPN or remote machines?" prompt has been
   *  shown/answered, so it never re-asks automatically. */
  remote_features_prompted?: boolean;
  /** True once the launch-time "Keep running when closed?" question
   *  (`mobile/StayAfterQuitPrompt`) has been shown, so it never re-asks; the
   *  answer itself is the Mobile host's `stay_after_quit`. */
  stay_after_quit_prompted?: boolean;
  /** Energy-saver mode. "off" never throttles; "battery" (the default) throttles
   *  only while running on battery; "always" throttles regardless of power. When
   *  active, Tabtivity pauses the blob auto-spin, collapses idle animations, and
   *  widens always-on UI timers to reduce CPU/battery drain. */
  energy_saver?: "off" | "battery" | "always";
  /** Fast mode: drop the display aids that cost a directory walk, a standing
   *  poll or a per-file read. **Default false.** Read through `lib/agents/fastMode`
   *  (`useFastMode` / `fastModeActive`), which is also where the exact list of
   *  what it withdraws lives — never off this key directly, so the list has one
   *  home and every surface withdraws the same things.
   *
   *  A separate switch from `energy_saver` rather than a fourth value of it:
   *  energy saver widens timers off a *battery reading*, this removes features
   *  off a *standing preference*, and one merged control could not say "plugged
   *  in, still want it lean" — which is the case that asks for this. */
  fast_mode?: boolean;
  /** Sleeping tabs (performance plan §5.3): minutes a hidden viewer tab (a
   *  file viewer, a Files (Project) tab) stays loaded before it is unloaded,
   *  to be reloaded where it was when shown again. Unset → 10; `0` → never.
   *  Read through `sleepTabsAfterMs` (`lib/sleepWhenHidden`). */
  sleep_tabs_after_min?: number;
  /** Stopping idle agent tabs (`docs/done/agent_tab_stop_plan.md`): the most agent
   *  tabs with a running process before the least recently used are stopped
   *  (kept, resumed when shown). Unset → 30; `0` → off. Read through
   *  `stopAgentTabsCap` (`lib/agents/agentTabStop`). */
  stop_agent_tabs_cap?: number;
  /** Minutes an agent tab may sit unused before it is stopped. Unset → 120;
   *  `0` → off. Read through `stopAgentTabsIdleMs`. */
  stop_agent_tabs_idle_min?: number;
  /** Free memory (MiB) under which least recently used agent tabs are
   *  stopped. Unset → 4096; `0` → off. Read through `stopAgentTabsMinFreeBytes`. */
  stop_agent_tabs_min_free_mb?: number;
  /** Lines of history a shell terminal keeps (`docs/done/tab_cost_plan.md` step
   *  2): every `TerminalView` whose kind is not `agent`/`local_agent`. Unset or
   *  invalid → 2,000; clamped to [100, 50,000]. Agent tabs keep a fixed 5,000.
   *  Read through `shellScrollbackRows` (`lib/terminal/scrollback`), applied
   *  live to open terminals. */
  shell_scrollback_rows?: number;
  /** Whether the side panel is open, docked beside the workspace (VS Code's
   *  side bar). Unset → the legacy `side_panel_pinned ?? right_panel_pinned`, so a
   *  user who had pinned the panel finds it open and a hover user finds it closed.
   *  Ignored while {@link Settings.side_panel_auto_hide} is on. */
  side_panel_open?: boolean;
  /** Opt-in: the pre-IDE-toggle behaviour. The panel is an overlay that opens when
   *  the pointer rests on the edge rail and closes on mouse-leave, with no reflow.
   *  Unset → off. */
  side_panel_auto_hide?: boolean;
  /** An agent tab's Reader on Diffs or Data draws its chat in the side panel
   *  (opened over its own view while it does) instead of the one status line
   *  over the docked composer. The switch is a button in that composer's line
   *  (`stores/agents/readerSideChat`). Unset → off. Rides in the backend's
   *  `extra` catch-all. */
  reader_side_chat?: boolean;
  /** The session overview beside a wide agent Chat (`ReaderOverview`). Unset →
   *  on. Rides in the backend's `extra` catch-all. */
  reader_overview?: boolean;
  /** @deprecated Read-only fallback for {@link Settings.side_panel_open}; nothing
   *  writes it any more (it rides in the backend's `extra` catch-all). */
  side_panel_pinned?: boolean;
  /** Width of the side (files/git/search/sessions) panel in px. Set by dragging the
   *  panel's inner border; unset falls back to the default 280px. */
  side_panel_width?: number;
  /** Which edge the side panel docks against. Unset falls back to "right". Flipped
   *  by the ⇄ button in the panel header; round-trips through the settings `extra`
   *  catch-all, so no backend field is needed. */
  side_panel_edge?: "left" | "right";
  /** Which view of the side panel's file viewer (Files / Git / Apps / Agents /
   *  ± / sessions / jobs / remarks) was last chosen in *any* scope. Restored on
   *  launch, and used only for a scope `side_panel_view_by_project` has no entry
   *  for — the panel remounts on both a project switch and a relaunch, and coming
   *  back to Files every time meant a user living in Git or Agents re-picked it
   *  after each one. A view the current project has no button for (a remote-only
   *  or SLURM-only one) falls back to Files for as long as that is true, without
   *  overwriting what is stored. Rides the settings `extra` catch-all like
   *  `side_panel_edge`, so no backend field is needed. */
  side_panel_view?: FilesPanelView;
  /** The same, but per project — keyed by project id, and by scope name for the
   *  root and box scopes, which have no project id. This is what the panel reads
   *  first: living in Git on one project and in Files on another is the normal
   *  case, and a single global view made every switch re-pick. `side_panel_view`
   *  stays as the seed for a scope not in this map (the last view chosen
   *  anywhere), so a fresh project opens where the user was rather than snapping
   *  back to Files. Rides the settings `extra` catch-all, so no backend field is
   *  needed. */
  side_panel_view_by_project?: Record<string, FilesPanelView>;
  /** Pre-rename spellings of the three keys above, from when the panel was fixed to
   *  the right edge and named for it. Read-only fallbacks: settings.json written by
   *  an older build still carries them, and every read below is
   *  `side_panel_* ?? right_panel_*`. Nothing writes them any more, and they ride in
   *  the backend's `extra` catch-all, so an untouched install keeps its width, pin
   *  state and edge across the upgrade. @deprecated use the `side_panel_*` keys. */
  right_panel_pinned?: boolean;
  /** @deprecated use {@link Settings.side_panel_width}. */
  right_panel_width?: number;
  /** @deprecated use {@link Settings.side_panel_edge}. */
  right_panel_side?: "left" | "right";
  /** Minimum subwindow (split pane) width in px a divider drag may shrink to.
   *  Unset falls back to DEFAULT_MIN_SUBWINDOW_PX. */
  min_subwindow_width?: number;
  /** Minimum subwindow (split pane) height in px a divider drag may shrink to.
   *  Unset falls back to DEFAULT_MIN_SUBWINDOW_PX. */
  min_subwindow_height?: number;
  /** When true, closing a subwindow's last tab closes the subwindow too. Default
   *  OFF: the emptied subwindow stays, ready for a new tab. */
  close_subwindow_on_last_tab?: boolean;
  /** When true, in-app editors debounce-save edits automatically (#47). Default OFF. */
  autosave?: boolean;
  /** When true (the default), the text/TeX editors tint recently typed runs with a
   *  sequential new→old colour trail that fades as you keep typing. Default ON;
   *  only an explicit `false` disables it. */
  change_tint?: boolean;
  /** Per-type native-viewer prefs (#48): opt-in local autocomplete (#45). */
  viewer_prefs?: Record<string, ViewerPref>;
  global_apps?: Record<string, GlobalAppEntry>;
  /** User-chosen program per IDE id for "Open in <IDE>" (`IdeMenuItems`);
   *  an absent id means auto-detect. Written by `set_ide_launcher`. */
  ide_launchers?: Record<string, string>;
  /**
   * User overrides for the rebindable navigation chords (Group L / #62), keyed
   * by `ShortcutAction` id (see `src/lib/shortcuts/shortcuts.ts`). Any action absent here
   * falls back to its built-in default; an empty/missing map preserves the
   * original hard-coded behaviour.
   */
  keyboard_shortcuts?: Record<string, KeyboardChord>;
  /**
   * User overrides for the keys inside keyboard steering mode, keyed by
   * `SteeringAction` id (see `src/lib/shortcuts/steeringBindings.ts`): the
   * action's whole key list, replacing its defaults; `[]` unbinds it.
   */
  steering_keys?: Record<string, string[]>;
  /** Download *source* folders scanned by the side-panel Downloads section
   *  (fast-copy of freshly downloaded files into a project). Machine-wide,
   *  read-only. Unset/empty → the frontend falls back to the OS Downloads dir. */
  download_sources?: string[];
  /** True once the first-run "How to start" welcome has been shown/dismissed, so
   *  it never re-opens automatically. Re-openable manually from Settings. */
  onboarding_seen?: boolean;
  /** Ids of contextual hints (see `src/lib/shortcuts/hints.ts`) retired for good:
   *  the user did what the hint points at (or, before Read existed, dismissed it). */
  hints_seen?: string[];
  /** How often the user pressed each hint's Read button, by hint id; every read
   *  halves the hint's chance of showing again (`lib/hintChance.ts`). */
  hints_read?: Record<string, number>;
  /** When each hint last came up (ms epoch), by hint id, so hints take turns
   *  instead of every start opening on the same ones (`pickHint`). */
  hints_shown?: Record<string, number>;
  /** Master switch for the contextual hint system; default ON when unset. */
  hints_enabled?: boolean;
  /** True once the guided "Take a tour" walkthrough has been completed or
   *  skipped. Cosmetic only (never auto-launches the tour); the tour is always
   *  replayable from the gear menu / Settings. */
  tour_completed?: boolean;
  /** Where the main window was when Tabtivity last ran, so it reopens on the same
   *  monitor in the same place. Written by the debounced save in `AppShell`;
   *  consumed by the backend at startup, never rendered. */
  window_state?: WindowState;
  [key: string]: unknown;
}

/**
 * The main window's geometry in PHYSICAL desktop px — the canonical cross-window
 * space (`src/lib/window/coords.ts`), which is also what `outerPosition`/`outerSize`
 * report and what `setPosition`/`setSize` consume.
 *
 * `x`/`y`/`w`/`h` is the *restore* (non-maximized) rect: while the window is
 * maximized the rect is left alone and only `maximized` flips, so un-maximizing
 * after a restart lands on a real geometry instead of the full monitor.
 *
 * Mirrors `WindowState` in `src-tauri/src/schema/settings.rs`.
 */
export interface WindowState {
  x: number;
  y: number;
  w: number;
  h: number;
  maximized: boolean;
}

export interface OpenVpnSpec {
  /** Absolute path to the local `.ovpn` client config file. */
  config: string;
  /** Auth username for `auth-user-pass` configs (server-side username+password
   *  auth). Persisted (not a secret); the password is still prompted separately. */
  username?: string;
}

/** Verdict of `ssh_probe`: a silent, keychain-read-only reachability + auth check.
 *  `unreachable` distinguishes "this network can't reach the host" from "the host
 *  rejected the credential" — only the former warrants bringing a VPN tunnel up. */
export interface SshProbe {
  ok: boolean;
  unreachable: boolean;
  error: string;
}

/** A previously-used `.ovpn` config copied into Tabtivity's store, offered for
 *  reuse so a config need only be browsed for once. */
export interface StoredVpnConfig {
  /** Absolute path to the stored copy (passed to `openvpn_connect`). */
  path: string;
  /** Friendly display name (the original `.ovpn` file name). */
  name: string;
}

/** A globally connected worker machine (`stores/remote/globalMachines.ts`):
 *  authenticated once via the ordinary login mechanism, with no
 *  `remote_path` — project-free, unlike {@link ComputeHost}. Drag-and-dropped
 *  onto an SSH project to become a `shared_fs` compute host there (a value
 *  copy of this identity, not a reference). */
export interface GlobalMachine {
  id: string;
  user?: string;
  host: string;
  port?: number;
  label?: string;
  /** Opt-in to a silent connect on launch and whenever a VPN tunnel comes up
   *  (the machine-wide twin of a project's `RemoteSpec.auto_connect`). */
  auto_connect?: boolean;
}

/** One machine as it crosses the import/export boundary
 *  (`commands::global_machines::MachineIo`): the connection address + label
 *  only. An exported file carries no `user` and never a password — import
 *  supplies one shared username + password for the whole batch. `user` is an
 *  accepted field on a hand-authored file, so it is optional here. */
export interface MachineImportEntry {
  host: string;
  port?: number;
  label?: string;
  user?: string;
}

/** Which secrets a `.ovpn` config needs from the user (`openvpn_auth_needs`), so
 *  the UI shows exactly the fields that config will be asked for. The two are
 *  independent — a config can need both, and OpenVPN prompts for them separately,
 *  so supplying only one hangs the handshake on the other prompt. The local root
 *  password is a third secret, but polkit/`pkexec` collects that one, not Tabtivity. */
export interface VpnAuthNeeds {
  /** Bare `auth-user-pass`: server-side account auth, so a username is required. */
  username: boolean;
  /** An encrypted private key, whose passphrase OpenVPN asks for separately. */
  keyPassphrase: boolean;
}

/** Whether the config's key passphrase is a *separate* field from its password.
 *  When a config has an encrypted key but no `auth-user-pass` account, the single
 *  password field already *is* the key passphrase (it goes to `--askpass`), so a
 *  second field would be asking for the same secret twice. */
export const needsSeparateKeyPassphrase = (needs: VpnAuthNeeds): boolean =>
  needs.username && needs.keyPassphrase;

/**
 * What a project remembers about its HPC **workspace** and its **home anchor**
 * (`docs/hpc_workspace_plan.md`; backend `schema::project::HpcInfo`).
 *
 * It is persisted rather than re-derived because none of it survives the
 * workspace: the tooling's recovery path (`ws_restore`) is keyed by the workspace
 * *name*, and the host tree that would have named it is exactly what expiry
 * deletes. `logs_dir` additionally rescues **Watch** on an older job — with
 * `--output` routed into the home anchor, `scontrol`'s `<WorkDir>/slurm-<id>.out`
 * fallback points at a file that never existed.
 */
export interface HpcInfo {
  workspace_id?: string;
  workspace_path?: string;
  filesystem?: string;
  anchor_dir?: string;
  /** The anchor as the `$HOME`-relative path it was created from — kept so a
   *  re-anchor (moving to another workspace) passes the rel back instead of
   *  guessing it by chopping segments off the absolute one. */
  anchor_rel?: string;
  logs_dir?: string;
}

export interface RemoteSpec {
  user?: string;
  host: string;
  port?: number;
  remote_path: string;
  /** Optional OpenVPN tunnel brought up before reaching the host. */
  openvpn?: OpenVpnSpec;
  /** Opt-in: connect this project on launch/activation instead of waiting for the
   *  user to bring it up from the pill's connection lamp. Only offered when the
   *  connect can complete with no prompt (saved SSH password, or `key_auth`), and
   *  the connect path re-checks that — it never prompts. */
  auto_connect?: boolean;
  /** Recorded by the backend, not user-set: the last successful connect to this
   *  host used no password at all (key/agent auth). A passwordless host has nothing
   *  in the keychain, so this is the only way the UI can tell it is auto-connectable. */
  key_auth?: boolean;
  /** Display name for this machine, e.g. "gpu-2"; falls back to `host`. Shown
   *  wherever a project's hosts are listed side by side (System Monitor's source
   *  picker, the pill's connection lamps, `hostsForProject`). Distinct from the
   *  *project* name — this labels the machine, not the project. */
  label?: string;
  /** Absolute folder on this machine where agent CLIs install and keep their
   *  sessions and login instead of the login's home - for a host whose home
   *  quota is small. Agent tabs launched afterwards run with a `HOME` inside it.
   *  Absent = the host's own home. */
  agent_dir?: string;
  /** Persistent remote sessions (TODO #85): run this project's remote shell/script
   *  AND remote agent tabs inside a **tmux** session on the host, so a long run (or a
   *  live agent) survives an SSH drop, a laptop sleep, or Tabtivity quitting. **Default
   *  ON** — `undefined`/`true` mean enabled; only an explicit `false` (the pill's
   *  toggle) opts out. An agent tab's tmux persistence composes with its `--resume`
   *  restore (`tmux new-session -A` reattaches the live process, else runs `--resume`).
   *  See `persistSessionsEnabled`. */
  persist_sessions?: boolean;
  /** This spec reaches a **project VM** Tabtivity itself booted
   *  (`docs/vm_projects_plan.md`): host is loopback and port the per-boot QEMU
   *  forward. Written by the backend at creation/boot, never user-set. What a
   *  VM-aware surface (the pill glyph, the spawn guard) dispatches on. */
  vm?: boolean;
  /** Remote-only project (`docs/done/remote_only_projects_plan.md`): no local
   *  mirror; files, tabs and git all live on the host. Written by the backend
   *  at creation (or a conversion), read-only to the renderer. Absent = `vm`
   *  (a VM is remote-only). Read it through `isHostPinned`, never directly. */
  remote_only?: boolean;
}

/** Egress policy for a project VM (`docs/vm_projects_plan.md`): `off` = the
 *  guest reaches nothing; `proxy` (default) = only the allowlisting CONNECT
 *  proxy (agent APIs; denied CONNECTs are logged and surfaced); `open` = full
 *  NAT. The honest caveat the UI states for `proxy`: the agent can still
 *  exfiltrate *to the allowed endpoints* — the proxy narrows the channel, it
 *  cannot close it while a cloud agent runs. */
export type VmEgress = "off" | "proxy" | "open";

/** Per-project VM config (`docs/vm_projects_plan.md`) — the third trust tier:
 *  the whole project inside a locally booted QEMU/KVM VM, reached exclusively
 *  over SSH/SFTP, **no shared filesystem**. Chosen at creation (not a
 *  flip-anytime toggle); mutually exclusive with `sandbox`. */
export interface VmSpec {
  enabled: boolean;
  /** Guest memory in MiB (default 4096). */
  memory_mb?: number;
  /** Guest vCPUs (default 2). */
  cpus?: number;
  /** Overlay disk virtual size in GiB (default 32; qcow2 grows on demand). */
  disk_gb?: number;
  egress?: VmEgress;
  /** Extra allowlisted hosts for `proxy` egress (exact host or ".suffix"). */
  allow_hosts?: string[];
  /** Allow github.com (+ API/raw hosts) through the proxy. Opt-in, default
   *  off — the initial clone uses a *temporary* allow instead. */
  allow_github?: boolean;
  /** This VM is a contained mail reader: its agent tabs are served the root
   *  MCP's mail read tools while the box stays at the default proxy allowlist.
   *  Trusted only from the state-dir record, never the in-folder project.json. */
  mail_reader?: boolean;
}

/** `vm_doctor`'s verdict: can this machine boot project VMs, and if not, why
 *  (actionable, one reason per failed probe). A missing base image is not a
 *  failure — `fetch_command` is the one-click build-tab fetch. */
export interface VmDoctorReport {
  supported: boolean;
  ok: boolean;
  qemu: boolean;
  kvm: boolean;
  qemu_img: boolean;
  iso_tool?: string;
  disk_free_gb?: number;
  base_image_ready: boolean;
  baked_image_ready: boolean;
  reasons: string[];
  fetch_command?: string;
  bake_command?: string;
  /** Missing host *packages* (QEMU, qemu-img, arm64 firmware, a seed tool) as
   *  one install command, so the dialog offers a button that runs it rather
   *  than a sentence to retype. Absent when nothing missing is installable —
   *  a `/dev/kvm` permission problem and a full disk are reasons to read. */
  install_command?: string;
}

/** `vm_status`'s answer — what the pill glyph + VM settings render from. */
export interface VmStatus {
  configured: boolean;
  running: boolean;
  ssh_port?: number;
  egress?: VmEgress;
  blocked: VmBlockedReport;
}

/** Denied CONNECTs through the VM egress proxy — the exfiltration tripwire. */
export interface VmBlockedReport {
  total: number;
  recent: { target: string; at_secs: number }[];
}

/** An extra SSH "worker" machine a project runs experiments on
 *  (`docs/multi_host_remote_plan.md`). Its code is kept one-way in sync from the
 *  canonical source (the primary's local mirror) and its files are read-only —
 *  edits are forbidden, so there is no divergence and no destructive local-loss.
 *  The primary remote (`ProjectEntry.remote`) is unchanged. Extends `RemoteSpec`
 *  (flattened on the backend), so it carries the same user/host/port/remote_path/
 *  openvpn/auto_connect fields. */
export interface ComputeHost extends RemoteSpec {
  /** Stable id (e.g. "h1"); referenced by tab locations, the pool key, and the
   *  fan-out state. The primary is the implicit id `"primary"`. */
  id: string;
  /** Keep this worker's tracked tree synced to the source HEAD (default true). */
  sync_code?: boolean;
  /** Pull this worker's experiment OUTPUTS back only on demand (default false —
   *  outputs stay on the worker). */
  pull_outputs?: boolean;
  /** This machine reaches the project over a **shared filesystem**: it already
   *  sees the primary's project folder at `remote_path`, so Tabtivity copies no code
   *  to it and never runs git on it — shells just `cd` into the shared tree and
   *  run there. The default for a newly added machine (untick "Sync a copy" for
   *  the synced-copy worker instead). Schema default false for back-compat. */
  shared_fs?: boolean;
}

/** Per-project container config (TODO #38). When `enabled`, every terminal and
 *  agent tab of the project execs into ONE session-lived Docker container that
 *  mounts only the project directory (plus minimal agent auth/state paths) at
 *  its identical host path. Absent = run on host. The hardening fields below
 *  are optional overrides; unset means the built-in default (see
 *  `services::sandbox` in the backend). */
/** Which of a project's tabs the container applies to.
 *
 *  `all` is the strict reading and the default (an older spec with no `scope`
 *  key deserializes to it, so no project loses containment on upgrade).
 *  `agents` contains agent tabs only and leaves shells, scripts and the viewer's
 *  Run/Debug tabs on the host — which is what makes a host toolchain (a `.venv`
 *  whose interpreter is a host symlink, conda, pyenv) usable without switching
 *  the container off. Classification is by the command that actually executes;
 *  see `services::sandbox::is_agent_cmd`. */
export type SandboxScope = "all" | "agents";

export interface SandboxSpec {
  enabled: boolean;
  /** Which tabs the container applies to. Unset = `"all"`. */
  scope?: SandboxScope;
  image?: string;
  /** In-repo Dockerfile (relative to the project dir); when set, the container
   *  is built from it (`tabtivity-<id>:latest`) instead of pulling `image`. */
  dockerfile?: string;
  /** `--pids-limit` (fork-bomb guard). Unset = generous built-in default. */
  pids_limit?: number;
  /** Hard memory cap, e.g. "4g" (`--memory`). Unset = unlimited. */
  memory?: string;
  /** CPU cap, e.g. "2" (`--cpus`). Unset = unlimited. */
  cpus?: string;
  /** Docker network, e.g. "none" for no egress (`--network`). Unset = bridge. */
  network?: string;
  /** Read-only root filesystem (`--read-only` + tmpfs /tmp). Default false. */
  readonly_rootfs?: boolean;
  /** Hash of the in-repo Dockerfile/devcontainer image last confirmed (O#143);
   *  opaque to the frontend beyond echoing it back in a `SandboxSourceDecision`. */
  spec_source_hash?: string;
}

/** What an in-repo Dockerfile/devcontainer declares (O#143) — detection only,
 *  reported by `set_project_sandbox`'s `needs_confirmation` outcome. */
export interface DetectedSpecSource {
  kind: "dockerfile" | "devcontainer_image";
  /** The Dockerfile path (relative) or the devcontainer `image` string. */
  value: string;
  /** SHA-256 hex of the deciding content — echo back verbatim in the decision. */
  hash: string;
}

/** The answer to a `needs_confirmation` outcome: `hash` must be the detected
 *  source's `hash` verbatim (a mismatched hash is refused, not applied). */
export interface SandboxSourceDecision {
  hash: string;
  adopt: boolean;
}

export type SandboxToggleOutcome =
  | { outcome: "applied"; spec: SandboxSpec }
  | { outcome: "needs_confirmation"; source: DetectedSpecSource };

export interface RemoteEntry {
  name: string;
  is_dir: boolean;
}

/** Availability of the remote-project capabilities that depend on the platform.
 * Remote projects are SSH/SFTP-native (no FUSE mount), so only password auth and
 * VPN-gated (`openvpn`) hosts need anything beyond a stock `ssh`. */
export interface SshTooling {
  /** Whether non-interactive password auth works without installing anything.
   * Always true on Unix (OpenSSH's `SSH_ASKPASS`); on Windows it needs either
   * OpenSSH ≥ 8.4 (same askpass mechanism) or `sshpass` as the legacy fallback. */
  password_auth: boolean;
  /** `openvpn` + `pkexec` — required only for VPN-gated hosts. */
  openvpn: boolean;
  /** `rsync` on the local machine — enables the SSH-sync bulk fast-path. */
  rsync: boolean;
}

export type GitPushMcpLevel = "off" | "propose" | "apply";
/** The trusted per-project agent-push policy (`services::git_push_mcp`). */
export interface GitPushMcpPolicy {
  level?: GitPushMcpLevel;
  protected?: string[];
  confirmed_url?: string;
}
/** One agent push or release request as the backend reports it (`git_push_mcp_proposals`). */
export interface GitPushProposal {
  id: string;
  session: string;
  tab: string;
  project: string;
  /** A branch push, a release tag on a pushed tip (`services::git_release`),
   *  or leave to read CI for a repo that is not the confirmed push repo. */
  kind: "push" | "release" | "ci_repo";
  /** The release tag (`kind === "release"`). */
  tag: string | null;
  /** Lowercase `owner/repo` an "Allow CI" card allows (`kind === "ci_repo"`). */
  repo: string | null;
  branch: string | null;
  remote: string | null;
  url: string | null;
  head: string | null;
  remote_sha: string | null;
  commits: string[];
  diffstat: string;
  /** The changed files as `"<status> <path>"` lines, workflow, hook and
   *  manifest paths first and capped; `files_total` counts all of them. */
  files?: string[];
  files_total?: number;
  note: string;
  needs_url_confirm: boolean;
  /** The push goes to a branch that always waits for a click: the remote's
   *  default, main or master, or one a release workflow runs on. */
  to_default?: boolean;
  created_at: string;
  /** `allowed`: an "Allow CI" card the user allowed. */
  status: "running" | "pending" | "pushed" | "failed" | "dismissed" | "expired" | "allowed";
  /** Who closed a `dismissed` card. Absent (an older record) reads as the user. */
  dismissed_by?: "user" | "system" | null;
  category: string | null;
  message: string;
  output: string;
  preflight_output: string;
  /** The user closed the finished card (`git_push_mcp_clear`). */
  cleared: boolean;
  /** A pending push whose pre-push hook would run on this computer and is not
   *  approved: the hooks to review (`exec_trust`). Approving re-runs the push. */
  hooks_trust?: TrustRequest | null;
  state: { branch: string | null; head: string | null; remote: string | null; upstream: string | null; url: string | null; remote_sha: string | null; ahead: number; behind: number };
}

/** The git bar's Release dialog state (`git_release_preview`). */
export interface GitReleasePreview {
  suggested: string;
  /** The manifest the version came from; null when counted up from the latest tag. */
  source: string | null;
  branch: string | null;
  head: string | null;
  subject: string | null;
  url: string | null;
  /** Why a release cannot go out right now (push first, tag exists, …). */
  problem: string | null;
  category: string | null;
}

/** A project's agent privacy (`services::agent_privacy`): Local models only
 *  keeps every cloud model from reading it; Cut network is stored for the day
 *  the backend can enforce it. Unknown fields round-trip. */
export interface AgentPrivacy {
  local_models_only?: boolean;
  cut_network?: boolean;
}

/** A Tabtivity MCP lane a project can switch off (`project_lanes::LANES`). */
export type ProjectMcpLane = "cockpit" | "help" | "schedule" | "git" | "markup" | "print" | "tabs";

export interface ProjectEntry {
  agent_privacy?: AgentPrivacy;
  schedule_mcp?: "off" | "propose" | "apply";
  /** Tab messaging's idle wake (`commands::tabs_mcp`): a tab with new unread
   *  messages gets the host's fixed notice queued once it is idle. Absent = off. */
  tab_messages_wake?: boolean;
  /** Helper subagents an agent tab asks for start without the approval card
   *  (`commands::tabs_mcp`, `tab_helpers_auto`). Absent = off. */
  tab_helpers_auto?: boolean;
  git_push_mcp?: GitPushMcpPolicy;
  /** The Tabtivity MCP lanes this project's agent tabs are not handed
   *  (`services::project_lanes`); absent or empty = every lane on. */
  mcp_off?: ProjectMcpLane[];
  id: string;
  name: string;
  /** "current" | "active" | "inactive" */
  status: string;
  position: number;
  local_file: string;
  directory?: string;
  description?: string;
  remote?: RemoteSpec;
  /** Extra "worker" machines this project runs experiments on
   *  (`docs/multi_host_remote_plan.md`). One-way, read-only; the primary is
   *  `remote`. Mirrored from project.json into the pill list. */
  compute_hosts?: ComputeHost[];
  /** Docker sandbox config; when `enabled`, agent tabs run in a container. */
  sandbox?: SandboxSpec;
  /** Project-VM config (`docs/vm_projects_plan.md`): present iff this project
   *  lives inside a locally booted VM (its `remote` then points at the VM's
   *  forwarded loopback port). Mutually exclusive with `sandbox`. */
  vm?: VmSpec;
  /** The interpreter the code viewer's Run/Debug buttons use (#87). Absent =
   *  auto-detect, which is right for almost every project; pinning it is for the
   *  environments auto-detect cannot see (a conda env, a Poetry venv outside the
   *  tree, a second venv). Set from the pill's "Python interpreter…" dialog. */
  python_interpreter?: string;
  /** Per-project override of the global "Claude remote control" setting
   *  (O#59). `true`/`false` force it on/off for this project's Claude agent
   *  tabs; absent inherits the global setting (`settings.agent_remote_control`,
   *  default ON). Set from the pill's "Remote control" menu item. */
  remote_control?: boolean;
  /** Round-trip only: the per-project fence override of older versions. The
   *  fence is the only mode now and this is never read. */
  agent_fence?: boolean;
  /** Which machine shells launched from this project run on — the persisted
   *  `RunHostPicker` choice (a `TabLocation`: "local" | "remote" | "host:<id>").
   *  Seeds the live `useRunHostPrefStore` on load so the choice survives a
   *  relaunch. Mirrored from project.json's `run_host` into the entry's flattened
   *  `extra`. Absent = the shell default (the primary). */
  run_host?: string;
  /** The HPC workspace this project's tree lives in + its home anchor
   *  (`docs/hpc_workspace_plan.md`). Mirrored from project.json's `hpc`. Absent
   *  for every project that isn't in a workspace. */
  hpc?: HpcInfo;
  /** Per-project git-hosting profile URL that overrides the global one. Mirrored
   *  from project.json into the pill list; the matching token lives in the OS
   *  keyring, never here. See `GitHostingInfo`. */
  git_profile_url?: string;
  /** Hosting provider this project was published to, recorded at publish time.
   *  Absent until published to a remote. */
  git_provider?: GitProvider;
  /** Provider sniffed from the local `origin` host at load time (host-only, no
   *  network). Decorates the pill badge for repos pushed to a host outside
   *  Tabtivity's Publish flow. Transient — never persisted to projects.json. */
  detected_provider?: GitProvider;
  /** Raw `origin` remote URL sniffed alongside `detected_provider`. Shown as the
   *  git address in the project hover. Transient — never persisted. */
  git_origin_url?: string;
  /** User-assigned category tags. Group/color the project in the cloud + pills;
   *  set via the pill / blob-node right-click menu. Stored in the entry's
   *  flattened `extra` (mirrored into project.json). */
  categories?: string[];
  /** Explicit trusted-state opt-in for phone/tablet terminal access. */
  [MOBILE_ACCESS_KEY]?: boolean;
  /** The paired phones that access reaches (device ids); absent = every phone. */
  [MOBILE_DEVICES_KEY]?: string[];
  [key: string]: unknown;
}

/** A row in the Settings "Archived projects" list (from `list_archived_projects`).
 *  Archived projects live under `~/tabtivity/archive/<id>/` until restored or
 *  permanently cleared. */
export interface ArchivedProject {
  id: string;
  name: string;
  /** ISO timestamp the project was archived (stamped at delete time). */
  archived_at: string;
  /** True for remote (SSH) projects — their host tree was never touched. */
  remote: boolean;
  /** Past the backend's keep period (30 days): `ArchiveDueDialog` asks about it. */
  due: boolean;
}

/** One local mirror branch carrying commits the host baseline lacks. */
export interface UnsyncedBranch {
  name: string;
  count: number;
}

/** Whether permanently deleting an archived remote project would discard
 * local-only mirror history. Computed offline from the archived files. */
export interface UnsyncedReport {
  /** Commits on the mirror's local branches not present on the host baseline. */
  total: number;
  branches: UnsyncedBranch[];
  /** False when there was no host baseline to compare against (the count is then
   * every local commit and should read as "could not verify"). */
  verified: boolean;
}

/* ── Project export / import (docs/context/project_transfer.md) ───────────── */

/** What a `.tabtivityproj` bundle actually carries (Rust `BundleContents`). */
export interface BundleContents {
  dir: boolean;
  state: boolean;
  mirror: boolean;
  gitHistory: boolean;
  /** `node_modules`, `.venv`, `target`, … were left out of the bundle. */
  rebuildableSkipped: boolean;
  /** The project's agent conversations travel (bundle format 2). */
  agentHistory?: boolean;
  /** `mirror` was packed from the host's own tree, not this machine's mirror. */
  mirrorFromHost?: boolean;
  files: number;
  bytes: number;
  /** Files the export could not carry (unreadable, a FIFO, too deep). */
  skipped?: number;
}

/** A remote project's two copies: which one an export packs. */
export type MirrorSource = "local" | "host";

/** `preview_host_export` — the host's tree measured for the export dialog.
 *  `files`/`bytes` leave out `.git` and the always-rebuildable folders. */
export interface HostTally {
  files: number;
  bytes: number;
  gitFiles: number;
  gitBytes: number;
  rebuildableFiles: number;
  rebuildableBytes: number;
}

/** One rebuildable folder the export preview found, biggest first. */
export interface RebuildableDir {
  /** Root-relative, `/`-separated — what `keepRebuildable` takes back. */
  path: string;
  files: number;
  bytes: number;
}

/** Why an export left an entry out. */
export type ExportSkipReason = "unreadable" | "special" | "tooDeep" | "link";

/** One entry an export left out. */
export interface SkippedEntry {
  path: string;
  reason: ExportSkipReason;
}

/** `preview_project_export` — what an export would carry, with sizes, so the
 *  dialog's toggles have numbers attached. */
export interface ExportPreview {
  projectId: string;
  name: string;
  remote: boolean;
  directory: string | null;
  directoryMissing: boolean;
  mirror: string | null;
  mirrorMissing: boolean;
  /** The project keeps no local copy (remote-only): `mirror` is null and the
   *  counts are 0 — its files can only be packed from the host. */
  remoteOnly?: boolean;
  files: number;
  bytes: number;
  gitFiles: number;
  gitBytes: number;
  rebuildableFiles: number;
  rebuildableBytes: number;
  rebuildableDirs: RebuildableDir[];
  /** Entries no toggle can carry (unreadable, FIFOs, too deep). */
  skipped: number;
  agentHistoryFiles: number;
  agentHistoryBytes: number;
  tabs: number;
  boxNames: string[];
  suggestedFileName: string;
  /** Machine token (`"vm"`) when this project cannot be exported. */
  blocked?: string;
}

/** `export_project`'s answer. `notes` are machine tokens worded by
 *  `transfer.note.*`. */
export interface ExportReport {
  path: string;
  bytes: number;
  files: number;
  payloadBytes: number;
  remote: boolean;
  notes: string[];
  /** What was left out, named (capped); `skippedCount` counts them all. */
  skipped: SkippedEntry[];
  skippedCount: number;
  agentFiles: number;
}

/** `project-export` progress event payload. */
export interface ExportProgress {
  projectId: string;
  phase: "start" | "file" | "done";
  done: number;
  total: number;
}

/** `inspect_project_export` — a bundle's manifest, read without unpacking. */
export interface BundleInfo {
  path: string;
  /** The member inside a project set this describes (pass it back as the
   *  import request's `member`); absent for a bundle file of its own. */
  member?: string;
  format: number;
  appVersion: string;
  exportedAt: string;
  projectId: string;
  name: string;
  remote: boolean;
  description: string | null;
  gitType: string | null;
  directory: string | null;
  mirror: string | null;
  contents: BundleContents;
  tabs: number;
  boxNames: string[];
  timeDays: number;
  /** A project with the bundle's own id is already registered here, so the
   *  import gets a fresh one (the original stays put). */
  idInUse: boolean;
  /** Name of the project a remote bundle's host+path already belongs to. */
  siteConflict?: string;
  suggestedParent: string;
  /** The project comes back without a local copy (a remote-only bundle that
   *  carries no tree): no mirror folder is made, so none is asked for. */
  remoteOnly?: boolean;
}

/** `remote_project_init_host`'s answer: what the host setup of a remote-only
 *  project wrote. `gitType` is the project's git type afterwards — `"none"` when
 *  the host could not `git init`. */
export interface HostInitReport {
  written: string[];
  kept: string[];
  git: "initialized" | "failed" | "skipped";
  committed: boolean;
  gitType: string;
}

/** `remote_unpair_mirror_preview`'s answer: what "Stop keeping a local copy"
 *  would leave behind (`docs/done/remote_only_projects_plan.md` E8). Every count
 *  blocks the conversion; `stoppedWorkers` is only named. */
export interface UnpairPreview {
  lockstepEnabled: boolean;
  mirrorIsRepo: boolean;
  commitsNotOnHost: number;
  uncommitted: number;
  /** Git-ignored files/folders in the mirror (never on the host through
   *  lockstep); `null` when git could not say. Absent from older backends. */
  ignored?: number | null;
  unpushedSyncEdits: number;
  localTabs: number;
  stoppedWorkers: string[];
  mirrorPath: string;
  mirrorExists: boolean;
  /** Where the folder ends up (empty when there is none). */
  keptAt: string;
  /** The folder is moved out of the state dir to `keptAt`. */
  moves: boolean;
  fingerprint: string;
}

/** `remote_unpair_mirror`'s answer. */
export interface UnpairOutcome {
  entry: ProjectEntry;
  keptAt: string;
  moved: boolean;
  /** The move out failed; the folder is still at `keptAt`. */
  moveError?: string | null;
  /** Copied to another drive: the copy is at `keptAt`, the original stays here. */
  originalKeptAt?: string | null;
}

/** One project's outcome in `export_project_set`. */
export interface ExportSetMember {
  projectId: string;
  name: string;
  /** Its export report; `path` is the entry name inside the set. */
  report?: ExportReport;
  /** Why it is not in the set (the others still are). */
  error?: string;
}

/** `export_project_set`'s answer. */
export interface ExportSetReport {
  path: string;
  bytes: number;
  members: ExportSetMember[];
  /** The box section's outcome; absent when no box was asked for. */
  box?: ExportBoxOutcome;
}

/** How the box section of a set export went. A failure here leaves the
 * members in the set. */
export interface ExportBoxOutcome {
  name: string;
  /** Files carried: folder files and conversation files. */
  files: number;
  skippedCount: number;
  /** What was left out, named. */
  skipped: SkippedEntry[];
  /** Why the box is not in the set. */
  error: string | null;
}

/** `preview_box_export` — what a box export would carry, with every switch on. */
export interface BoxExportPreview {
  boxId: string;
  name: string;
  /** The box's members (registered projects), in box order. */
  memberIds: string[];
  hasFolder: boolean;
  folderFiles: number;
  folderBytes: number;
  tabs: number;
  agentHistoryFiles: number;
  agentHistoryBytes: number;
}

/** What a box section carries, recorded at export. */
export interface BoxContents {
  folder: boolean;
  session: boolean;
  agentHistory: boolean;
  files: number;
  bytes: number;
  skipped: number;
}

/** `project-export-set` progress event payload. */
export interface ExportSetProgress {
  index: number;
  count: number;
  projectId: string;
  phase: "file" | "done";
  done: number;
  total: number;
}

/** One member of a project set as `inspect_project_bundle` read it. */
export interface SetMemberInfo {
  member: string;
  info?: BundleInfo;
  error?: string;
}

/** A project set, read without unpacking. */
export interface SetInfo {
  path: string;
  appVersion: string;
  exportedAt: string;
  members: SetMemberInfo[];
  suggestedParent: string;
  suggestedMirrorParent: string;
  /** The box the set was exported from. */
  box?: SetBoxInfo;
}

/** The box section of a set, as the import dialog shows it. */
export interface SetBoxInfo {
  name: string;
  /** `#rrggbb`. */
  color: string | null;
  /** Member entry names (`projects/…`) in box order. */
  members: string[];
  contents: BoxContents;
  /** Saved tabs in the box's session. */
  tabs: number;
  /** A box here with that name: the projects join it and none of the box's
   * own state is applied. */
  existingBoxId: string | null;
  /** The box section could not be read; the members still import. */
  error: string | null;
}

/** `import_box_from_set`'s request: run after the set's projects landed. */
export interface ImportBoxRequest {
  bundlePath: string;
  members: ImportedBoxMember[];
  restoreSession?: boolean;
  restoreAgentHistory?: boolean;
}

/** A set member as it landed: its entry name and the id it landed under. */
export interface ImportedBoxMember {
  member: string;
  projectId: string;
}

/** `import_box_from_set`'s answer. */
export interface ImportBoxResult {
  box: ProjectBox;
  /** The projects joined a box of that name already here; none of its own
   * state was applied. */
  joinedExisting: boolean;
  folder: string | null;
  files: number;
  tabsRestored: number;
  tabsDowngraded: number;
  agentFiles: number;
  /** Machine tokens, worded as `transfer.boxNote.*`. */
  notes: string[];
}

/** `inspect_project_bundle` — a picked file is one project or a set. */
export type InspectedBundle =
  | { kind: "project"; info: BundleInfo }
  | { kind: "set"; set: SetInfo };

/** `import_project_export`'s answer. */
export interface ImportBundleResult {
  entry: ProjectEntry;
  directory: string;
  mirror?: string | null;
  files: number;
  tabsRestored: number;
  /** Tabs the sanitizer downgraded to a plain shell (unknown command). */
  tabsDowngraded: number;
  newId: boolean;
  boxesJoined: string[];
  boxesMissing: string[];
  /** Agent-conversation files restored into the project's agent homes. */
  agentFiles: number;
  notes: string[];
}

/** Supported git-hosting providers for publishing a project's repo. */
export type GitProvider = "github" | "gitlab";

/**
 * Which side a work-remote project publishes from. Not "where the files are":
 * the provider login (`gh auth login`, the tokens in Settings → Git Hosting) is
 * *this* machine's, and a work remote is typically a cluster login node with no
 * provider CLI and no GitHub credentials — while the lockstep mirror is a full
 * local repo holding the same commits. Hence `"local"` is the default;
 * `"remote"` is the opt-in for a host that does have its own `gh`/`glab` login.
 * Ignored for a local project, which has only one side.
 */
export type PublishFrom = "local" | "remote";

/**
 * Per-project git-hosting config as returned by `get_project_git_hosting`. The
 * token is never sent to the renderer — only whether one is stored — and the
 * global values are surfaced so the editor can show what is inherited by default.
 */
export interface GitHostingInfo {
  /** Per-project profile URL override, if set (else inherits `global_profile_url`). */
  profile_url: string | null;
  /** Whether a per-project token is stored in the keyring. */
  has_token: boolean;
  /** Global fallback profile URL (from settings), shown as the inherited default. */
  global_profile_url: string | null;
  /** Whether a global token exists to fall back on. */
  has_global_token: boolean;
}

/**
 * A directed relation between two members of a box ("a change in `source` may
 * influence `target`"). Mirrors the Rust `BoxRelation` (#41 Phase 2: stored).
 */
export interface BoxRelation {
  source: string;
  target: string;
  kind?: string;
  hint?: string;
}

/**
 * A project box — meta-project grouping (#13 + #41). Mirrors the Rust
 * `ProjectBox` (serde-synced snake_case fields), persisted in `boxes.json`.
 */
export interface ProjectBox {
  id: string;
  name: string;
  member_ids: string[];
  position: number;
  /** The backend's revision of this box: carried back on `save_boxes`, which
   * refuses a box that moved on since it was loaded (headless owner plan, H1). */
  rev?: number;
  /** Absolute box-folder path; filled lazily on first open (#41 Phase 2). */
  folder?: string;
  /** Directed inter-project relations (#41 Phase 2 stored, Phase 4 surfaced). */
  relations?: BoxRelation[];
  /** Tabtivity Mobile reach (#31aa): the box's `box:<id>` scope is listed on a
   *  paired phone. Off/absent by default, like a project's switch. */
  [MOBILE_ACCESS_KEY]?: boolean;
  /** The paired phones the box reaches (device ids); absent = every phone. */
  [MOBILE_DEVICES_KEY]?: string[];
  /** User-picked colour (`#rrggbb`); absent = hashed from the id
   *  (`lib/theme/boxColor`). Rides the Rust struct's flattened `extra`. */
  color?: string;
  /** The box has no pill of its own on the header row — only a row in the
   *  scope chip's list. Absent = shown. Rides `extra` too. */
  hide_pill?: boolean;
}

/**
 * The native calendar's model, mirroring `src-tauri/src/schema/calendar.rs`.
 *
 * All timestamps are **local wall-clock**: `"YYYY-MM-DDTHH:MM"` when timed,
 * `"YYYY-MM-DD"` when all-day. Ends are **exclusive** (an all-day event on the
 * 8th ends `"2026-07-09"`). See `src/lib/calendar/calendarTime.ts` for the math.
 */

/** The views a calendar tab can show. */
export type CalendarViewKind =
  | "day"
  | "week"
  | "multiweek"
  | "month"
  | "agenda"
  | "tasks";

/** One named, colored calendar in the sidebar list. */
export interface Calendar {
  id: string;
  name: string;
  /** CSS color its events render in. */
  color: string;
  /** Unchecked in the sidebar → its events drop out of every view. */
  visible: boolean;
  readonly: boolean;
  /**
   * The ICS feed URL this calendar was subscribed from (e.g. TimeTree's
   * calendar-export URL), if any — set on first "Refresh from URL" import and
   * read back to find which calendar a later refresh replaces. Rides the
   * Rust schema's `#[serde(flatten)] extra` map, so an older build reading
   * this file simply doesn't recognize the key rather than failing to parse.
   * Absent for a calendar imported from a local file or created by hand.
   */
  source_url?: string;
  /**
   * The `CalDavAccount.id` this calendar is synced from, and the collection's
   * own URL on that account. Both ride the Rust schema's `extra` flatten, the
   * same way `source_url` does.
   *
   * Deliberately **only the pointer**: the login, the sync cursors and the
   * keychain reference live in `caldav/accounts.json`, not here — this file is
   * read by every calendar tab on mount and exported alongside a calendar, and
   * account plumbing has no business in either (`docs/caldav_plan.md`).
   */
  caldav_account_id?: string;
  caldav_href?: string;
  /**
   * Filled from an `.ics` file (`stores/calendar/importIcs`). Rides `extra`
   * like the keys above; the root agent's read tools show such a calendar's
   * text as external. Absent on calendars imported before the mark existed.
   */
  imported?: boolean;
  /**
   * Reminders for this calendar's events are switched off — no popup, no OS
   * notification (`stores/calendar/alarms`). Rides `extra` like the keys above;
   * absent means on. Independent of `visible`.
   */
  alerts_off?: boolean;
}

/** How often a recurring event repeats. */
export type Freq = "daily" | "weekly" | "monthly" | "yearly";

/** A recurrence rule. `until` and `count` are mutually exclusive ends. */
export interface Rrule {
  freq: Freq;
  /** Repeat every N periods. */
  interval: number;
  /** Weekly only: weekdays to fire on, `0` = Sunday … `6` = Saturday. */
  byweekday?: number[];
  /** Monthly only: day of month (1-31). Absent → the event's own day. */
  bymonthday?: number | null;
  /**
   * Monthly and yearly: the numbered weekdays to fire on — `{ n: 2, day: 2 }` is
   * the 2nd Tuesday, `{ n: -1, day: 5 }` the last Friday. Monthly counts within
   * each month; yearly within the month the event starts in (iCalendar's
   * `FREQ=YEARLY;BYMONTH=11;BYDAY=4TH`). Takes precedence over `bymonthday`.
   */
  bynthweekday?: NthWeekday[];
  /** Inclusive last date (`"YYYY-MM-DD"`) the rule may fire on. */
  until?: string | null;
  /** Total occurrences, counting the first. */
  count?: number | null;
  /**
   * The RRULE value exactly as imported, kept only when the fields above could
   * not hold all of it (an `HOURLY` part, `BYSETPOS` over several days, several
   * `BYMONTHDAY`s…). Export writes it back verbatim while the rule still says
   * what it said on import, so a CalDAV push never replaces the server's rule
   * with Tabtivity's reduced reading of it. Any edit to the rule drops it.
   */
  ics_value?: string | null;
}

/** One numbered weekday of a recurrence: the `n`th (negative: from the end) `day`. */
export interface NthWeekday {
  /** `1`…`5` from the start of the month, `-1`…`-5` from its end. */
  n: number;
  /** `0` = Sunday … `6` = Saturday. */
  day: number;
}

/** A single occurrence edited away from its master ("this event only"). */
export interface EventOverride {
  /** The occurrence's start as the rule generated it — the key. */
  occurrence_start: string;
  start?: string | null;
  end?: string | null;
  title?: string | null;
  location?: string | null;
  notes?: string | null;
}

/** A reminder, fired `minutes_before` the occurrence starts. */
export interface Alarm {
  minutes_before: number;
}

/** `"confirmed"` (default) | `"tentative"` | `"cancelled"`. */
export type EventStatus = "confirmed" | "tentative" | "cancelled";

/** A calendar event. `end` is exclusive. */
export interface CalendarEvent {
  id: string;
  calendar_id: string;
  start: string;
  end: string;
  all_day: boolean;
  title: string;
  location?: string;
  notes?: string;
  /** The video call's join URL (`http(s)` only). Its own field rather than a
   *  convention on `location`, because a Join button must not be a guess about
   *  what a room name means — see `lib/calendar/conference.ts`, which still *derives* one
   *  from `location`/`notes` for the imported invitations that carry it there. */
  conference?: string;
  category?: string;
  status?: EventStatus | "";
  rrule?: Rrule | null;
  /** Occurrence starts deleted from the series. */
  exdates?: string[];
  overrides?: EventOverride[];
  alarms?: Alarm[];
  /** The CalDAV resource this row was synced from, and its ETag. Present only
   *  on rows a CalDAV sync created; they are what the reconciliation matches on,
   *  so nothing else may write them. */
  caldav_href?: string;
  caldav_etag?: string;
  /** A local edit of a row in a writable CalDAV calendar that the server has not
   *  accepted yet (gap 32). A sync pushes it before it fetches and never merges
   *  over it; only a push the server accepted, or "Use the server's", clears it.
   *  Kept by the backend through every edit within the calendar. */
  caldav_dirty?: boolean;
  /** The resource URL this dirty row had when the server deleted it: the row was
   *  kept as local-only, and the conflict dialog asks whether to put it back. */
  caldav_server_deleted?: string;
  /** The store's revision of this row; `caldav_push` clears `caldav_dirty` only
   *  for the revision it sent. */
  rev?: number;
  /** The iCalendar `UID` this row arrived with — the calendar object's identity
   *  everywhere outside this app. Empty for a row written here, which serializes
   *  under a stable synthetic uid instead (`lib/calendar/ics.ts`'s `icsUid`). Never
   *  displayed; it exists so a row can go *back* to the server as the object it
   *  came from rather than as a second copy of it. */
  uid?: string;
  /** Set on a row that **is** a single-occurrence override of a repeating series
   *  — the rule-generated slot it replaces (`RECURRENCE-ID`). CalDAV has no
   *  separate occurrence object, so master and overrides arrive as separate rows
   *  sharing one `caldav_href`, and this is what says which is which. An event
   *  authored here keeps its occurrence edits in `overrides` instead; the
   *  serializer writes both shapes the same way. */
  recurrence_id?: string;
  /** The mail this event was made from (the mail pane's AI extract). Its title
   *  is the sender's words, so a root agent's tools serve it as `external`
   *  (`services::root_mcp::event_view`). Sticky: the backend keeps it through
   *  every edit and CalDAV merge, and a pasted copy carries it on. Never sent
   *  to a CalDAV server. */
  from_mail?: EventMailLink;
}

/** Identifiers only — no subject or sender: `CalendarEvent.from_mail`. */
export interface EventMailLink {
  message_id: string;
  account_id?: string;
}

/** One checklist item inside a task. */
export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

/** The mail a card was converted from — identifiers plus a snapshot taken at
 *  conversion, never a path. `message_id` is the `MailHeader.id` store key that
 *  `mail_body`/`mail_flag`/`mail_priority_set` take. The subject/from are frozen
 *  so the card still reads after the message is deleted from the server. */
export interface TaskMailLink {
  message_id: string;
  account_id?: string;
  folder_id?: string;
  subject?: string;
  from?: string;
  priority_at_convert?: string;
}

/** The appointment a card was converted from — `TaskMailLink`'s twin, built the
 *  same way and for the same reasons: identifiers plus a snapshot frozen at
 *  conversion, so the card still reads after the event is deleted.
 *
 *  It names an **occurrence**, never a series: `occurrence_start` is what makes
 *  next week's instance of a weekly meeting a card of its own rather than a
 *  duplicate of this week's. */
export interface TaskEventLink {
  event_id: string;
  /** The occurrence's local start stamp (`"YYYY-MM-DDTHH:MM"`). */
  occurrence_start?: string;
  calendar_id?: string;
  title?: string;
  location?: string;
}

/** A project file a card was converted from, plus a frozen remark snapshot. */
export interface TaskFileLink {
  project_id?: string;
  path: string;
  line?: number | null;
  text?: string;
}

/** One column of the todo board. */
export interface TaskColumn {
  id: string;
  name: string;
  position: number;
  /** **The** completion column: dropping a card here completes it. At most one
   *  column carries it; zero is legal and turns the coupling off. */
  done: boolean;
  /** An **archive**: a resting place that outranks the completion coupling, so a
   *  finished card filed here stays instead of snapping back to Done. Nothing
   *  auto-moves a card here, and an unplaced card is never filed here. */
  archived?: boolean;
  /** **The** overdue column: a card whose deadline has passed is *shown* here,
   *  whatever column it is filed in. Display only — see `columnOf`. */
  overdue?: boolean;
  /** **The** today column: a card due today is shown here. `overdue`'s twin. */
  due_today?: boolean;
  /** **The** intake column: where an unplaced card lands and every conversion
   *  files one. Flagged rather than inferred from position, because the board
   *  leads with the date columns and puts the backlog behind Doing. */
  intake?: boolean;
  color?: string;
  /** Advisory WIP cap; `0` = none. Nothing ever refuses a move because of it. */
  limit?: number;
}

/** A to-do (VTODO) — and a card on the todo board. */
export interface CalendarTask {
  id: string;
  calendar_id: string;
  title: string;
  notes?: string;
  due?: string | null;
  start?: string | null;
  /** iCalendar priority: `0` = unset, `1` = highest … `9` = lowest. */
  priority: number;
  /** 0-100; `100` implies done. */
  percent: number;
  completed?: string | null;
  category?: string;
  alarms?: Alarm[];
  /** Board column id. Absent means "never placed" — the backend deliberately
   *  does not backfill one on read, so a card acquires it on its first move. */
  column?: string;
  /** Fractional rank within `column`, ascending. Absent = unranked (sorts last). */
  rank?: number | null;
  tags?: string[];
  subtasks?: Subtask[];
  mail?: TaskMailLink | null;
  /** The appointment this card was converted from. A card carries at most one of
   *  `mail`/`event` — both conversions build the same card, they differ only in
   *  which object they record. */
  event?: TaskEventLink | null;
  /** The file remark this card was converted from. */
  file?: TaskFileLink | null;
  /** `ProjectEntry.id`, or absent. Never validated against `projects.json` — an
   *  unresolvable id still filters and renders as an unknown-project chip. */
  project_id?: string;
  /** Local wall-clock stamp minted at creation (`"YYYY-MM-DDTHH:MM"`). */
  created?: string;
  /** The CalDAV resource this card was synced from, and its ETag. Everything
   *  above from `column` down is Tabtivity's own and is **never** overwritten by a
   *  sync — that is the whole point of matching on the href. */
  caldav_href?: string;
  caldav_etag?: string;
  /** See `CalendarEvent.caldav_dirty`. */
  caldav_dirty?: boolean;
  /** See `CalendarEvent.caldav_server_deleted`. */
  caldav_server_deleted?: string;
  rev?: number;
  /** The iCalendar `UID` this card arrived with. See `CalendarEvent.uid`: a
   *  push writes the object back under the identity it came with, never a fresh
   *  one, or the server keeps the old VTODO and files ours beside it. */
  uid?: string;
}

/** One card's target position after a drag, for `todo_move_tasks`. The backend
 *  takes an **index**, not a rank, so the rank algebra lives in one place and a
 *  replayed placement is a no-op. */
export interface TaskPlacement {
  id: string;
  column: string;
  index: number;
  /** Stamp to use if this move completes the card (the frontend owns the clock —
   *  the backend has no local-time source). */
  completed_stamp?: string | null;
}

/** The whole of `calendar.json`. */
export interface CalendarData {
  version: number;
  calendars: Calendar[];
  events: CalendarEvent[];
  tasks: CalendarTask[];
  /** The todo board's columns. **Absent until the board's first write** — a read
   *  never creates one, so a calendar-only user's file never grows board state.
   *  Until then the board renders `DEFAULT_COLUMNS` from `lib/todoBoard`. */
  task_columns?: TaskColumn[];
}

/**
 * One materialized instance of an event on the timeline. A non-recurring event
 * yields exactly one; a recurring one yields many, all sharing `eventId`.
 * `occurrenceStart` is the start the *rule* generated — the stable key used for
 * exdates and overrides, which survives the occurrence being moved.
 */
export interface Occurrence {
  eventId: string;
  occurrenceStart: string;
  start: string;
  end: string;
  allDay: boolean;
  title: string;
  location: string;
  notes: string;
  /** The master's join URL, carried onto every occurrence so a list of
   *  occurrences can offer Join without going back to the event. */
  conference: string;
  category: string;
  status: EventStatus | "";
  calendarId: string;
  /** True when it came from a recurring master (so the UI can offer this/all). */
  recurring: boolean;
  alarms: Alarm[];
}

/**
 * Sanitize a box name into a folder segment. Mirrors the backend
 * `commands::projects::sanitize_name` so the frontend can preview the box-folder
 * path consistently.
 */
export function boxFolderName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function resolveProjectDirectory(project: ProjectEntry | null | undefined): string {
  if (!project) return "";
  if (project.directory) return project.directory;
  const match = /^(.*)[/\\]project\.json$/i.exec(project.local_file);
  return match?.[1] ?? "";
}

/**
 * Format a remote project's location as `user@host:remote_path` (the `user@`
 * prefix is dropped when no user is set). Port is intentionally omitted — this
 * is an at-a-glance display string, and `host:port:path` would be ambiguous.
 */
export function formatRemoteTarget(remote: RemoteSpec): string {
  return `${remote.user ? `${remote.user}@` : ""}${remote.host}:${remote.remote_path}`;
}

/**
 * The paired local working-copy ("mirror") path for a remote project, read from
 * the flattened `extra["mirror"]` field mirrored onto the entry. Returns null
 * when unset (legacy remote projects created before the mirror was persisted).
 */
export function resolveLocalMirror(project: ProjectEntry | null | undefined): string | null {
  const mirror = project?.mirror;
  return typeof mirror === "string" && mirror.trim() ? mirror : null;
}

/** Corner-style override for the whole app (`Settings.ui_corners`). Unset in
 *  settings = the active theme's own radius tokens. */
export type CornerStyle = "square" | "rounded";

/** The interface (`Settings.ui_style`): Classic, or Lantern beside it. */
export type UiStyle = "classic" | "lantern";
/** The interfaces in the Settings row's order. */
export const UI_STYLES: readonly UiStyle[] = ["classic", "lantern"];

export type Theme =
  | "system"
  | "fancy_dark"
  | "soft_dark"
  | "dark"
  | "light"
  | "fancy_light"
  | "light_lavender";

export const THEMES: { value: Theme; labelKey: TranslationKey }[] = [
  { value: "system", labelKey: "theme.name.system" },
  { value: "fancy_dark", labelKey: "theme.name.fancyDark" },
  { value: "soft_dark", labelKey: "theme.name.softDark" },
  { value: "dark", labelKey: "theme.name.dark" },
  { value: "light", labelKey: "theme.name.light" },
  { value: "fancy_light", labelKey: "theme.name.fancyLight" },
  { value: "light_lavender", labelKey: "theme.name.lightLavender" },
];

/** One saved look from the Theme Customizer (`Settings.ui_theme_presets`).
 *
 *  It stores everything the customizer can change, not just the token map: a
 *  palette built on top of Fancy Dark reads as somebody else's on Plain Light,
 *  so the base theme travels with it, and so do the accent (its own setting)
 *  and the corner style (the same window's knob). Loading one writes all four
 *  settings in a single patch. */
export interface ThemePreset {
  /** Stable id; the list is keyed and addressed by it, never by name. */
  id: string;
  name: string;
  /** The base theme the look sat on. Unset = leave the current one alone. */
  theme?: Theme;
  /** Accent override at save time; unset = the base theme's own accent. */
  accent?: string;
  /** Corner style at save time; unset = the base theme's own radii. */
  corners?: CornerStyle;
  /** Cursor pack at save time; unset = the system cursors. */
  cursor?: CursorPack;
  /** The per-token overrides, in `ui_theme_vars`' shape. */
  vars: Record<string, string>;
  /** Epoch ms the preset was written, for the "saved <date>" line. */
  saved?: number;
}
