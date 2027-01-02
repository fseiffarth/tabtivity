/** A text document's markup on the phone: it is listed like any other, and
 *  opening it shows the file — never the marking view, which draws on PDFs
 *  and pictures only. */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../mobile-web/src/components/MarkupView", () => ({ MarkupView: () => <div data-testid="markup-view" /> }));

import { OutboxViewer } from "../../../mobile-web/src/components/OutboxViewer";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("# Title\n\nbody words", { status: 200, headers: { "content-type": "text/plain" } })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("opens a text document's markup as the file", async () => {
  render(<OutboxViewer scope={{ files: "p1" }} file={{ name: "notes.md", kind: "text/plain", size: 20, modified: 1, ref: "tok" }} onClose={() => {}} startMarking
    newTab={{ onSend: async () => ({}) } as never} />);
  await waitFor(() => expect(document.body.textContent).toContain("notes"));
  expect(screen.queryByTestId("markup-view")).toBeNull();
});
