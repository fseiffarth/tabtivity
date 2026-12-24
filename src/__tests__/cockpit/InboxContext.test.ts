import { describe, it, expect } from "vitest";
import { changedFiles, lastCommand, waitingCall } from "../../lib/cockpit/context";
import type { SessionTranscript } from "../../lib/agents/agentReader";

const read = (extra: Partial<SessionTranscript>): SessionTranscript => ({ available: true, entries: [], truncated: false, ...extra });

describe("the Inbox's context column", () => {
  it("names the foreground shell the agent waits on, never a background one", () => {
    const call = waitingCall(read({ shells: [{ command: "npm run migrate" }, { command: "npm run dev", background: true }] }));
    expect(call).toMatchObject({ kind: "command", command: "npm run migrate" });
  });

  it("falls back to a tool with a subject, and says nothing without one", () => {
    expect(waitingCall(read({ waitingTools: [{ name: "Edit", subject: "/p/a.ts" }] }))).toEqual({ kind: "tool", name: "Edit", subject: "/p/a.ts" });
    expect(waitingCall(read({ waitingTools: [{ name: "Task" }] }))).toBeNull();
    expect(waitingCall(null)).toBeNull();
  });

  it("takes the last finished shell step, and not the command waited on", () => {
    const steps = read({ entries: [{ kind: "step", text: "t", step: { command: "npm test", exit: 1 } }] });
    expect(lastCommand(steps, null)).toEqual({ command: "npm test", exit: 1 });
    const run = read({ shellsRun: [{ command: "git status" }, { command: "npm run migrate" }] });
    expect(lastCommand(run, { kind: "command", command: "npm run migrate" })).toEqual({ command: "git status" });
    expect(lastCommand(read({}), null)).toBeNull();
  });

  it("totals the changes per file", () => {
    expect(
      changedFiles([
        { path: "a", added: 2, removed: 1 },
        { path: "b", added: 1, removed: 0 },
        { path: "a", added: 3, removed: 0 },
      ]),
    ).toEqual([
      { path: "a", added: 5, removed: 1 },
      { path: "b", added: 1, removed: 0 },
    ]);
  });
});
