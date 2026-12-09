/**
 * #2489: a password typed on the phone does not go through the plain composer.
 *
 * While the pane's last line asks for one (`mobile-web/src/terminal/passwordPrompt.ts`)
 * the composer is a hidden field: what is typed there is no draft in the
 * phone's store, no "Sent" line, no history, and it goes as keys only. Without
 * a prompt the composer is the one it always was.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const terminalState = vi.hoisted(() => ({ lines: [] as string[] }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    modes = { bracketedPasteMode: false };
    textarea = document.createElement("textarea");
    buffer = {
      active: {
        type: "normal",
        get length() { return terminalState.lines.length; },
        getLine(row: number) {
          const value = terminalState.lines[row];
          return value == null ? undefined : { isWrapped: false, translateToString: () => value };
        },
      },
    };
    loadAddon() {}
    open() {}
    write(value: Uint8Array | string, callback?: () => void) {
      if (typeof value !== "string") terminalState.lines = new TextDecoder().decode(value).split("\n");
      callback?.();
    }
    onData() { return { dispose() {} }; }
    scrollLines() {}
    focus() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  static sent: string[] = [];
  readyState = FakeWebSocket.OPEN;
  binaryType = "";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor() {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(data: unknown) {
    if (ArrayBuffer.isView(data)) FakeWebSocket.sent.push(new TextDecoder().decode(data as Uint8Array));
  }
  close() { this.readyState = 3; }
}

import { DRAFT_SAVE_DELAY, readDraft, writeDraft } from "../../../mobile-web/src/drafts";
import { showsPasswordPrompt } from "../../../mobile-web/src/terminal/passwordPrompt";
import { Terminal } from "../../../mobile-web/src/screens/Terminal";
import { BRAND } from "../../lib/brand";

const SHELL = { id: "tab-sh", label: "zsh", kind: "shell" as const, available: true, viewer_busy: false };
const AGENT = { id: "tab-ag", label: "Claude", kind: "agent" as const, agent_label: "Claude Code", available: true, viewer_busy: false };
const TYPED = "hunter2-correct-horse";

const paint = async (text: string) => {
  const bytes = new TextEncoder().encode(text);
  const payload = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(payload).set(bytes);
  act(() => FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent));
  await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
};

const settle = (ms = DRAFT_SAVE_DELAY + 50) => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, ms)); });

/** Everything the phone keeps in its own store, as one string. */
const stored = () => Object.keys(localStorage).map((key) => `${key}=${localStorage.getItem(key)}`).join("\n");

describe(`${BRAND.display} Mobile composer — the password prompt reader`, () => {
  it("reads sudo's, ssh's, a passphrase's and OpenVPN's prompts off the last line", () => {
    for (const prompt of [
      "[sudo] password for user:",
      "[sudo: authenticate] Password: ",
      "Password:",
      "user@example.org's password:",
      "Enter passphrase for key '/home/u/.ssh/id_ed25519':",
      "Enter Auth Password:",
      "[sudo] Passwort für user:",
    ]) {
      expect(showsPasswordPrompt(["$ sudo ls", prompt, "", ""]), prompt).toBe(true);
    }
  });

  it("reads anything else as no prompt", () => {
    expect(showsPasswordPrompt([])).toBe(false);
    expect(showsPasswordPrompt(["$ "])).toBe(false);
    expect(showsPasswordPrompt(["Password:", "Sorry, try again.", "$ "])).toBe(false); // privacy-check: ok — a prompt string, no credential
    expect(showsPasswordPrompt(["the password was changed"])).toBe(false);
    expect(showsPasswordPrompt([`${"x".repeat(200)} password:`])).toBe(false); // privacy-check: ok — a prompt string, no credential
  });
});

describe(`${BRAND.display} Mobile composer — a password prompt on the screen`, () => {
  let fetches: string[];
  beforeEach(() => {
    terminalState.lines = [];
    FakeWebSocket.instances = [];
    FakeWebSocket.sent = [];
    localStorage.clear();
    fetches = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      fetches.push(`${url} ${typeof init?.body === "string" ? init.body : ""}`);
      return Promise.resolve(new Response(JSON.stringify({ error: "not_found" }), { status: 404 }));
    }));
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("makes the shell's composer a hidden field: no draft, no Sent, the words go as keys", async () => {
    writeDraft(SHELL.id, "ls -la");
    render(<Terminal tab={SHELL} back={() => {}} />);
    await act(async () => {});
    await paint("$ sudo openvpn\n[sudo] password for user: ");

    const field = screen.getByLabelText("Password") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.getAttribute("autocomplete")).toBe("off");
    expect(field.getAttribute("autocorrect")).toBe("off");
    expect(field.getAttribute("autocapitalize")).toBe("off");
    expect(field.getAttribute("spellcheck")).toBe("false");
    expect(screen.queryByRole("textbox", { name: "Shell command" })).toBeNull();
    expect(screen.getByText(/asks for a password/)).toBeTruthy();

    FakeWebSocket.sent = [];
    fireEvent.change(field, { target: { value: TYPED } });
    await settle();
    // The tab's own draft stays what it was; the secret is nowhere in the store.
    expect(readDraft(SHELL.id)).toBe("ls -la");
    expect(stored()).not.toContain(TYPED);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(FakeWebSocket.sent.join("")).toBe(`${TYPED}\r`);
    expect(field.value).toBe("");
    expect(document.querySelector(".last-sent")).toBeNull();
    await settle();
    expect(stored()).not.toContain(TYPED);
    expect(fetches.join("\n")).not.toContain(TYPED);

    // The prompt gone, the ordinary composer is back with the tab's draft.
    await paint("$ sudo openvpn\n[sudo] password for user:\n$ ");
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect((screen.getByRole("textbox", { name: "Shell command" }) as HTMLTextAreaElement).value).toBe("ls -la");
  });

  it("drops what was typed but not sent once the prompt goes", async () => {
    render(<Terminal tab={SHELL} back={() => {}} />);
    await act(async () => {});
    await paint("Password:");
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: TYPED } });
    await paint("Password:\nsu: Authentication failure\n$ "); // privacy-check: ok — a prompt string, no credential
    await paint("Password:");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("keeps an agent tab's history out of it too", async () => {
    render(<Terminal tab={AGENT} back={() => {}} />);
    await act(async () => {});
    await paint("● Running sudo\nPassword:");
    FakeWebSocket.sent = [];
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: TYPED } });
    fireEvent.keyDown(screen.getByLabelText("Password"), { key: "Enter" });
    expect(FakeWebSocket.sent.join("")).toBe(`${TYPED}\r`);
    await settle();
    expect(stored()).not.toContain(TYPED);
    expect(fetches.join("\n")).not.toContain(TYPED);
    expect(document.querySelector(".last-sent")).toBeNull();
  });

  it("leaves the composer as it was without a prompt: a draft is kept and a send shows Sent", async () => {
    render(<Terminal tab={SHELL} back={() => {}} />);
    await act(async () => {});
    await paint("$ ");
    expect(screen.queryByLabelText("Password")).toBeNull();
    const field = screen.getByRole("textbox", { name: "Shell command" });
    fireEvent.change(field, { target: { value: "echo hi" } });
    await settle();
    expect(readDraft(SHELL.id)).toBe("echo hi");
    FakeWebSocket.sent = [];
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(FakeWebSocket.sent.join("")).toBe("echo hi\r");
    expect(document.querySelector(".last-sent")?.textContent).toContain("echo hi");
  });
});
