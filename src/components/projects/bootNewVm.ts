import { invoke } from "@tauri-apps/api/core";
import type { ProjectEntry } from "../../types";
import type { TranslationKey } from "../../lib/i18n";

/**
 * The first boot of a just-created VM project; `true` once it runs. A failed
 * boot must not leave a project and its disk behind unseen: the backend removes
 * a never-booted one (`vm_discard_failed`) and the boot error is thrown for the
 * dialog to show. When it is not removed, `keep` lists the project, a message
 * says so and the answer is `false`: the dialog closes, since creating again
 * would make a second VM. Nothing after a successful boot discards anything.
 */
export async function bootNewVm(
  project: ProjectEntry,
  { keep, showMessage, t }: {
    keep: () => Promise<void>;
    showMessage: (spec: { title: string; body: string; error?: boolean }) => Promise<void>;
    t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  },
): Promise<boolean> {
  try {
    await invoke("vm_boot", { projectId: project.id });
    return true;
  } catch (bootError) {
    let discarded = false;
    let discardError = "";
    try {
      discarded = (await invoke<boolean>("vm_discard_failed", { projectId: project.id })) === true;
    } catch (e) {
      discardError = String(e);
    }
    if (discarded) throw bootError;
    await keep().catch(() => {});
    const kept = t("projectDialog.vmBootKept", { name: project.name });
    await showMessage({
      title: t("projectDialog.vmBootFailedTitle"),
      body: [String(bootError), kept, discardError].filter(Boolean).join("\n\n"),
      error: true,
    });
    return false;
  }
}
