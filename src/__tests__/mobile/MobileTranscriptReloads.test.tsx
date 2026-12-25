/**
 * A resume, a model switch and a move restart the agent of a chat, and the
 * phone reads its session afresh at once and at 2, 5 and 10 s. Those reads
 * belong to the chat they were asked in: they end with its screen.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { answers } = vi.hoisted(() => ({ answers: [] as (() => void)[] }));
vi.mock("../../../mobile-web/src/api", async (original) => {
  const asked = () => new Promise<void>((resolve) => { answers.push(resolve); });
  return {
    ...await original<typeof import("../../../mobile-web/src/api")>(),
    getAssistantModels: () => new Promise(() => {}),
    switchAssistantModel: asked,
    moveTabWorktree: asked,
    moveTabLocation: asked,
  };
});

import type { ReactElement } from "react";
import type { TabRow } from "../../../mobile-web/src/api";
import { useAssistantSheet } from "../../../mobile-web/src/screens/terminal/useAssistantSheet";
import { useLocationSheet, useWorktreeSheet } from "../../../mobile-web/src/screens/terminal/useAgentMoves";
import { useResumeSheet } from "../../../mobile-web/src/screens/terminal/useResumeSheet";

const row = (id: string): TabRow => ({ id, label: "Claude", kind: "agent", available: true, viewer_busy: false });
const reload = vi.fn();
const version: { current: string | undefined } = { current: undefined };
const common = {
  t: ((key: string) => key) as never, agentLabel: "Claude Code", commandSentAt: { current: 0 },
  transcriptVersion: version, setTranscriptReload: reload,
};
const nothing = () => {};
/** What the sheet's rows call when one is tapped. */
const picked = (sheet: unknown) => (sheet as ReactElement<{ onPick: (key: string) => void }>).props.onPick("other");

/** Each hook, and the act in it that restarts the agent: `go` runs it. */
const HOOKS: [string, (tab: TabRow) => { open: () => void; go: () => void }][] = [
  ["the resume sheet", (tab) => {
    const { chatResumed } = useResumeSheet({
      ...common, tab, setTranscript: nothing, setTranscriptLimit: nothing, holdStaleTranscript: nothing,
      setPending: nothing, setClearedAt: nothing, setUndoable: nothing, setUndoNote: nothing,
    });
    // The sheet calls it once the desktop has answered.
    return { open: nothing, go: () => { answers.push(chatResumed); } };
  }],
  ["the assistant's model sheet", (tab) => {
    const { openAssistantSheet, assistantSheetView } = useAssistantSheet({ ...common, tab, bare: false });
    return { open: openAssistantSheet, go: () => picked(assistantSheetView) };
  }],
  ["the worktree sheet", (tab) => {
    const { openWorktreeSheet, worktreeSheetView } = useWorktreeSheet({ ...common, tab, status: null, connected: false });
    return { open: openWorktreeSheet, go: () => picked(worktreeSheetView) };
  }],
  ["the location sheet", (tab) => {
    const { openLocationSheet, locationSheetView } = useLocationSheet({ ...common, tab });
    return { open: openLocationSheet, go: () => picked(locationSheetView) };
  }],
];

describe.each(HOOKS)("the session read afresh after %s", (_name, useIt) => {
  beforeEach(() => {
    vi.useFakeTimers();
    answers.length = 0;
    reload.mockClear();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const mount = () => renderHook((props: { tab: TabRow }) => useIt(props.tab), { initialProps: { tab: row("tab-7") } });
  type View = ReturnType<typeof mount>;
  const ask = (view: View) => {
    act(() => view.result.current.open());
    act(() => view.result.current.go());
  };
  const answer = () => act(async () => { answers.shift()!(); });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("reads at once and while the agent comes up, each time without a version", async () => {
    const view = mount();
    ask(view);
    await answer();
    for (const [ms, reads] of [[0, 1], [2_000, 2], [3_000, 3], [5_000, 4], [60_000, 4]]) {
      version.current = "seen";
      await wait(ms);
      expect(reload).toHaveBeenCalledTimes(reads);
      expect(version.current).toBe(ms === 60_000 ? "seen" : undefined);
    }
  });

  it("stops when the chat is closed, or shows another tab", async () => {
    const closed = mount();
    ask(closed);
    await answer();
    await wait(0);
    closed.unmount();
    await wait(60_000);
    expect(reload).toHaveBeenCalledTimes(1);

    const switched = mount();
    ask(switched);
    await answer();
    await wait(0);
    switched.rerender({ tab: row("tab-8") });
    await wait(60_000);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("starts nothing for an answer that comes once the chat was left", async () => {
    const closed = mount();
    ask(closed);
    closed.unmount();
    await answer();
    await wait(60_000);
    expect(reload).not.toHaveBeenCalled();

    const switched = mount();
    ask(switched);
    switched.rerender({ tab: row("tab-8") });
    await answer();
    await wait(60_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reads for a chat left and come back to before the answer", async () => {
    const view = mount();
    ask(view);
    view.rerender({ tab: row("tab-8") });
    view.rerender({ tab: row("tab-7") });
    await answer();
    await wait(60_000);
    expect(reload).toHaveBeenCalledTimes(4);
  });

  it("starts its reads over when the agent is restarted again meanwhile", async () => {
    const view = mount();
    ask(view);
    await answer();
    await wait(3_000);
    expect(reload).toHaveBeenCalledTimes(2);
    ask(view);
    await answer();
    await wait(60_000);
    expect(reload).toHaveBeenCalledTimes(6);
  });
});
