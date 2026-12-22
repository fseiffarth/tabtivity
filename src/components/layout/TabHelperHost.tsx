import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { aiIsOff } from "../../lib/aiSwitch";
import { idleForDelivery, settleBetweenSubmissions, sleep } from "../../lib/agents/idleDelivery";
import { scheduledAgentInput, submitScheduledAgentMessage } from "../../lib/agents/scheduledAgentInput";
import { launchTabHelper, tickTabHelpers, endTabHelper, type TabHelperLaunch } from "../../lib/window/tabHelpers";
import { TABS_MCP_CHANGED } from "../../lib/window/tabsMcp";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { useTabHelpersStore } from "../../stores/tabHelpers";
import { DialogShell } from "../common/PromptDialogs";
import { TerminalView } from "../terminal/TerminalView";
import { useT } from "../../lib/i18n";
import { UntestedTag } from "../common/UntestedTag";

/** How often a pass runs while a helper lives: its turn ending, or its start
 *  failing, changes nothing the lane rings for. */
const PASS_MS = 5_000;
/** How long a claimed notice waits for the helper's pane to be idle. */
const NOTICE_WAIT_MS = 10 * 60_000;
const NOTICE_POLL_MS = 1_000;

/**
 * Type the fixed notice into helper `targetId`'s own pane once it is idle: the
 * scheduler's gate (`idleForDelivery`) without its schedule store, since a
 * helper is no tab and has no schedule. Resolves false when the pane never
 * took it within {@link NOTICE_WAIT_MS} or AI went off.
 */
export async function noticeHelperWhenIdle(targetId: string, notice: string, shouldStop: () => boolean = () => false): Promise<boolean> {
  const until = Date.now() + NOTICE_WAIT_MS;
  while (Date.now() < until && !shouldStop()) {
    const input = scheduledAgentInput(targetId);
    if (input && !aiIsOff() && idleForDelivery(input)) {
      try {
        await submitScheduledAgentMessage(targetId, notice, { settle: settleBetweenSubmissions });
        return true;
      } catch {
        /* the pane changed under it: try again while time is left */
      }
    }
    await sleep(NOTICE_POLL_MS);
  }
  return false;
}

/**
 * Starts and tends the helper subagents of this window
 * (`docs/tab_coordination_plan.md`, section 7). A helper is a real agent
 * session of its own but never a tab: this host mounts its terminal hidden,
 * from a launch the backend built from the helper's own record, so the helper
 * is in no tab bar, layout, count or roster. It ends when its record does
 * (the user's End, its asker's tab closed, the app quitting): the view
 * unmounts and `pty_kill` reaps the whole process subtree.
 *
 * On a server several browser pages share one daemon: the first page to ask
 * for a helper's launch runs it. The others mount nothing until its raw screen
 * is opened there, and then only attach (`launch.attach`). A helper therefore
 * ends a while after the page that runs it is closed, unless another is
 * looking at it then.
 *
 * Every change of the lane (and a slow timer while a helper lives) asks the
 * backend for a pass: it stores each enrolled helper's task, posts the `done`
 * and `failed` events and claims the notices, and this host only types the
 * fixed sentence it returns, through the idle gate: into the helper's pane, or
 * into its asker's tab. No task or message text is ever typed.
 */
export function TabHelperHost() {
  const t = useT();
  const viewing = useTabHelpersStore((s) => s.viewing);
  /** One element per helper that its view is portaled into. The view stays in
   *  it for good (a remount would kill the session); only the element moves:
   *  into the hidden holder, or into the terminal window while it is shown. */
  const holder = useRef<HTMLDivElement>(null);
  const slots = useRef(new Map<string, HTMLDivElement>());
  const slotOf = (id: string): HTMLDivElement => {
    let slot = slots.current.get(id);
    if (!slot) {
      slot = document.createElement("div");
      slot.className = "tab-helper-slot";
      slots.current.set(id, slot);
    }
    return slot;
  };
  const helpers = useTabHelpersStore((s) => s.helpers);
  const live = useMemo(() => helpers.filter((h) => h.state === "live"), [helpers]);
  const [launches, setLaunches] = useState<Record<string, TabHelperLaunch>>({});
  const asked = useRef(new Set<string>());
  /** The terminals this page only attaches to, by helper id. */
  const attached = useRef(new Map<string, string>());

  useEffect(() => useTabHelpersStore.getState().start(), []);

  // A launch for each live helper, once; gone with the helper.
  useEffect(() => {
    const ids = new Set(live.map((h) => h.id));
    for (const h of live) {
      if (asked.current.has(h.id)) continue;
      asked.current.add(h.id);
      launchTabHelper(h.id)
        .then((launch) => setLaunches((prev) => ({ ...prev, [h.id]: launch })))
        .catch(() => void endTabHelper(h.id).catch(() => undefined));
    }
    for (const id of [...asked.current]) if (!ids.has(id)) asked.current.delete(id);
    setLaunches((prev) => (Object.keys(prev).some((id) => !ids.has(id))
      ? Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id)))
      : prev));
  }, [live]);

  // A helper another page ran may have been handed to this one when that page
  // went (the screen was open here): its view never kills, so end it here.
  useEffect(() => {
    for (const [id, launch] of Object.entries(launches)) if (launch.attach) attached.current.set(id, launch.ptyId);
    for (const h of helpers) {
      const ptyId = h.state === "ended" ? attached.current.get(h.id) : undefined;
      if (!ptyId) continue;
      attached.current.delete(h.id);
      invoke("pty_kill", { id: ptyId }).catch(() => undefined);
    }
  }, [helpers, launches]);

  // The pass: on a change of the lane, and while a helper lives.
  const scopes = useMemo(() => [...new Set(live.map((h) => h.scope))].join("\n"), [live]);
  useEffect(() => {
    if (!scopes) return;
    const scopeList = scopes.split("\n");
    let disposed = false;
    let running = false;
    let again = false;
    const typing = new Set<string>();
    const pass = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          if (aiIsOff()) return;
          for (const scope of scopeList) {
            const tick = await tickTabHelpers(scope);
            for (const d of tick.deliveries) {
              if (!tick.notice) continue;
              const key = `${scope}\u0000${d.targetId}`;
              if (typing.has(key)) continue;
              typing.add(key);
              const done = d.helper
                ? noticeHelperWhenIdle(d.targetId, tick.notice, () => disposed)
                : queuePromptForTab(scope, d.targetId, tick.notice).then(() => true, () => false);
              void done.finally(() => typing.delete(key));
            }
          }
        } while (again && !disposed);
      } finally {
        running = false;
      }
    };
    void pass();
    const timer = setInterval(() => void pass(), PASS_MS);
    const unlisten = subscribeTauri(() => listen(TABS_MCP_CHANGED, () => void pass()));
    return () => {
      disposed = true;
      clearInterval(timer);
      unlisten();
    };
  }, [scopes]);

  useLayoutEffect(() => {
    const ids = new Set(live.map((h) => h.id));
    for (const [id, slot] of slots.current) {
      if (!ids.has(id)) {
        slot.remove();
        slots.current.delete(id);
      } else if (!slot.parentElement && holder.current) holder.current.appendChild(slot);
    }
  });

  const shown = viewing ? live.find((h) => h.id === viewing) : undefined;
  return (
    <>
      <div ref={holder} className="tab-helper-holder" aria-hidden="true" />
      {live.flatMap((h) => {
        const launch = launches[h.id];
        if (!launch) return [];
        const open = h.id === viewing;
        if (launch.attach && !open) return [];
        return [createPortal(
          <TerminalView
            id={launch.ptyId}
            cmd={launch.cmd}
            args={launch.args}
            env={launch.env}
            cwd={launch.cwd}
            projectId={h.scope}
            kind="agent"
            attachOnly={launch.attach}
            scheduleTargetId={launch.attach ? undefined : launch.targetId}
            visible={open}
            focused={open}
            zoomable
          />,
          slotOf(h.id),
          h.id,
        )];
      })}
      {shown && (
        <HelperTerminalWindow
          title={t("tabHelper.terminalTitle", { name: `${shown.cli}${shown.model ? ` · ${shown.model}` : ""}` })}
          slot={slotOf(shown.id)}
          holder={holder}
          onClose={() => useTabHelpersStore.getState().view(null)}
        />
      )}
    </>
  );
}

/** The raw screen of one helper, for a sign-in or a permission dialog its CLI
 *  asks: its view's own element is moved in while the window is up, and back
 *  to the holder when it closes, so closing never touches the session. */
function HelperTerminalWindow({ title, slot, holder, onClose }: {
  title: string;
  slot: HTMLDivElement;
  holder: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = body.current;
    const home = holder.current;
    host?.appendChild(slot);
    return () => {
      if (home) home.appendChild(slot);
    };
  }, [slot, holder]);
  return (
    <DialogShell frame="project-dialog" className="tab-helper-terminal" title={<>{title} <UntestedTag id="tabs.mcp.helperDock" /></>} onDismiss={onClose} onClose={onClose}>
      <div ref={body} className="tab-helper-terminal-body" />
    </DialogShell>
  );
}
