import { lazy, Suspense, type ReactNode } from "react";
import { useHpcPipelineStore } from "../../stores/remote/hpc/hpcPipeline";
import { useRemoteMachinesStore } from "../../stores/remote/remoteMachines";

// Dev-only perf panel (src/dev/). The ternary is statically resolved at build
// time (`import.meta.env.DEV` → false), so in a shipped bundle the lazy() —
// and with it the whole src/dev/ chunk — is dead code and never emitted.
export const DevPerfHost = import.meta.env.DEV
  ? lazy(() => import("../../dev/DevPerfHost").then((m) => ({ default: m.DevPerfHost })))
  : null;

// Code-split (perf plan §6): each of these hosts renders null until its store
// says open, so this shell reads that one flag and mounts the lazy host only
// then; the host keeps its own full gate. Their stores live in their own
// modules, so reading the flag here pulls in none of the host's graph. The
// stacking order among `.modal-backdrop`s is DOM order, and the fallback is
// null, the same nothing a closed host renders. (Mail, Calendar, To-do, Agents,
// Models and Machines are views of the console window now, `RootOverlayHost`.)
const RemoteMachinesDialogHost = lazy(() =>
  import("../projects/RemoteMachinesWindow").then((m) => ({ default: m.RemoteMachinesDialogHost })),
);
const HpcPipelineWizardHost = lazy(() =>
  import("../projects/HpcPipelineWizard").then((m) => ({ default: m.HpcPipelineWizardHost })),
);
// First-run and on-demand pages, mounted only while this shell's own state
// shows them.
export const HowToStart = lazy(() => import("./HowToStart").then((m) => ({ default: m.HowToStart })));
export const RemoteFeaturesPrompt = lazy(() =>
  import("./RemoteFeaturesPrompt").then((m) => ({ default: m.RemoteFeaturesPrompt })),
);
export const StayAfterQuitPrompt = lazy(() =>
  import("../mobile/StayAfterQuitPrompt").then((m) => ({ default: m.StayAfterQuitPrompt })),
);
export const LessonsMenu = lazy(() => import("./LessonsMenu").then((m) => ({ default: m.LessonsMenu })));

export function LazyWhen({ when, children }: { when: boolean; children: ReactNode }) {
  if (!when) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}

export function LazyRemoteMachinesDialogHost() {
  const open = useRemoteMachinesStore((s) => !!s.projectId);
  return (
    <LazyWhen when={open}>
      <RemoteMachinesDialogHost />
    </LazyWhen>
  );
}

export function LazyHpcPipelineWizardHost() {
  const open = useHpcPipelineStore((s) => s.open);
  return (
    <LazyWhen when={open}>
      <HpcPipelineWizardHost />
    </LazyWhen>
  );
}
