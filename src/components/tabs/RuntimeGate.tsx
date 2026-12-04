import { useEffect, useRef, type ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { UntestedTag } from "../common/UntestedTag";

/**
 * The pane of a local-model tab that ran on a saved runtime other than Ollama
 * (`TabEntry.localRuntime`): its terminal mounts only once that runtime is
 * found in the saved list. A restored tab whose runtime was removed since shows
 * a card saying so and starts nothing — the backend would refuse the spawn
 * (`local_runtime_unknown`) and a tab opened on the wrong line is worse than
 * none. The list is read once when it has not been (the Models view and the
 * dropdown read it on demand; a restore may come first).
 *
 * Decided once per mount, on the way in: a runtime removed while its tab runs
 * must not unmount the live terminal (that would kill the agent), so once the
 * runtime has been found the children stay.
 */
export function RuntimeGate({ runtimeId, children }: { runtimeId: string; children: ReactNode }) {
  const t = useT();
  const loaded = useLocalRuntimesStore((s) => s.loaded);
  const present = useLocalRuntimesStore((s) => s.runtimes.some((r) => r.id === runtimeId));
  const refresh = useLocalRuntimesStore((s) => s.refresh);
  const passed = useRef(false);
  useEffect(() => {
    if (!loaded) void refresh();
  }, [loaded, refresh]);
  if (loaded && present) passed.current = true;
  if (passed.current) return <>{children}</>;
  return (
    <div className="center-placeholder" style={{ height: "100%" }} data-runtime-gate={loaded ? "removed" : "checking"}>
      <div className="center-placeholder-card">
        {loaded ? (
          <>
            <div className="center-placeholder-title">
              {t("localRuntime.removed.title")} <UntestedTag id="localRuntime.removed" />
            </div>
            <div className="center-placeholder-hint">{t("localRuntime.removed.hint", { runtime: runtimeId })}</div>
          </>
        ) : (
          <div className="center-placeholder-hint">{t("localRuntime.removed.checking")}</div>
        )}
      </div>
    </div>
  );
}
