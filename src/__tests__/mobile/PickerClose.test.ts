/**
 * Closing an agent's own picker with its Esc. One that lands after the picker
 * has closed reaches the running turn instead; Claude then takes the prompt
 * back out of the conversation, and the chat holds only what was sent next.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePicker } from "../../../mobile-web/src/terminal/pickerClose";
import type { SelectPrompt } from "../../../mobile-web/src/terminal/selectPrompt";

const step = (title: string, ...labels: string[]) => ({
  title, current: 0, options: labels.map((label, index) => ({ index, number: index + 1, label })),
}) as unknown as SelectPrompt;
const MODELS = step("Select model", "Default", "Fable 5.2");
const LEVELS = step("Select Reasoning Level for gpt-6", "low", "high");
const PERMISSION = step("Do you want to allow this command?", "Yes", "No");

function closing(first: SelectPrompt | null, shown: SelectPrompt | null, answered: SelectPrompt | null) {
  const state = { screen: first, ours: true };
  const escape = vi.fn();
  const hold = vi.fn();
  closePicker({ shown, answered, read: () => state.screen, ours: () => state.ours, escape, hold });
  return { state, escape, hold, pass: (ms: number) => vi.advanceTimersByTime(ms) };
}

describe("closePicker", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("closes the picker on screen at once, and only once", () => {
    const { escape, pass } = closing(MODELS, MODELS, null);
    expect(escape).toHaveBeenCalledTimes(1);
    pass(10_000);
    expect(escape).toHaveBeenCalledTimes(1);
  });

  it("never sends an Esc once the picker is gone", () => {
    const { escape, pass } = closing(null, MODELS, null);
    pass(10_000);
    expect(escape).not.toHaveBeenCalled();
  });

  it("closes a picker that was only between two paints", () => {
    const { state, escape, pass } = closing(null, MODELS, null);
    state.screen = MODELS;
    pass(300);
    expect(escape).toHaveBeenCalledTimes(1);
  });

  it("waits for an answered list to go, holding what comes next", () => {
    const { state, escape, hold, pass } = closing(MODELS, MODELS, MODELS);
    pass(2_000);
    expect(hold.mock.calls.length).toBeGreaterThan(5);
    state.screen = null;
    pass(10_000);
    expect(escape).not.toHaveBeenCalled();
  });

  it("closes the step an answer opened", () => {
    const { state, escape, pass } = closing(MODELS, MODELS, MODELS);
    state.screen = LEVELS;
    pass(300);
    expect(escape).toHaveBeenCalledTimes(1);
  });

  it("leaves a question of the running turn alone", () => {
    const { state, escape, pass } = closing(MODELS, MODELS, MODELS);
    state.screen = PERMISSION;
    pass(10_000);
    expect(escape).not.toHaveBeenCalled();
    expect(closing(PERMISSION, MODELS, null).escape).not.toHaveBeenCalled();
  });

  it("stops when the picker was asked for again", () => {
    const { state, escape, pass } = closing(null, null, null);
    state.ours = false;
    state.screen = MODELS;
    pass(10_000);
    expect(escape).not.toHaveBeenCalled();
  });
});
