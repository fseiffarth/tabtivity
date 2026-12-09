import { useEffect } from "react";
import { useProjectsStore } from "../../stores/projects";
import { UntestedTag } from "../common/UntestedTag";

/**
 * The floating line a project switch shows (the folder switched to, or a
 * remote project's two places on two lines), with the optional action button.
 *
 * Its own component so that it alone subscribes to the toast: in the shell,
 * each switch re-rendered the whole shell twice more — once when the toast
 * was set and once when its timer cleared it.
 */
export function ProjectSwitchToast() {
  const switchToast = useProjectsStore((s) => s.switchToast);
  const clearSwitchToast = useProjectsStore((s) => s.clearSwitchToast);
  const switchToastAction = useProjectsStore((s) =>
    s.switchToastAction && s.switchToastAction.text === s.switchToast ? s.switchToastAction : null,
  );

  useEffect(() => {
    if (!switchToast) return;
    // A toast that offers an action stays long enough to be clicked.
    const t = setTimeout(clearSwitchToast, switchToastAction ? 6000 : 2200);
    return () => clearTimeout(t);
  }, [switchToast, switchToastAction, clearSwitchToast]);

  if (switchToast == null) return null;
  return (
    <div
      key={switchToast}
      className={`project-switch-toast${switchToast.includes("\n") ? " multiline" : ""}${
        switchToastAction ? " has-action" : ""
      }`}
    >
      {switchToast}
      {switchToastAction && (
        <button
          type="button"
          className="btn-quiet"
          onClick={() => {
            const { run } = switchToastAction;
            clearSwitchToast();
            run();
          }}
        >
          {switchToastAction.label}
          {switchToastAction.untested && <UntestedTag id={switchToastAction.untested} />}
        </button>
      )}
    </div>
  );
}
