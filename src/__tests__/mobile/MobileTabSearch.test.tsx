/**
 * The phone's search finds tabs (`TabSearch.tsx`): the desktop matches names
 * and session ids (`GET /tabs/search`), the phone lists what it answers.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FilesLibrary } from "../../../mobile-web/src/components/FilesLibrary";
import { TabSearchBox } from "../../../mobile-web/src/components/TabSearch";

const hit = { id: "t1", label: "UI work", kind: "agent", agent_label: "Claude", available: true, viewer_busy: false, project_id: "p1", project_label: "Aurora", matched: "label" };

const serve = (tabs: unknown, status = 200) => {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    const [body, code] = url.includes("/tabs/search") ? [tabs, status] : url.includes("/files/search") ? [{ hits: [], truncated: false }, 200] : [{ entries: [], truncated: false }, 200];
    return Promise.resolve(new Response(JSON.stringify(body), { status: code as number, headers: { "content-type": "application/json" } }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return () => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/tabs/search"));
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("the phone's tab search", () => {
  it("lists the project's tabs above its files and opens the tapped one", async () => {
    const asked = serve({ tabs: [hit] });
    const onTab = vi.fn();
    render(<FilesLibrary projectId="p1" label="Aurora" onClose={() => {}} focusSearch onTab={onTab} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search tabs and files" }), { target: { value: "ui work" } });
    const found = await screen.findByRole("region", { name: "Tabs" });
    expect(asked()).toEqual(["/api/v1/tabs/search?q=ui%20work&project=p1"]);
    expect(found.textContent).not.toContain("session id matches");
    fireEvent.click(within(found).getByRole("button", { name: /UI work/ }));
    expect(onTab).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }));
  });

  it("says when it was the session id that matched", async () => {
    serve({ tabs: [{ ...hit, matched: "session" }] });
    render(<TabSearchBox projectId="p1" onOpen={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "11111111" } });
    expect((await screen.findByRole("region", { name: "Tabs" })).textContent).toContain("session id matches");
  });

  it("asks for no tabs where nothing would open one, and stays quiet on an older desktop", async () => {
    const asked = serve({ error: "not_found" }, 404);
    render(<FilesLibrary projectId="p1" label="Aurora" onClose={() => {}} focusSearch />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the project's files" }), { target: { value: "ui" } });
    await screen.findByText(/No file or folder has that/);
    expect(asked()).toEqual([]);
    cleanup();
    render(<TabSearchBox projectId="p1" onOpen={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ui" } });
    await waitFor(() => expect(screen.getByText("No tab has that name or session id.")).toBeTruthy());
  });
});
