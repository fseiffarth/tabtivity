import { useEffect } from "react";
import { useT } from "../../lib/i18n";
import { formatTps, speedDetail, speedErrorKey, speedKey } from "../../lib/agents/modelSpeed";
import { useModelSpeed, useModelSpeedsStore } from "../../stores/modelSpeeds";
import { UntestedTag } from "../common/UntestedTag";

/**
 * The speed test's two pieces, shared by Ollama's model cards and the runtime
 * rows (`services::model_speed`): the chip with the model's last result, and
 * the Test speed button. Each surface passes its own chip/button class, so
 * they match the facts and verbs beside them.
 */

/** Read the kept results once per mount of a surface that shows them. */
export function useModelSpeedsOnShow(active: boolean) {
  const refresh = useModelSpeedsStore((s) => s.refresh);
  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);
}

/** `42 t/s`, the full figures on hover. Nothing until the model was tested. */
export function SpeedChip({ model, runtimeId, className }: { model: string; runtimeId?: string | null; className: string }) {
  const t = useT();
  const sample = useModelSpeed(model, runtimeId);
  const rate = formatTps(sample?.genTps);
  if (!sample || !rate) return null;
  return (
    <span className={`${className} model-speed-chip`} title={speedDetail(sample, t)}>
      {rate}
      <UntestedTag id="modelSpeed.chip" />
    </span>
  );
}

/** Test speed: one at a time across the window, its failure said on the button. */
export function SpeedTestButton({ model, runtimeId, className }: { model: string; runtimeId?: string | null; className: string }) {
  const t = useT();
  const key = speedKey(runtimeId, model);
  const testing = useModelSpeedsStore((s) => s.testing);
  const error = useModelSpeedsStore((s) => s.errors[key]);
  const test = useModelSpeedsStore((s) => s.test);
  const mine = testing === key;
  const failed = error !== undefined && !mine;
  const title = failed
    ? `${t(speedErrorKey(error))}${String(error) ? `\n${String(error)}` : ""}`
    : t("modelSpeed.testTitle", { name: model });
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={testing !== null}
        title={title}
        onClick={() => void test(model, runtimeId)}
      >
        {mine ? t("modelSpeed.testing") : failed ? t("modelSpeed.retry") : t("modelSpeed.test")}
      </button>
      <UntestedTag id="modelSpeed.test" />
    </>
  );
}
