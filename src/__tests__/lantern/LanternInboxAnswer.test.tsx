/**
 * Answering from the Inbox: an asking agent's card with the desktop's
 * question, and the card of a desktop that sends none.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityTab } from "../../../mobile-web/src/api";
import { NeedsYou } from "../../../mobile-web/src/components/NeedsYou";

const fetchMock = vi.fn();
const posted: { url: string; body: unknown }[] = [];
let answer: () => Promise<Response>;
let tabs: ActivityTab[];

const signature = "0123456789abcdef0123456789abcdef";
const question = { text: "Do you want to proceed?", command: "cargo build\n  --release", options: ["Yes", "No"], signature };

function tab(id: string, extra: Record<string, unknown> = {}): ActivityTab {
  return { id, label: id, kind: "agent", agent_status: "question", available: true, viewer_busy: false, project_id: "p1", project_label: "Alpha", ...extra } as ActivityTab;
}

const open = vi.fn();
const show = () => render(<NeedsYou inbox="list" lantern={{ calm: true, onLamp: () => {} }} alerts={null} onAlerts={() => {}} seen={[]} open={open} todo={() => {}} mail={() => {}} showAgents={() => {}} />);
const card = (name: string) => screen.getByRole("article", { name });
const buttons = (name: string) => within(card(name)).getAllByRole("button").slice(1) as HTMLButtonElement[];

beforeEach(() => {
  localStorage.clear();
  posted.length = 0;
  answer = async () => new Response(JSON.stringify({ answered: true }), { status: 200 });
  tabs = [tab("one", { question })];
  fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/answer")) {
      posted.push({ url, body: JSON.parse(String(init?.body)) });
      return answer();
    }
    return new Response(JSON.stringify({ tabs, desktop_available: true }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  open.mockReset();
  vi.unstubAllGlobals();
});

describe("the Inbox's asking card", () => {
  it("shows the whole command and one button per answer, the first the one violet", async () => {
    show();
    await screen.findByText("Do you want to proceed?");
    expect(card("one").querySelector("pre")?.textContent).toBe(question.command);
    expect(buttons("one").map((button) => button.textContent?.replace(/untested/i, ""))).toEqual(["Yes", "No"]);
    expect(card("one").querySelectorAll(".primary")).toHaveLength(1);
  });

  it("sends the question's signature and the button once, however often it is tapped", async () => {
    let finish: (response: Response) => void = () => {};
    answer = () => new Promise((resolve) => { finish = resolve; });
    show();
    const no = await screen.findByRole("button", { name: "No" });
    fireEvent.click(no);
    fireEvent.click(no);
    await waitFor(() => expect(buttons("one").every((button) => button.disabled)).toBe(true));
    expect(posted).toEqual([{ url: "/api/v1/tabs/one/answer", body: { signature, option: 1 } }]);
    finish(new Response(JSON.stringify({ answered: true }), { status: 200 }));
    await screen.findByText("Answer sent.");
    expect(within(card("one")).queryByRole("button", { name: "Yes" })).toBeNull();
  });

  it("says the question changed on 409 and shows what is asked now", async () => {
    answer = async () => {
      tabs = [tab("one", { question: { text: "Delete the branch?", options: ["Keep", "Delete"], signature: "f".repeat(32) } })];
      return new Response(JSON.stringify({ error: "question_changed" }), { status: 409 });
    };
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Yes" }));
    await screen.findByText("Delete the branch?");
    expect(within(card("one")).getByRole("alert").textContent).toBe("The question changed. Here is what it asks now.");
  });

  it("never paints violet when several agents ask", async () => {
    tabs = [tab("one", { question }), tab("two", { question: { ...question, signature: "a".repeat(32) } })];
    show();
    await screen.findAllByText("Do you want to proceed?");
    expect(document.querySelectorAll(".inbox-ask .primary")).toHaveLength(0);
  });

  it("offers only the chat for a question without answers, and Answer on an older desktop", async () => {
    tabs = [tab("chat", { question: { text: "Which colours?", options: [], signature } }), tab("old"), tab("odd", { question: { text: "?", options: "Yes", signature } })];
    show();
    await screen.findByText("Which colours?");
    expect(buttons("chat").map((button) => button.textContent)).toEqual(["Open chat"]);
    expect(buttons("old").map((button) => button.textContent)).toEqual(["Answer"]);
    expect(buttons("odd").map((button) => button.textContent)).toEqual(["Answer"]);
    fireEvent.click(buttons("chat")[0]);
    expect(open).toHaveBeenCalledWith("p1", expect.objectContaining({ id: "chat" }));
    expect(posted).toEqual([]);
  });
});
