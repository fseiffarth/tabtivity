import { useEffect } from "react";
import { useT } from "../../lib/i18n";
import { registerTunnelAsker } from "../../lib/agents/runtimeTunnelConfirm";
import { useRuntimeDialogsStore } from "../../stores/runtimeDialogs";
import { useDialogs } from "../common/PromptDialogs";
import { FindRuntimeDialog } from "./FindRuntimeDialog";

/**
 * The main window's one host for the runtimes on a connected machine
 * (`AppShell`): it asks the first-forward question
 * (`lib/agents/runtimeTunnelConfirm`), tells a refusal that a closed surface
 * (the + menu) could not show, and draws the "Find models on <machine>" dialog
 * the + menu asked for (`stores/runtimeDialogs`). All through the shared frames.
 */
export function RuntimeDialogsHost() {
  const t = useT();
  const { confirmAction, showMessage, dialogs } = useDialogs();
  const find = useRuntimeDialogsStore((s) => s.find);
  const closeFind = useRuntimeDialogsStore((s) => s.closeFind);

  useEffect(
    () =>
      registerTunnelAsker(
        (ends) =>
          confirmAction({
            title: t("localRuntime.forward.title"),
            body: t("localRuntime.forward.confirm", { machine: ends.host, port: ends.port }),
            confirmLabel: t("localRuntime.forward.yes"),
          }),
        (text) => void showMessage({ title: t("localRuntime.forward.failed"), body: text, error: true }),
      ),
    [confirmAction, showMessage, t],
  );

  return (
    <>
      {find && <FindRuntimeDialog key={JSON.stringify(find.machine)} request={find} onClose={closeFind} />}
      {dialogs}
    </>
  );
}
