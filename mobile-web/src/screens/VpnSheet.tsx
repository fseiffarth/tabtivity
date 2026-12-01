import { useCallback, useEffect, useRef, useState } from "react";
import { CloseIcon } from "../glyphs";
import { ApiError, getVpn, vpnAction, type TabRow, type VpnList, type VpnRow } from "../api";
import { useVisiblePoll } from "../visiblePoll";
import { isUntested } from "../../../src/lib/untested";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { useBackLayer } from "../backStack";

/** How often the open sheet reads the tunnels' states. */
const POLL_MS = 3_000;

function codeOf(reason: unknown): string {
  return reason instanceof ApiError ? reason.code : "request_failed";
}

/** The sentence for a refused action, or for a list that could not be read. */
function failureKey(code: string): TranslationKey {
  switch (code) {
    case "desktop_unavailable": return "mobile.vpn.needsWindow";
    case "vpn_disabled": return "mobile.vpn.disabled";
    case "not_found": case "unknown_request": case "malformed_response": return "mobile.vpn.needsUpdate";
    case "shells_off": return "mobile.vpn.shellsOff";
    case "needs_login": return "mobile.vpn.needsLogin";
    case "already_up": return "mobile.vpn.alreadyUp";
    case "reconnecting": return "mobile.vpn.reconnectingAlready";
    case "connect_unavailable": return "mobile.vpn.connectUnavailable";
    default: return "mobile.vpn.failed";
  }
}

/**
 * The desktop's OpenVPN tunnels, from the phone: each stored config's state,
 * Connect for one that is down and Restart for one that is up but stuck. On
 * Linux and macOS a connect opens a terminal that asks for the computer
 * password; a restart asks for nothing. A tunnel reroutes the whole computer,
 * so only one is ever started, and disconnecting stays on the desktop.
 */
export function VpnSheet({ onClose, onTab }: {
  onClose: () => void;
  /** The root-console tab a connect opened. */
  onTab: (tab: TabRow) => void;
}) {
  useBackLayer(onClose);
  const t = useT();
  const [list, setList] = useState<VpnList | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; key: TranslationKey } | null>(null);
  /** Kept until an action is answered, so a resent one finds the tab it made. */
  const keys = useRef(new Map<string, string>());
  const reading = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      reading.current?.abort();
    };
  }, []);

  const load = useCallback(async () => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    try {
      const next = await getVpn(controller.signal);
      if (controller.signal.aborted) return;
      setList(next);
      setFailure(null);
    } catch (reason) {
      if (!controller.signal.aborted) setFailure(reason instanceof ApiError && reason.status === 404 ? "not_found" : codeOf(reason));
    }
  }, []);
  useVisiblePoll(() => void load(), POLL_MS, { enabled: !pending }, [load, pending]);

  const act = async (action: "connect" | "restart", row: VpnRow) => {
    if (pending) return;
    setPending(row.id);
    setError(null);
    reading.current?.abort();
    const slot = `${action}:${row.id}`;
    const key = keys.current.get(slot) ?? crypto.randomUUID();
    keys.current.set(slot, key);
    try {
      const answer = await vpnAction(action, row.id, key);
      keys.current.delete(slot);
      if (!alive.current) return;
      if ("tab" in answer) onTab(answer.tab);
      else setList(answer);
    } catch (reason) {
      // No answer, or a tab still coming up: the same key finds it next time.
      const unanswered = reason instanceof ApiError && (reason.status === 0 || reason.status >= 503);
      if (!unanswered) keys.current.delete(slot);
      if (alive.current) setError({ id: row.id, key: failureKey(codeOf(reason)) });
    } finally {
      if (alive.current) setPending(null);
    }
  };

  const blocked = !!failure && failure !== "request_failed";
  const live = list?.configs.some((row) => row.state === "connected" || row.state === "reconnecting") ?? false;
  const stateText = (row: VpnRow): string => {
    if (row.state !== "off") return t(`mobile.vpn.state.${row.state}`);
    return row.ended ? t("mobile.vpn.ended", { reason: t(`vpnIndicator.endReason.${row.ended}`) }) : t("mobile.vpn.state.off");
  };
  return <div className="sheet-backdrop" role="presentation" onClick={onClose}>
    <section className="option-sheet local-models-sheet" role="dialog" aria-modal="true" aria-label={t("mobile.vpn.title")} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grip" aria-hidden="true" />
      <header>
        <button className="sheet-close" onClick={onClose} aria-label={t("common.close")}><CloseIcon size="1em" /></button>
        <h2>{t("mobile.vpn.title")}{isUntested("mobile.vpn") && <small>{t("mobile.newTab.untested")}</small>}</h2>
        <span className="sheet-close" aria-hidden="true" />
      </header>
      {failure
        ? <p className="sheet-note error" role="alert">{t(failureKey(failure))}</p>
        : !list && <p className="sheet-note" role="status">{t("mobile.vpn.loading")}</p>}
      {list && !blocked && <ul className="option-list files-list local-models-list">{list.configs.map((row) => {
        const connect = !live && (row.state === "off" || row.state === "connecting") && (list.connect === "direct" || list.connect === "terminal");
        const action = connect ? "connect" as const : row.can_restart ? "restart" as const : null;
        return <li key={row.id}>
          <div className="local-model-info">
            <strong>{row.name}</strong>
            <small>{stateText(row)}</small>
          </div>
          {action && <button
            className="files-share"
            disabled={!!pending}
            aria-label={t(action === "connect" ? "mobile.vpn.connectNamed" : "mobile.vpn.restartNamed", { name: row.name })}
            onClick={() => void act(action, row)}
          >{t(action === "connect" ? "mobile.vpn.connect" : "mobile.vpn.restart")}</button>}
          {error?.id === row.id && <p className="files-share-error" role="alert">{t(error.key)}</p>}
        </li>;
      })}</ul>}
      {list && !blocked && <>
        {list.connect === "terminal" && !live && <p className="sheet-note">{t("mobile.vpn.terminalNote")}</p>}
        {list.connect === "shells_off" && <p className="sheet-note">{t("mobile.vpn.shellsOff")}</p>}
        {list.connect === "unavailable" && <p className="sheet-note">{t("mobile.vpn.connectUnavailable")}</p>}
        <p className="sheet-note">{t("mobile.vpn.note")}</p>
      </>}
    </section>
  </div>;
}

/** Home's **VPN** row: the tunnel's word, and the sheet. Drawn where the
 * desktop has a VPN config and this phone may open the root console. */
export function VpnSection({ vpn, onTab }: { vpn: "up" | "down"; onTab: (tab: TabRow) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return <>
    <section className="phone-settings local-models-home" aria-labelledby="vpn-heading">
      <h2 id="vpn-heading">{t("mobile.vpn.title")}</h2>
      <ul className="option-list">
        <li><button aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          <span><strong>{t("mobile.vpn.row")}{isUntested("mobile.vpn") && <span className="untested">{t("mobile.newTab.untested")}</span>}</strong><small>{t(vpn === "up" ? "mobile.home.vpnUp" : "mobile.home.vpnDown")}</small></span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button></li>
      </ul>
    </section>
    {open && <VpnSheet onClose={() => setOpen(false)} onTab={(tab) => { setOpen(false); onTab(tab); }} />}
  </>;
}
