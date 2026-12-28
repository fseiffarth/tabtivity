import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { useT } from "../../lib/i18n";
import { GIT_PUSH_MCP_CHANGED, chooseCiAutopilotUntil, formatAutopilotUntil, setCiAutopilot } from "../../lib/ciAutopilot";
import type { GitCiAutopilot } from "../../types";
import { useDialogs } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";

const OFF: GitCiAutopilot = { on: false, until: null };

/** A project's autopilot state: read on mount, on the lane's change event and
 *  again when it runs out, so the chip never outlives its expiry. */
export function useCiAutopilot(projectId: string): [GitCiAutopilot, (next: GitCiAutopilot) => void] {
  const [state, setState] = useState<GitCiAutopilot>(OFF);
  const accept = useCallback((next: GitCiAutopilot | null | undefined) => {
    setState(next?.on && next.until && Date.parse(next.until) > Date.now() ? next : OFF);
  }, []);
  const refresh = useCallback(() => {
    void invoke<GitCiAutopilot>("git_autopilot_get", { projectId }).then(accept).catch(() => setState(OFF));
  }, [projectId, accept]);
  useEffect(() => {
    refresh();
    return subscribeTauri(() => listen(GIT_PUSH_MCP_CHANGED, refresh));
  }, [refresh]);
  useEffect(() => {
    if (!state.until) return;
    const timer = window.setTimeout(() => setState(OFF), Math.max(0, Date.parse(state.until) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [state.until]);
  return [state, accept];
}

/** The git-lane card list's switch: a button while off, the "CI autopilot on"
 *  chip with its expiry and a way off while on. */
export function CiAutopilotBar({ projectId }: { projectId: string }) {
  const t = useT();
  const [state, accept] = useCiAutopilot(projectId);
  const { chooseOption, promptText, dialogs } = useDialogs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (until: string | null) => {
    setBusy(true);
    setError("");
    try { accept(await setCiAutopilot(projectId, until)); }
    catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  const turnOn = async () => {
    const until = await chooseCiAutopilotUntil(chooseOption, promptText, t);
    if (until) await save(until);
  };
  return <div className="git-push-proposal-head" onClick={(event) => event.stopPropagation()}>
    {state.on && state.until ? <>
      <span className="agent-schedule-pill">{t("ciAutopilot.chip", { time: formatAutopilotUntil(state.until) })}</span>
      <button className="settings-btn sm" type="button" disabled={busy} onClick={() => void save(null)}>{t("ciAutopilot.turnOff")}</button>
    </> : <button className="settings-btn sm" type="button" disabled={busy} title={t("ciAutopilot.hint")} onClick={() => void turnOn()}>{t("ciAutopilot.turnOn")}</button>}
    <UntestedTag id="gitPushMcp.ciWatch" />
    {error && <small role="alert">{error}</small>}
    {dialogs}
  </div>;
}
