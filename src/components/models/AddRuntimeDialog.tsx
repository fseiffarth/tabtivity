import { useEffect, useRef, useState } from "react";
import type {
  LocalRuntimeInfo,
  LocalRuntimeKind,
  LocalRuntimeProbe,
  RuntimeAnswer,
  RuntimeInstallOffer,
  RuntimeMachine,
} from "../../types";
import { useT } from "../../lib/i18n";
import {
  INSTALLABLE_KINDS,
  OFFERED_KINDS,
  SUGGESTED_ADDRESS,
  errorKey,
  installAddress,
  kindLabelKey,
  knownOf,
  localRuntimeInstallOffer,
  probeLocalRuntimeUrl,
  runtimeErrorCode,
  runtimeErrorDetail,
  whyKey,
} from "../../lib/agents/localRuntimes";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { Dropdown } from "../common/Dropdown";
import { DialogShell } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { AddHostRuntimeForm } from "./AddHostRuntimeForm";

/**
 * "Add runtime…". First **Where**: this computer or a connected machine
 * (`AddHostRuntimeForm`, `docs/remote_runtime_chat_plan_part3.md` §B.1).
 *
 * On this computer: pick a kind, type the address, Probe it (nothing is
 * saved), then Add. The address field is pre-filled with the kind's documented
 * default only while the user has not typed one (plan decision 10): a
 * suggestion, never a rule — the user's value wins and survives a change of
 * kind. Add does not dial; Probe is a separate, optional step. **Install &
 * add** (a kind the backend offers an install for here) saves it the same way
 * and asks its tab to run the sandboxed install (`useRuntimeProcess`), an empty
 * address taking `installAddress`.
 *
 * `machine` (the + menu's "more machines" row, a Find dialog's door) opens it
 * on a connected machine with that machine chosen.
 */
export function AddRuntimeDialog({
  onClose,
  onAdded,
  machine,
}: {
  onClose: () => void;
  onAdded: (runtime: LocalRuntimeInfo) => void;
  machine?: RuntimeMachine;
}) {
  const t = useT();
  const [where, setWhere] = useState<"local" | "machine">(machine ? "machine" : "local");
  const add = useLocalRuntimesStore((s) => s.add);
  const requestInstall = useLocalRuntimesStore((s) => s.requestInstall);
  const [kind, setKind] = useState<LocalRuntimeKind>("lmstudio");
  const [address, setAddress] = useState(SUGGESTED_ADDRESS.lmstudio ?? "");
  const edited = useRef(false);
  const [name, setName] = useState("");
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<{ ok: LocalRuntimeProbe } | { error: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [offer, setOffer] = useState<RuntimeAnswer<RuntimeInstallOffer> | null>(null);
  const installable = INSTALLABLE_KINDS.includes(kind);

  // The install offer of the picked kind: no network, only what the backend can do here.
  useEffect(() => {
    setOffer(null);
    if (!installable) return;
    let alive = true;
    localRuntimeInstallOffer(kind)
      .then((answer) => alive && setOffer(answer))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [kind, installable]);

  const wording = (err: unknown) => {
    const key = errorKey(err);
    const detail = runtimeErrorDetail(err);
    const base = key ? t(key) : runtimeErrorCode(err);
    return detail && !key ? detail : base;
  };

  const pickKind = (next: LocalRuntimeKind) => {
    setKind(next);
    setProbe(null);
    if (!edited.current) setAddress(SUGGESTED_ADDRESS[next] ?? "");
  };

  const doProbe = async () => {
    setProbing(true);
    setProbe(null);
    try {
      setProbe({ ok: await probeLocalRuntimeUrl(kind, address.trim()) });
    } catch (err) {
      setProbe({ error: wording(err) });
    } finally {
      setProbing(false);
    }
  };

  const doAdd = async (install = false) => {
    setAdding(true);
    setAddError(null);
    try {
      const baseUrl = address.trim() || (install ? installAddress(kind) : "");
      const info = await add({ kind, baseUrl, label: name.trim() || null });
      if (install) requestInstall(info.id);
      onAdded(info);
    } catch (err) {
      setAddError(wording(err));
      setAdding(false);
    }
  };

  const probeLine = (() => {
    if (!probe) return null;
    if ("error" in probe) return probe.error;
    const engine = knownOf(probe.ok.engine);
    const count = knownOf(probe.ok.modelCount);
    const head = engine
      ? engine.version
        ? t("localRuntime.engineVersion", { engine: engine.engine, version: engine.version })
        : engine.engine
      : t("localRuntime.probe.answered");
    return count === null ? head : `${head} · ${t("localRuntime.modelCount", { count })}`;
  })();
  const busy = probing || adding;
  const canSubmit = address.trim() !== "" && !busy;
  const kindName = t(kindLabelKey(kind)!);
  const installTitle =
    offer?.state === "known"
      ? offer.value.version
        ? t("localRuntime.install.title", { kind: kindName, version: offer.value.version })
        : t("localRuntime.install.titleUnpinned", { kind: kindName })
      : offer?.state === "unsupported"
        ? (whyKey(offer.value) ? t(whyKey(offer.value)!) : offer.value)
        : undefined;

  const whereSwitch = (
    <div className="runtime-add-where">
      <span>{t("localRuntime.where.label")}</span>
      <div className="seg" role="group" aria-label={t("localRuntime.where.label")}>
        {(["local", "machine"] as const).map((w) => (
          <button
            key={w}
            type="button"
            className={where === w ? "active" : ""}
            aria-pressed={where === w}
            disabled={busy}
            onClick={() => setWhere(w)}
          >
            {w === "local" ? t("localRuntime.where.thisComputer") : t("localRuntime.where.connected")}
          </button>
        ))}
      </div>
      {where === "machine" && <UntestedTag id="localRuntime.hostAdd" />}
    </div>
  );

  if (where === "machine") {
    return (
      <DialogShell frame="project-dialog" scroll title={t("localRuntime.add.title")} onDismiss={onClose}>
        {whereSwitch}
        <AddHostRuntimeForm initialMachine={machine} onClose={onClose} onAdded={onAdded} />
      </DialogShell>
    );
  }

  return (
    <DialogShell frame="project-dialog" scroll title={t("localRuntime.add.title")} onDismiss={onClose}>
      {whereSwitch}
      <div className="project-dialog-path">
        {t("localRuntime.add.desc")} <UntestedTag id="localRuntime.add" />
      </div>
      <label>
        {t("localRuntime.add.kind")}
        <Dropdown
          value={kind}
          ariaLabel={t("localRuntime.add.kind")}
          options={OFFERED_KINDS.map((k) => ({ value: k, label: t(kindLabelKey(k)!) }))}
          disabled={busy}
          onChange={(v) => pickKind(v as LocalRuntimeKind)}
        />
      </label>
      <label>
        {t("localRuntime.address")}
        <input
          type="text"
          value={address}
          autoFocus
          spellCheck={false}
          disabled={busy}
          maxLength={512}
          placeholder={t("localRuntime.add.placeholder")}
          onChange={(e) => {
            edited.current = true;
            setAddress(e.target.value);
            setProbe(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canSubmit) {
              e.preventDefault();
              void doAdd();
            }
          }}
        />
      </label>
      <p className="settings-help">
        {SUGGESTED_ADDRESS[kind]
          ? t("localRuntime.add.suggested", { address: SUGGESTED_ADDRESS[kind]! })
          : t("localRuntime.add.noSuggestion")}
      </p>
      <label>
        {t("localRuntime.add.name")}
        <input
          type="text"
          value={name}
          disabled={busy}
          maxLength={48}
          placeholder={t(kindLabelKey(kind)!)}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {kind === "openai_compat" && <p className="settings-help">{t("localRuntime.notVerifiedLocalTitle")}</p>}
      {kind === "omlx" && (
        <p className="settings-help">
          {t("localRuntime.omlx.addHelp")} <UntestedTag id="localRuntime.omlx" />
        </p>
      )}
      {probeLine && (
        <p
          className={"error" in (probe ?? {}) ? "project-dialog-error" : "settings-help"}
          role={"error" in (probe ?? {}) ? "alert" : "status"}
        >
          {probeLine}
        </p>
      )}
      {addError && (
        <p className="project-dialog-error" role="alert">
          {addError}
        </p>
      )}
      <div className="project-dialog-actions">
        <button type="button" onClick={onClose} disabled={adding}>
          {t("common.cancel")}
        </button>
        <button type="button" disabled={!canSubmit} onClick={() => void doProbe()}>
          {probing ? t("localRuntime.add.probing") : t("localRuntime.add.probe")}
        </button>
        {installable && (
          <button
            type="button"
            disabled={busy || offer?.state !== "known"}
            title={installTitle}
            onClick={() => void doAdd(true)}
          >
            {t("localRuntime.add.installAndAdd")}
          </button>
        )}
        {installable && <UntestedTag id="localRuntime.addInstall" />}
        <button type="button" className="btn-primary" disabled={!canSubmit} onClick={() => void doAdd()}>
          {t("common.add")}
        </button>
      </div>
    </DialogShell>
  );
}
