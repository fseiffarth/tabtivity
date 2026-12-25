import { ApiError, api, postFile, reloadIfApplied } from "./core";
import type { TabRow } from "./rows";

/** The host reads these display preferences from desktop settings on each
 * probe: the untested pills, the desktop's theme for a phone that follows it,
 * the sections the desktop keeps this phone out of (absent from an older
 * host: none) and the desktop's AI switch (`ai_off`, absent: on); the
 * desktop's name and the desktops it is linked with, for the switcher
 * (`shell/linkedDesktops.ts` checks every entry; absent from an older host). */
export function getMobileStatus(): Promise<{ show_untested_tags?: boolean; color_scheme?: string; /** The desktop's interface, `"classic"` or `"lantern"`; absent from an older host. */ ui_style?: string; hidden_sections?: string[]; ai_off?: boolean; host?: string; linked_desktops?: unknown; /** The desktop machine's OpenVPN tunnel, `"up"` or `"down"`; null or absent when it has no VPN config (or from an older host). */ vpn?: unknown; /** Which sign-in launch the desktop's CLI versions allow (`src/lib/agents/signInLaunch.ts`'s `SignInWays`); absent from an older host, which is today's launch. */ sign_in_ways?: unknown }> {
  return api("/api/v1/status");
}

/** A file the phone sent to the desktop's global inbox: its stored name and
 * size only — it belongs to no project, so there is nothing to reference. */
export interface DesktopInboxFile { name: string; size: number }

/** `POST /api/v1/inbox` — **Send to desktop**: the file lands in the desktop's
 * own inbox (`<state_dir>/inbox/`), not in any project, and the desktop's
 * header lists it. */
export async function uploadToDesktop(file: Blob, name: string): Promise<DesktopInboxFile> {
  const [status, body] = await postFile<{ file?: DesktopInboxFile }>(`/api/v1/inbox?name=${encodeURIComponent(name)}`, file);
  if (!body?.file?.name) throw new ApiError(status, "malformed_response");
  return body.file;
}

/** The desktop's Ollama server as `GET /api/v1/local-models` reports it. */
export type LocalModelServer = "running" | "starting" | "stopped" | "unreachable" | "not_installed";
export type LocalModelState = "idle" | "loading" | "loaded" | "failed";

/** One installed Ollama model on the desktop. The residency fields
 * (`loaded_size`, `vram`, `pinned`, `expires_in`) come only while `loaded`;
 * an absent one is unknown, never zero. */
export interface LocalModelRow {
  name: string;
  size: number;
  parameter_size: string | null;
  quantization: string | null;
  state: LocalModelState;
  loaded_size?: number;
  vram?: number;
  pinned?: boolean;
  expires_in?: number | null;
  /** The model the phone's ＋ "Local model" group drives. */
  for_tabs: boolean;
  /** An Ollama cloud model: listed, never loaded or unloaded. */
  remote: boolean;
}
export interface LocalModelList {
  server: LocalModelServer;
  can_start: boolean;
  start_failed: boolean;
  models: LocalModelRow[];
  /** The desktop's saved runtimes besides Ollama; absent when it has none. */
  runtimes?: LocalRuntimeRow[];
}
export type LocalRuntimeState = "running" | "down" | "refused" | "unavailable";
/** `unknown`: the runtime does not say what is in memory. */
export type LocalRuntimeModelState = "unknown" | "idle" | "loading" | "loaded" | "failed";
export interface LocalRuntimeModelRow { name: string; size?: number; context_length?: number; state: LocalRuntimeModelState }
/** A runtime by its `rt-…` id and name (empty: name its kind), with its kind and state as codes. `can_load` / `load_why`: whether Load and Unload work, and why not. */
export interface LocalRuntimeRow { id: string; label: string; kind: string; state: LocalRuntimeState; can_load: boolean; load_why?: string; models: LocalRuntimeModelRow[] }
export type LocalModelAction = "load" | "unload" | "start";

const LOCAL_MODEL_SERVERS: readonly string[] = ["running", "starting", "stopped", "unreachable", "not_installed"];
const LOCAL_MODEL_STATES: readonly string[] = ["idle", "loading", "loaded", "failed"];
const LOCAL_RUNTIME_STATES: readonly string[] = ["running", "down", "refused", "unavailable"];
const LOCAL_RUNTIME_MODEL_STATES: readonly string[] = ["unknown", "idle", "loading", "loaded", "failed"];

/** The runtimes of a list answer, rebuilt field by field; a malformed entry is dropped. */
function normalizeRuntimes(value: unknown): LocalRuntimeRow[] {
  if (!Array.isArray(value)) return [];
  const rows: LocalRuntimeRow[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.id !== "string" || !/^rt-[a-z0-9]{4,32}$/.test(raw.id)) continue;
    const state = (LOCAL_RUNTIME_STATES.includes(raw.state as string) ? raw.state : "unavailable") as LocalRuntimeState;
    const models: LocalRuntimeModelRow[] = [];
    for (const model of Array.isArray(raw.models) ? raw.models : []) {
      const row = (model ?? {}) as Record<string, unknown>;
      if (typeof row.name !== "string" || !row.name) continue;
      const size = finiteNumber(row.size);
      const context = finiteNumber(row.context_length);
      models.push({
        name: row.name,
        ...(size ? { size } : {}),
        ...(context ? { context_length: context } : {}),
        state: (LOCAL_RUNTIME_MODEL_STATES.includes(row.state as string) ? row.state : "unknown") as LocalRuntimeModelState,
      });
    }
    const canLoad = state === "running" && raw.can_load === true;
    rows.push({
      id: raw.id,
      label: typeof raw.label === "string" ? raw.label : "",
      kind: typeof raw.kind === "string" ? raw.kind : "other",
      state,
      can_load: canLoad,
      ...(state === "running" && !canLoad ? { load_why: typeof raw.load_why === "string" ? raw.load_why : "unsupported" } : {}),
      models: state === "running" ? models : [],
    });
  }
  return rows;
}

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const shortText = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** The list as the phone draws it, or null for a body that is not one — an
 * older sidecar's catch-all answer must hide the feature, not draw an empty
 * list. Unknown states read as `idle` / `unreachable`, as the sidecar forces. */
export function normalizeLocalModels(body: unknown): LocalModelList | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  if (typeof raw.server !== "string" || !Array.isArray(raw.models)) return null;
  const models: LocalModelRow[] = [];
  for (const entry of raw.models) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.name !== "string" || !row.name) continue;
    const state = (LOCAL_MODEL_STATES.includes(row.state as string) ? row.state : "idle") as LocalModelState;
    const model: LocalModelRow = {
      name: row.name,
      size: finiteNumber(row.size) ?? 0,
      parameter_size: shortText(row.parameter_size),
      quantization: shortText(row.quantization),
      state,
      for_tabs: row.for_tabs === true,
      remote: row.remote === true,
    };
    if (state === "loaded") {
      model.loaded_size = finiteNumber(row.loaded_size);
      model.vram = finiteNumber(row.vram);
      model.pinned = row.pinned === true;
      model.expires_in = finiteNumber(row.expires_in) ?? null;
    }
    models.push(model);
  }
  const server = (LOCAL_MODEL_SERVERS.includes(raw.server) ? raw.server : "unreachable") as LocalModelServer;
  const runtimes = normalizeRuntimes(raw.runtimes);
  return { server, can_start: raw.can_start === true && server === "stopped", start_failed: raw.start_failed === true, models, ...(runtimes.length ? { runtimes } : {}) };
}

/** The local-models routes wait on the window, which may first ask Ollama
 * about every model (`/api/show`): 2 s connect + the default 10 s
 * `response_timeout`, so the phone holds out past the sidecar's own answer
 * (`MobileApiDeadlines.test.ts`) and reads its `503` rather than guessing. */
export const LOCAL_MODELS_TIMEOUT = 15_000;

/** One OpenVPN config of the desktop's, as `GET /api/v1/vpn` lists it. */
export interface VpnRow {
  id: string;
  name: string;
  state: "off" | "connecting" | "connected" | "reconnecting";
  can_restart: boolean;
  /** Why the tunnel ended on its own, as one of the desktop's reason words. */
  ended: "inactive" | "ping_exit" | "session_timeout" | "auth" | "server_halt" | "unknown" | null;
}
/** `connect`: how a connect would run. `terminal` opens a tab for the computer
 * password; `shells_off` is that with this phone's shells off. */
export interface VpnList {
  connect: "direct" | "terminal" | "shells_off" | "unavailable";
  configs: VpnRow[];
}

const VPN_STATES: readonly unknown[] = ["off", "connecting", "connected", "reconnecting"];
const VPN_ENDS: readonly unknown[] = ["inactive", "ping_exit", "session_timeout", "auth", "server_halt", "unknown"];
const VPN_WAYS: readonly unknown[] = ["direct", "terminal", "shells_off", "unavailable"];

/** The list as the phone draws it, or null for a body that is not one. */
export function normalizeVpn(body: unknown): VpnList | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  if (!Array.isArray(raw.configs)) return null;
  const configs = raw.configs.flatMap((entry): VpnRow[] => {
    const row = (entry ?? {}) as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id || typeof row.name !== "string") return [];
    return [{
      id: row.id,
      name: row.name,
      state: (VPN_STATES.includes(row.state) ? row.state : "off") as VpnRow["state"],
      can_restart: row.can_restart === true,
      ended: (VPN_ENDS.includes(row.ended) ? row.ended : null) as VpnRow["ended"],
    }];
  });
  return { connect: (VPN_WAYS.includes(raw.connect) ? raw.connect : "unavailable") as VpnList["connect"], configs };
}

/** The sidecar asks the window for the list and then for the action (2 s
 * connect + 10 s `response_timeout` each), and a connect that opened a tab
 * polls the catalog for up to 5 s more (`vpn_mutate` in `host.rs`). */
export const VPN_TIMEOUT = 35_000;

/** `GET /api/v1/vpn` — the desktop's OpenVPN configs. `403 vpn_disabled` for a
 * phone without the root console, `503 desktop_unavailable` with no window. */
export async function getVpn(signal?: AbortSignal): Promise<VpnList> {
  const list = normalizeVpn(await api("/api/v1/vpn", { signal }, VPN_TIMEOUT));
  if (!list) throw new ApiError(200, "malformed_response");
  return list;
}

/** `POST /api/v1/vpn` — connect or restart one tunnel. Answers the fresh list,
 * or the root-console tab a connect asks for the computer password in. */
export async function vpnAction(action: "connect" | "restart", id: string, idempotencyKey: string): Promise<VpnList | { tab: TabRow }> {
  const body = await api<{ tab?: TabRow }>("/api/v1/vpn", { method: "POST", body: JSON.stringify({ action, id, idempotency_key: idempotencyKey }) }, VPN_TIMEOUT);
  if (body?.tab?.id) return { tab: body.tab };
  const list = normalizeVpn(body);
  if (!list) throw new ApiError(200, "malformed_response");
  return list;
}

async function localModelsBody(write: Promise<unknown>): Promise<LocalModelList> {
  const list = normalizeLocalModels(await write);
  if (!list) throw new ApiError(200, "malformed_response");
  return list;
}

/** `GET /api/v1/local-models` — the Ollama models installed on the desktop.
 * `403 local_models_disabled` with the desktop's switch off, `404` from a
 * sidecar older than the feature, `503 desktop_unavailable` with no window. */
export function getLocalModels(signal?: AbortSignal): Promise<LocalModelList> {
  return localModelsBody(api("/api/v1/local-models", { signal }, LOCAL_MODELS_TIMEOUT));
}

/** `POST /api/v1/local-models` — load or unload one model (of a saved runtime
 * besides Ollama, with its `runtime` id), or start Ollama. There is no
 * download, update, delete, start or stop of a runtime: the sidecar refuses any
 * other action. Answers the fresh list; a load or start then runs on in the
 * desktop window, followed by polling. A write the window made whose list
 * could not be relayed reads the list again (`reloadIfApplied`). */
export function localModelAction(action: LocalModelAction, model?: string, runtime?: string): Promise<LocalModelList> {
  const body = action === "start" ? { action } : runtime ? { action, model, runtime } : { action, model };
  return reloadIfApplied(
    localModelsBody(api("/api/v1/local-models", { method: "POST", body: JSON.stringify(body) }, LOCAL_MODELS_TIMEOUT)),
    () => getLocalModels(),
  );
}
