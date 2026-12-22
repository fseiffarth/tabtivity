/** A browser on a Mac is not the macOS window: it prints by itself, and the
 *  window-only commands (`browserHidden.ts`) are never asked for there. */
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { readDroppedFiles } from "../../lib/files/droppedFiles";
import { importsDrop } from "../../components/files/importDrop";
import { cursorScale } from "../../lib/window/coords";
import { buildPrintDoc, printDocument } from "../../lib/viewers/print";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({ supported: false, jobs: [] })),
}));
vi.mock("../../lib/platform", async (original) => ({
  ...(await original<object>()),
  IS_LINUX: false,
  IS_MAC: true,
  PLATFORM: "macos",
}));
vi.mock("../../lib/transport/linkState", async (original) => ({
  ...(await original<object>()),
  isServerClient: () => true,
}));

const asked = () => vi.mocked(invoke).mock.calls.map(([cmd]) => cmd);

it("reads a drop without asking the backend for paths", async () => {
  const drop = { types: ["Files"], files: [{ name: "a.png", size: 1 }], getData: () => "" };
  await expect(readDroppedFiles(drop as unknown as DataTransfer)).resolves.toEqual([]);
  const zone = document.createElement("div");
  zone.dataset.importDrop = "true";
  expect(importsDrop(zone)).toBe(false);
  await expect(cursorScale()).resolves.toBe(1);
  expect(asked()).toEqual([]);
});

it("prints the preview's own frame", async () => {
  void printDocument(buildPrintDoc("<p>text</p>", ""));
  const button = document.querySelector<HTMLButtonElement>(".print-preview-print")!;
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  const print = vi.fn();
  document.querySelector("iframe")!.contentWindow!.print = print;
  button.click();
  await vi.waitFor(() => expect(print).toHaveBeenCalledOnce());
  expect(asked()).not.toContain("print_html_native");
});
