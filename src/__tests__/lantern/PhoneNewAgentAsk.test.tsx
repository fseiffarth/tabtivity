/** New agent from the Inbox, the project screen's side: the real screen takes
 * the ask its picker left and opens its own sheet, once. */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestNewAgent, takeNewAgentRequest } from "../../../mobile-web/src/newAgentRequest";
import { Project } from "../../../mobile-web/src/screens/Project";

const noop = () => {};
beforeEach(() => {
  localStorage.clear();
  document.documentElement.setAttribute("data-ui", "lantern");
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => String(input).endsWith("/outbox")
    ? new Response(JSON.stringify({ files: [] }), { status: 200 })
    : new Response(JSON.stringify({ project: { id: "p1", label: "Alpha", status: "active" }, desktop_available: true, shells: true, agents: [{ id: "claude", label: "Claude", modes: [] }], tabs: [] }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  takeNewAgentRequest("p1");
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-ui");
});

describe("a project opened for New agent", () => {
  it("opens its sheet when asked, and not otherwise", async () => {
    const plain = render(<Project id="p1" back={noop} terminal={noop} />);
    await screen.findByRole("button", { name: /New agent/ });
    expect(screen.queryByRole("dialog")).toBeNull();
    plain.unmount();
    requestNewAgent("p1");
    render(<Project id="p1" back={noop} terminal={noop} />);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(takeNewAgentRequest("p1")).toBe(false);
  });
});
