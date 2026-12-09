/**
 * Offline files in the viewer (`docs/mobile_offline_files_plan.md`): a kept
 * file opens from its bytes with nothing asked of the host, and a file
 * opened online is read once and kept.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetBackStackForTests } from "../../../mobile-web/src/backStack";
import { OutboxViewer } from "../../../mobile-web/src/components/OutboxViewer";
import { offlineIdentity } from "../../../mobile-web/src/offline/keep";
import * as store from "../../../mobile-web/src/offline/store";

const text = (body: string) => new TextEncoder().encode(body).buffer;

beforeEach(() => {
  resetBackStackForTests();
  URL.createObjectURL ??= () => "blob:test";
  URL.revokeObjectURL ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the viewer offline", () => {
  it("shows a kept text from its bytes and asks the host nothing", async () => {
    const fetchSpy = vi.fn(async () => { throw new Error("offline"); });
    vi.stubGlobal("fetch", fetchSpy);
    render(<OutboxViewer scope={{ tab: "t1" }} file={{ name: "notes.txt", kind: "text/plain", size: 11, modified: 1 }}
      offline={{ bytes: text("hello world") }} onClose={() => {}} />);
    expect(await screen.findByText("hello world")).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps a text opened online, once it is on screen", async () => {
    const keep = vi.fn(async () => true);
    vi.spyOn(store, "offlineStore").mockReturnValue({ ready: async () => true, keep } as unknown as store.OfflineStore);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("hello world", { status: 200 })));
    render(<OutboxViewer scope={{ tab: "t1" }} file={{ name: "notes.txt", kind: "text/plain", size: 11, modified: 1 }} onClose={() => {}} />);
    await waitFor(() => expect(keep).toHaveBeenCalled());
    const [identity, meta, bytes] = keep.mock.calls[0] as unknown as [string, store.OfflineMeta, ArrayBuffer];
    expect(identity).toBe("outbox/tab/t1/notes.txt");
    expect(meta.name).toBe("notes.txt");
    expect(new TextDecoder().decode(bytes)).toBe("hello world");
  });

  it("keeps nothing while there is no key pair", async () => {
    const keep = vi.fn(async () => true);
    vi.spyOn(store, "offlineStore").mockReturnValue({ ready: async () => false, keep } as unknown as store.OfflineStore);
    const fetchSpy = vi.fn(async () => new Response("hello world", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    render(<OutboxViewer scope={{ tab: "t1" }} file={{ name: "notes.txt", kind: "text/plain", size: 11, modified: 1 }} onClose={() => {}} />);
    expect(await screen.findByText("hello world")).toBeTruthy();
    // The text's own read only: no second read to keep it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(keep).not.toHaveBeenCalled();
  });

  it("names a file by where it came from, never its sealed token", () => {
    expect(offlineIdentity({ files: "p1" }, { name: "a.pdf" }, "docs")).toBe("files/p1/here/docs/a.pdf");
    expect(offlineIdentity({ files: "p1", on: "host" }, { name: "a.pdf" })).toBe("files/p1/host//a.pdf");
    expect(offlineIdentity({ inbox: "t1" }, { name: "x.png" })).toBe("inbox/t1/x.png");
    expect(offlineIdentity({ project: "p1" }, { name: "y.png" })).toBe("outbox/project/p1/y.png");
  });
});
