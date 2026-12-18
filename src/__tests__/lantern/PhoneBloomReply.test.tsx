/**
 * The Home bloom's reply field (`LanternBloom`, `onReply`): Enter or the
 * arrow sends the trimmed words, Shift+Enter does not, a sent reply clears
 * the field and says so, a failed one keeps the words and says why. And
 * the bloom's ✕.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../mobile-web/src/components/lantern/bloomFeed", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/components/lantern/bloomFeed")>()),
  useBloomChat: () => ({ turns: [], earlier: false, loading: false, loadEarlier: () => {} }),
  useBloomOrbit: () => [],
}));

import { LanternBloom } from "../../../mobile-web/src/components/lantern/LanternBloom";
import type { LanternLook } from "../../../src/lib/lantern";

const LOOK = {} as LanternLook;

function bloom(onReply?: (text: string) => Promise<void>, calm = false, onClose = () => {}) {
  return render(<LanternBloom look={LOOK} glyph={null} label="Claude" title="ch4 figures" tabId="tab-1" agent actions={["open"]} calm={calm} onAction={() => {}} onReply={onReply} onClose={onClose} />);
}

afterEach(cleanup);

describe("the bloom's reply field", () => {
  it("is drawn only with onReply", () => {
    bloom();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("sends the trimmed words on Enter and clears the field", async () => {
    const onReply = vi.fn(async (_text: string) => {});
    bloom(onReply);
    const field = screen.getByRole("textbox", { name: "Message to ch4 figures" });
    fireEvent.change(field, { target: { value: "  run the rest  " } });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(onReply).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onReply).toHaveBeenCalledWith("run the rest");
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(""));
    expect(screen.getByRole("status").textContent).toMatch(/Sent/);
  });

  it("keeps the words and says why when sending fails", async () => {
    const onReply = vi.fn(async (_text: string) => { throw new Error("no desktop"); });
    bloom(onReply, true);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "go on" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Could not send/));
    expect((field as HTMLTextAreaElement).value).toBe("go on");
  });

  it("sends nothing for blank words", () => {
    const onReply = vi.fn(async (_text: string) => {});
    bloom(onReply);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "   " } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onReply).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("gives way to Answer in chat while the tab asks", () => {
    const onAnswer = vi.fn();
    for (const calm of [false, true]) {
      render(<LanternBloom look={LOOK} glyph={null} label="Claude" title="ch4 figures" tabId="tab-1" agent actions={["answer", "open"]} calm={calm} onAction={() => {}} onReply={async () => {}} onAnswer={onAnswer} onClose={() => {}} />);
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByText(/ch4 figures is asking a question/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Answer in chat" }));
      cleanup();
    }
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  it("has a ✕ that closes the bloom", () => {
    const onClose = vi.fn();
    bloom(undefined, false, onClose);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
