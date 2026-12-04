import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { LocalRuntimeInfo, RuntimeAnswer, RuntimeModel } from "../../types";
import { useT, type TranslationKey } from "../../lib/i18n";
import {
  errorKey,
  loadRuntimeModel,
  runtimeErrorCode,
  runtimeErrorDetail,
  unloadRuntimeModel,
  whyKey,
} from "../../lib/agents/localRuntimes";
import { UntestedTag } from "../common/UntestedTag";
import type { RuntimeRowActions } from "./RuntimeModelRows";

/**
 * Load / Unload on a runtime's model rows (`docs/local_runtimes_plan.md`,
 * Design → Frontend): an awaited command with its own busy state (a runtime's
 * load is not an Ollama progress event), the runtime's own reason on a disabled
 * button where it cannot, and the residency read again after every attempt —
 * a failed one too, since "took the request, state not reached" is exactly the
 * case where the list is the truth.
 *
 * The state lives in the surface (the dropdown block, the panel), not in the
 * row: a row moves between Running and On disk when the list is read again,
 * which would drop a row's own busy state and error mid-attempt.
 */

type Verb = "load" | "unload";

/** `record` without `key`. */
function without<V>(record: Record<string, V>, key: string): Record<string, V> {
  const next = { ...record };
  delete next[key];
  return next;
}

/** What a surface needs to draw and run the controls of one runtime. */
export interface RuntimeLoadState {
  /** The runtime's own answer to "can a model be loaded from here"; null before it was read. */
  load: RuntimeAnswer<null> | null;
  /** Read the models and residency again. */
  refresh: () => void;
}

/**
 * The `renderActions` of a runtime's rows with Load/Unload in front of `extra`
 * (the slot "Open with …" will use). Draws nothing until the runtime has said
 * whether it can load.
 */
export function useRuntimeLoadControls(
  runtime: LocalRuntimeInfo,
  state: RuntimeLoadState,
  layout: "menu" | "panel",
  extra?: RuntimeRowActions,
): RuntimeRowActions {
  const t = useT();
  const [busy, setBusy] = useState<Record<string, Verb>>({});
  const [failed, setFailed] = useState<Record<string, { text: string; detail?: string }>>({});
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { refresh } = state;
  const id = runtime.id;

  const run = useCallback(
    async (model: string, verb: Verb) => {
      setBusy((b) => ({ ...b, [model]: verb }));
      setFailed((f) => without(f, model));
      try {
        const answer = await (verb === "load" ? loadRuntimeModel(id, model) : unloadRuntimeModel(id, model));
        if (answer.state === "unsupported" && alive.current) {
          const key = whyKey(answer.value);
          setFailed((f) => ({ ...f, [model]: { text: key ? t(key) : answer.value } }));
        }
      } catch (err) {
        if (alive.current) {
          const key = errorKey(err);
          setFailed((f) => ({
            ...f,
            [model]: { text: key ? t(key) : runtimeErrorCode(err), detail: runtimeErrorDetail(err) ?? undefined },
          }));
        }
      } finally {
        if (alive.current) {
          setBusy((b) => without(b, model));
        }
        refresh();
      }
    },
    [id, refresh, t],
  );

  return (model: RuntimeModel, resident: boolean | null): ReactNode => (
    <>
      {state.load && (
        <LoadButton
          layout={layout}
          model={model.id}
          verb={resident === true ? "unload" : "load"}
          answer={state.load}
          busy={busy[model.id] ?? null}
          onRun={(verb) => void run(model.id, verb)}
          t={t}
        />
      )}
      {failed[model.id] && (
        <span className="local-model-load-error" role="alert" title={failed[model.id].detail}>
          {failed[model.id].text}
        </span>
      )}
      {extra?.(model, resident)}
    </>
  );
}

function LoadButton({
  layout,
  model,
  verb,
  answer,
  busy,
  onRun,
  t,
}: {
  layout: "menu" | "panel";
  model: string;
  verb: Verb;
  answer: RuntimeAnswer<null>;
  busy: Verb | null;
  onRun: (verb: Verb) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}) {
  const unsupported = answer.state === "unsupported" ? answer.value : null;
  const reasonKey = unsupported ? whyKey(unsupported) : null;
  const label = busy
    ? busy === "load"
      ? t("common.loading")
      : t("localModel.unloading")
    : verb === "load"
      ? t("ollama.load")
      : t("ollama.unload");
  const title = unsupported
    ? t(reasonKey ?? "localRuntime.why.no_load_api")
    : verb === "load"
      ? t("localModel.loadIntoMemoryTitle")
      : t("localModel.unloadFromMemoryTitle", { name: model });
  const className =
    layout === "panel"
      ? "settings-btn sm"
      : verb === "load"
        ? "local-model-role-chip local-model-load-action"
        : "local-model-role-chip local-model-unload";
  return (
    <>
      <button
        type="button"
        className={className}
        data-verb={verb}
        disabled={unsupported !== null || busy !== null}
        title={title}
        onClick={() => onRun(verb)}
      >
        {label}
      </button>
      {unsupported === null && <UntestedTag id="localRuntime.loadControls" />}
    </>
  );
}
