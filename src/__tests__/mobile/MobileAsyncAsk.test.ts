/** Codex's async question answered from the phone chat (`useAsyncAsk`). */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OPEN_QUEUED_QUESTION, useAsyncAsk } from "../../../mobile-web/src/screens/terminal/useAsyncAsk";
import type { ReadableLine } from "../../../mobile-web/src/terminal/readableScreen";

const lines = (...rows: string[]) => rows.map((text, key) => ({ key, text, spans: [] })) as unknown as ReadableLine[];
const FOOTER = "  enter submit   ^] skip   shift+→ main prompt";
const HINT = lines("• Queued follow-up inputs", "  ? 1 question", "    shift+← to answer", "› Ask Codex to do anything");
const FIELD = lines("• Queued follow-up inputs", "  Hand length?", "  Type your answer", FOOTER);
const GONE = lines("• Queued follow-up inputs", "  ↳ also the edge", "    shift+← edit last queued message", "› Ask Codex to do anything");
const FREE = { question: "Hand length?" };

function hook(first: ReadableLine[]) {
  const deliver = vi.fn<(writes: string[]) => boolean>(() => true);
  const say = vi.fn<(text: string) => boolean>(() => true);
  const view = renderHook(({ liveTail }) => useAsyncAsk({ deliver, liveTail, say }), { initialProps: { liveTail: first } });
  return { deliver, say, ...view };
}

describe("useAsyncAsk", () => {
  it("opens a question without options and types the answer into its field", () => {
    const { deliver, say, result, rerender } = hook(HINT);
    act(() => result.current.pick("k", FREE, 0, "190 mm"));
    expect(deliver.mock.calls).toEqual([[[OPEN_QUEUED_QUESTION]]]);
    expect(result.current.sending).toMatchObject({ question: 0, row: 0 });
    act(() => rerender({ liveTail: FIELD }));
    expect(deliver.mock.lastCall).toEqual([["190 mm", "\r"]]);
    expect(result.current.sending).toBeNull();
    expect(say).not.toHaveBeenCalled();
  });

  it("walks past an older question, one press for each shown", () => {
    const older = (seconds: number) => lines(`• Working (${seconds}s • esc to interrupt)`, "  1 of 2", "  Which window?", "  › 1. Main", "    2. Other", `${FOOTER}   shift+← next question`);
    const { deliver, result, rerender } = hook(HINT);
    act(() => result.current.pick("k", FREE, 0, "190 mm"));
    act(() => rerender({ liveTail: older(3) }));
    act(() => rerender({ liveTail: older(4) }));
    expect(deliver.mock.calls).toEqual([[[OPEN_QUEUED_QUESTION]], [[OPEN_QUEUED_QUESTION]]]);
    act(() => rerender({ liveTail: lines("  2 of 2", "  Hand length?", "  Type your answer", FOOTER) }));
    expect(deliver.mock.lastCall).toEqual([["190 mm", "\r"]]);
  });

  it("sends the answer as a prompt once another prompt took the question out of the queue", () => {
    // shift+← would edit the queued prompt here.
    const { deliver, say, result } = hook(GONE);
    act(() => result.current.pick("k", FREE, 0, "190 mm"));
    expect(say).toHaveBeenCalledWith("Re: Hand length?\n190 mm");
    expect(deliver).not.toHaveBeenCalled();
  });
});
