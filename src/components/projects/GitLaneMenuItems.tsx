/**
 * The project pill menu's agent git lane rows: the push level (click to cycle)
 * and "Fix CI while I'm away". The menu closes on a click, so the dialogs they
 * open belong to the pill, which passes its own `useDialogs` functions in.
 */
import { useT } from "../../lib/i18n";
import { chooseCiAutopilotUntil, formatAutopilotUntil, setCiAutopilot } from "../../lib/ciAutopilot";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import type { ProjectEntry } from "../../types";
import { useCiAutopilot } from "../agents/CiAutopilot";
import type { useDialogs } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";

type Dialogs = Pick<ReturnType<typeof useDialogs>, "confirmAction" | "chooseOption" | "promptText" | "showMessage">;

export function GitLaneMenuItems({ project, onClose, confirmAction, chooseOption, promptText, showMessage }: { project: ProjectEntry; onClose: () => void } & Dialogs) {
  const t = useT();
  const laneOn = useSettingsStore((s) => s.settings?.git_push_mcp ?? true);
  const [autopilot] = useCiAutopilot(project.id);
  const cycleLevel = () => {
    onClose();
    const levels = ["off", "propose", "apply"] as const;
    const current = levels.indexOf(project.git_push_mcp?.level ?? "propose");
    const next = levels[(current + 1) % levels.length];
    // Apply lets an agent's push land with no card at all (the first push to
    // a URL still asks): that step asks first.
    void (async () => {
      if (next === "apply") {
        const ok = await confirmAction({
          title: t("gitPushMcp.confirmApplyTitle"),
          body: t("gitPushMcp.confirmApplyBody", { project: project.name }),
          confirmLabel: t("gitPushMcp.apply"),
          danger: true,
        });
        if (!ok) return;
      }
      await useProjectsStore.getState().setProjectGitPushMcp(project.id, next);
    })();
  };
  const toggleAutopilot = () => {
    onClose();
    void (async () => {
      const until = autopilot.on ? null : await chooseCiAutopilotUntil(chooseOption, promptText, t);
      if (!autopilot.on && !until) return;
      try { await setCiAutopilot(project.id, until); }
      catch (cause) { await showMessage({ title: t("ciAutopilot.title"), body: String(cause), error: true }); }
    })();
  };
  return <>
    <button className="untested" onClick={cycleLevel} title={t("gitPushMcp.menuTitle")}>
      {t("gitPushMcp.menuItem", { level: t(`gitPushMcp.${project.git_push_mcp?.level ?? "propose"}`) })}
      <UntestedTag id="gitPushMcp" />
    </button>
    {laneOn && <button className="untested" onClick={toggleAutopilot} title={t("ciAutopilot.hint")}>
      {autopilot.on && autopilot.until
        ? t("ciAutopilot.menuOff", { time: formatAutopilotUntil(autopilot.until) })
        : t("ciAutopilot.menuOn")}
      <UntestedTag id="gitPushMcp.ciWatch" />
    </button>}
  </>;
}
