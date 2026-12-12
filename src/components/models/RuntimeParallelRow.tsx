import { useState } from "react";
import type { LocalRuntimeInfo } from "../../types";
import { useT } from "../../lib/i18n";
import { MAX_PARALLEL, errorKey, runtimeErrorCode, runtimeErrorDetail, setLocalRuntimeParallel } from "../../lib/agents/localRuntimes";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { Dropdown } from "../common/Dropdown";
import { UntestedTag } from "../common/UntestedTag";

const CHOICES = Array.from({ length: MAX_PARALLEL }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));

/**
 * How many requests one loaded model of this runtime answers at once
 * (`services::local_runtime::parallel`). Only saved here: a llama.cpp server
 * gets it when the app next starts it, an LM Studio model when it is next
 * loaded, which the line below says. The backend names it (`runtime.parallel`)
 * only for a runtime that takes it; the caller leaves the row out for a
 * llama.cpp server this app cannot start, where it would do nothing.
 */
export function RuntimeParallelRow({ runtime, onSaved }: { runtime: LocalRuntimeInfo; onSaved: () => void }) {
  const t = useT();
  const refresh = useLocalRuntimesStore((s) => s.refresh);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (value: string) => {
    const parallel = Number(value);
    if (parallel === runtime.parallel) return;
    setSaving(true);
    setError(null);
    try {
      await setLocalRuntimeParallel(runtime.id, parallel);
      await refresh();
      onSaved();
    } catch (err) {
      const key = errorKey(err);
      setError(key ? t(key) : (runtimeErrorDetail(err) ?? runtimeErrorCode(err)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="settings-card-row">
        <span>
          {t("localRuntime.parallel")} <UntestedTag id="localRuntime.parallel" />
        </span>
        <Dropdown
          value={String(runtime.parallel ?? 1)}
          options={CHOICES}
          ariaLabel={t("localRuntime.parallel")}
          disabled={saving}
          onChange={(v) => void save(v)}
        />
      </div>
      <p className="settings-help">
        {t("localRuntime.parallel.help")}{" "}
        {t(runtime.kind === "lmstudio" ? "localRuntime.parallel.whenLoaded" : "localRuntime.parallel.whenStarted")}
      </p>
      {error && (
        <p className="project-dialog-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
