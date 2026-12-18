import { lazy, Suspense } from "react";
import { useTagDialogsStore } from "../../stores/tagDialogs";

const TagManagerDialog = lazy(() =>
  import("./TagManagerDialog").then((m) => ({ default: m.TagManagerDialog })),
);
const ProjectSetExportDialog = lazy(() =>
  import("./ProjectSetExportDialog").then((m) => ({ default: m.ProjectSetExportDialog })),
);

/** Draws the project-tag dialogs whichever door asked for them
 *  (`stores/tagDialogs`). Mounted once, by the project bar. */
export function TagDialogsHost() {
  const managerOpen = useTagDialogsStore((s) => s.managerOpen);
  const exportTag = useTagDialogsStore((s) => s.exportTag);
  const closeManager = useTagDialogsStore((s) => s.closeManager);
  const closeExport = useTagDialogsStore((s) => s.closeExport);
  return (
    <Suspense fallback={null}>
      {managerOpen && <TagManagerDialog onClose={closeManager} />}
      {exportTag && <ProjectSetExportDialog tag={exportTag} onClose={closeExport} />}
    </Suspense>
  );
}
