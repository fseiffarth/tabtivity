import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../lib/i18n";
import { ErrorNote } from "../common/ErrorNote";
import { UntestedTag } from "../common/UntestedTag";

/** "Rebuild image" in Container settings, for a project whose stored spec
 *  builds from a Dockerfile. The build can run for minutes. */
export function RebuildImageButton({ projectId }: { projectId: string }) {
  const t = useT();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");

  const rebuild = async () => {
    setState("busy");
    setError("");
    try {
      await invoke("sandbox_rebuild_image", { projectId });
      setState("done");
    } catch (err) {
      setError(String(err));
      setState("idle");
    }
  };

  return (
    <>
      <div className="project-dialog-actions">
        <button type="button" onClick={() => void rebuild()} disabled={state === "busy"}>
          {state === "busy" ? t("pill.rebuildImageBusy") : t("pill.rebuildImage")}
        </button>
        <UntestedTag id="pill.rebuildImage" />
      </div>
      <p className="settings-help" role="status">
        {state === "done" ? t("pill.rebuildImageDone") : t("pill.rebuildImageHelp")}
      </p>
      {error && <ErrorNote className="project-dialog-error" error={error} />}
    </>
  );
}
