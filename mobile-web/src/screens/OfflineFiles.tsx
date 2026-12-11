/**
 * The phone's offline files (`docs/mobile_offline_files_plan.md`): what the
 * viewer kept, sealed under the PIN and the lock's passkey together, opened
 * with the desktop or server down (the failure splash) or from This device.
 *
 * Both are asked every time: Open raises the passkey (fingerprint or screen
 * lock) for its PRF secret, then the PIN goes through the lock's own check
 * (`unlockLocal`, with its lockout), then the key pair opens
 * (`openOfflineFiles`); the first opening makes the key pair. The opened key
 * lives in this screen's memory only and is dropped when the screen closes or
 * the page is hidden. A browser whose passkey yields no PRF keeps nothing,
 * and the screen says so instead of asking.
 */
import { useEffect, useMemo, useState } from "react";
import { useT } from "../../../src/lib/i18n";
import { formatBytes } from "../../../src/lib/formatBytes";
import { isUntested } from "../../../src/lib/untested";
import { CloseIcon } from "../glyphs";
import { offlinePrfSupport, offlineTarget, openOfflineFiles, PrfUnavailable, validPin, type OfflinePrfSupport, type OfflineTarget } from "../localLock";
import { offlineStore, type OfflineItem, type OfflineSession } from "../offline/store";
import { WrongSecret } from "../offline/seal";
import { OutboxViewer } from "../components/OutboxViewer";
import { ConfirmSheet, type Confirm } from "../components/ConfirmSheet";
import { useBackLayer } from "../backStack";

type Open = { item: OfflineItem; bytes: ArrayBuffer };

export function OfflineFiles({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [session, setSession] = useState<OfflineSession | null>(null);
  const [items, setItems] = useState<OfflineItem[] | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  /** The passkey and salt Open asks with; `null` once this browser is known
   * to keep nothing, `undefined` while it is being read. */
  const [target, setTarget] = useState<OfflineTarget | null | undefined>(undefined);
  useBackLayer(onClose, open === null);
  useEffect(() => {
    let live = true;
    void offlineTarget().then((next) => { if (live) setTarget(next); }, () => { if (live) setTarget(null); });
    return () => { live = false; };
  }, [session]);

  // A hidden page forgets the opened key: back to the PIN on return.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      setSession(null);
      setItems(null);
      setOpen(null);
      setPin("");
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, []);

  const unlock = async () => {
    if (busy || !validPin(pin) || !target) return;
    setBusy(true);
    setError("");
    try {
      // The passkey is asked first thing in the tap; the first opening makes
      // the key pair, which turns keeping on.
      const opened = await openOfflineFiles(pin, target);
      setItems(await opened.list());
      setSession(opened);
    } catch (reason) {
      if (reason instanceof PrfUnavailable) setTarget(null);
      else setError(reason instanceof WrongSecret ? t("mobile.offline.otherPin") : reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPin("");
      setBusy(false);
    }
  };

  const view = async (item: OfflineItem) => {
    if (!session || opening) return;
    setOpening(item.id);
    setError("");
    const bytes = await session.read(item.id).catch(() => null);
    setOpening(null);
    if (bytes) setOpen({ item, bytes });
    else setError(t("mobile.offline.unreadable"));
  };

  const remove = async (item: OfflineItem) => {
    if (!session) return;
    await session.remove(item.id).catch(() => {});
    setItems((known) => known?.filter((other) => other.id !== item.id) ?? null);
  };

  const groups = useMemo(() => {
    const byProject = new Map<string, OfflineItem[]>();
    for (const item of items ?? []) {
      const label = item.project ?? t("mobile.offline.otherProject");
      byProject.set(label, [...(byProject.get(label) ?? []), item]);
    }
    return [...byProject.entries()];
  }, [items, t]);

  if (open) {
    const { item, bytes } = open;
    return <OutboxViewer scope={item.scope} file={{ name: item.name, kind: item.kind, size: item.size, modified: item.modified, ...(item.original ? { original: item.original } : {}) }}
      offline={{ bytes, layerProject: item.layerProject, place: item.place, folder: item.folder }} onClose={() => setOpen(null)} />;
  }

  return <section className="offline-files" role="dialog" aria-modal="true" aria-label={t("mobile.offline.title")}>
    <header className="offline-files-head">
      <button className="sheet-close" onClick={onClose} aria-label={t("common.close")}><CloseIcon size="1em" /></button>
      <h2>{t("mobile.offline.title")}{(isUntested("mobile.offline.splash") || isUntested("mobile.offline.keep") || isUntested("mobile.offline.pdf") || isUntested("mobile.offline.marks") || isUntested("mobile.offline.prf")) && <small className="untested"> {t("mobile.newTab.untested")}</small>}</h2>
      {session && items && items.length > 0
        ? <button className="outbox-action" onClick={() => setConfirm({ title: t("mobile.offline.deleteAllConfirm"), label: t("mobile.offline.deleteAll"), run: async () => { await session.removeAll().catch(() => {}); setItems([]); } })}>{t("mobile.offline.deleteAll")}</button>
        : <span className="sheet-close" aria-hidden="true" />}
    </header>
    {!session && target === null ? <div className="offline-files-pin">
      <p role="status">{t("mobile.offline.unavailable")}</p>
      <p className="local-unlock-note">{t("mobile.offline.note")}</p>
    </div> : !session ? <form className="offline-files-pin" onSubmit={(event) => { event.preventDefault(); void unlock(); }}>
      <p>{t("mobile.offline.pinHint")}</p>
      <label>{t("mobile.offline.pin")}<input className="code" type="password" inputMode="numeric" autoComplete="current-password" autoFocus maxLength={12} value={pin}
        onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" type="submit" disabled={busy || !validPin(pin) || !target}>{busy ? t("mobile.offline.checking") : t("mobile.offline.unlock")}</button>
      <p className="local-unlock-note">{t("mobile.offline.note")}</p>
    </form> : <div className="offline-files-list">
      {error && <p className="error" role="alert">{error}</p>}
      {items?.length === 0 && <p className="offline-files-empty">{t("mobile.offline.empty")}</p>}
      {groups.map(([project, rows]) => <section key={project}>
        <h3>{project}</h3>
        <ul className="option-list">
          {rows.map((item) => <li key={item.id} className="offline-files-row">
            <button onClick={() => void view(item)} disabled={opening !== null}>
              <span><strong>{item.shown}</strong><small>{opening === item.id ? t("mobile.offline.opening")
                : t("mobile.offline.openedOn", { size: formatBytes(item.size), when: new Date(item.openedAt).toLocaleString() })}</small></span>
            </button>
            <button className="offline-files-delete" onClick={() => void remove(item)} aria-label={t("mobile.offline.delete", { name: item.shown })}><CloseIcon size="1em" /></button>
          </li>)}
        </ul>
      </section>)}
    </div>}
    {confirm && <ConfirmSheet confirm={confirm} busy={false} onClose={() => setConfirm(null)} />}
  </section>;
}

/** This device's row: how much is kept, that the PIN and passkey turn it
 * on, or that this browser keeps nothing. */
export function OfflineFilesRow({ open, expanded }: { open: () => void; expanded: boolean }) {
  const t = useT();
  const [usage, setUsage] = useState<{ ready: boolean; count: number; bytes: number; support: OfflinePrfSupport } | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([offlineStore().ready(), offlineStore().usage(), offlinePrfSupport().catch((): OfflinePrfSupport => "unknown")])
      .then(([ready, { count, bytes }, support]) => { if (live) setUsage({ ready, count, bytes, support }); }, () => {});
    return () => { live = false; };
  }, [expanded]);
  return <li><button aria-haspopup="dialog" aria-expanded={expanded} onClick={open}>
    <span><strong>{t("mobile.offline.title")}{(isUntested("mobile.offline.device") || isUntested("mobile.offline.prf")) && <span className="untested">{t("mobile.newTab.untested")}</span>}</strong>
      <small>{usage === null ? "" : usage.ready ? t("mobile.offline.rowOn", { count: usage.count, size: formatBytes(usage.bytes) })
        : usage.support === "no" ? t("mobile.offline.rowUnavailable") : t("mobile.offline.rowOff")}</small></span>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
  </button></li>;
}

/** The failure splash's way in: shown only while files are kept. */
export function OfflineFilesButton({ open }: { open: () => void }) {
  const t = useT();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    void offlineStore().usage().then(({ count: kept }) => { if (live) setCount(kept); }, () => {});
    return () => { live = false; };
  }, []);
  if (!count) return null;
  return <button className="offline-files-open" onClick={open}>{t("mobile.offline.open", { count })}</button>;
}
