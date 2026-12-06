import { vi } from "vitest";

type Write = (id: string, data: Uint8Array) => Promise<void>;

/**
 * A `lib/terminal/terminalInput` mock from a test's own `writePtyInput`: the
 * app's sends (`writeAppInput`) go through that same function, and leaving
 * tmux's copy mode (`leavePtyCopyMode`) is a no-op spy, so a test reads every
 * key the app typed from the one writer it already watches.
 *
 *   vi.mock("../../lib/terminal/terminalInput", async () =>
 *     (await import("../helpers/terminalInputMock")).withAppInput({ writePtyInput: … }));
 */
export function withAppInput<T extends { writePtyInput: Write }>(mock: T) {
  const leavePtyCopyMode = vi.fn((_id: string) => Promise.resolve());
  return {
    ...mock,
    // As the real one: leave copy mode, then the write.
    writeAppInput: async (id: string, data: Uint8Array) => {
      await leavePtyCopyMode(id);
      return mock.writePtyInput(id, data);
    },
    leavePtyCopyMode,
  };
}
