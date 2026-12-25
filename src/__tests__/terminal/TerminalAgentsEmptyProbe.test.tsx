/**
 * The probe behind the one-time empty-AGENTS.md card (`useTerminalAgentsEmpty`):
 * a project counts as probed once an answer was received and acted on, never
 * when the question was merely sent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const { asked } = vi.hoisted(() => ({
  asked: [] as { projectId: string; answer: (empty: boolean) => void; fail: () => void }[],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (_cmd: string, { projectId }: { projectId: string }) =>
    new Promise<boolean>((resolve, reject) => {
      asked.push({ projectId, answer: resolve, fail: () => reject(new Error("no backend")) });
    }),
}));

import { useTerminalAgentsEmpty } from "../../components/terminal/useTerminalAgentsEmpty";
import { dismissAgentsEmpty } from "../../components/terminal/TerminalAgentsEmptyCard";

const termRef = { current: null };
const mount = (projectId = "p1") =>
  renderHook((props: { projectId: string; visible: boolean }) => useTerminalAgentsEmpty({ agentPane: true, termRef, ...props }), {
    initialProps: { projectId, visible: true },
  });
const projects = () => asked.map((probe) => probe.projectId);
const answer = (index: number, empty: boolean) => act(async () => asked[index].answer(empty));

describe("the empty-AGENTS.md probe", () => {
  beforeEach(() => {
    asked.length = 0;
    localStorage.clear();
  });

  it("asks again on show when the pane was hidden before the answer came", async () => {
    const { result, rerender } = mount();
    rerender({ projectId: "p1", visible: false });
    await answer(0, true);
    expect(result.current.agentsEmpty).toBe(false);

    rerender({ projectId: "p1", visible: true });
    expect(projects()).toEqual(["p1", "p1"]);
    await answer(1, true);
    expect(result.current.agentsEmpty).toBe(true);
  });

  it("takes the answer of the running probe when the pane is back in time, and never runs two", async () => {
    const { result, rerender } = mount();
    rerender({ projectId: "p1", visible: false });
    rerender({ projectId: "p1", visible: true });
    expect(projects()).toEqual(["p1"]);
    await answer(0, true);
    expect(result.current.agentsEmpty).toBe(true);
  });

  it("never repeats a finished probe, whatever it answered", async () => {
    const { result, rerender } = mount();
    await answer(0, false);
    rerender({ projectId: "p1", visible: false });
    rerender({ projectId: "p1", visible: true });
    expect(projects()).toEqual(["p1"]);
    expect(result.current.agentsEmpty).toBe(false);
  });

  it("keeps another project's late answer off this one, and asks that project again", async () => {
    const { result, rerender } = mount();
    rerender({ projectId: "p2", visible: true });
    await answer(0, true);
    expect(result.current.agentsEmpty).toBe(false);
    await answer(1, false);
    rerender({ projectId: "p1", visible: true });
    expect(projects()).toEqual(["p1", "p2", "p1"]);
  });

  it("asks again on the next show after a probe that failed", async () => {
    const { rerender } = mount();
    await act(async () => asked[0].fail());
    expect(projects()).toEqual(["p1"]);
    rerender({ projectId: "p1", visible: false });
    rerender({ projectId: "p1", visible: true });
    expect(projects()).toEqual(["p1", "p1"]);
  });

  it("shows nothing for a project dismissed in another pane meanwhile", async () => {
    const { result } = mount();
    dismissAgentsEmpty("p1");
    await answer(0, true);
    expect(result.current.agentsEmpty).toBe(false);
  });
});
