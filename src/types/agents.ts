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
