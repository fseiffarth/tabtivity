/**
 * The phone's resume sheet on the window's side (`docs/chat_resume_plan.md`,
 * Phone): `tab_chats` lists the folder's earlier chats as the Reader's Resume
 * menu does, under opaque ids only, and `resume_chat` turns a listed id — or
 * the words of a `/resume <words>` — back into the chat and resumes it the
 * Reader's way. Refused while the agent works, for its own chat, and for a
 * tab the window cannot resume.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));
const resumed = vi.fn();
vi.mock("../../lib/agents/agentChats", async (original) => ({
  ...(await original<typeof import("../../lib/agents/agentChats")>()),
  resumeAgentChat: (...args: unknown[]) => resumed(...args),
}));

import { MobileBridgeHost } from "../../components/mobile/MobileBridgeHost";
import { chatOfToken, forgetMobileChats, phoneChatRows } from "../../lib/mobileChats";
import { useActivityStore } from "../../stores/activity";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { ProjectEntry, Settings } from "../../types";
import { BRAND, MOBILE_ACCESS_KEY, NAMES } from "../../lib/brand";

const local: ProjectEntry = {
  id: "loc", name: "loc", status: "active", position: 1,
  local_file: "/state/projects/loc/project.json", directory: "/work/loc", [MOBILE_ACCESS_KEY]: true,
} as ProjectEntry;
const remote: ProjectEntry = {
  ...local, id: "rem", name: "rem", directory: "/state/projects/rem",
  remote: { host: "h.invalid", user: "u", remote_path: "/srv" } as ProjectEntry["remote"], mirror: "/mirrors/rem",
} as ProjectEntry;

const tmux = (name: string) => `${BRAND.slug}-${name}-123456789`;
const agentTab = (key: string, over: Partial<TabEntry> = {}): TabEntry => ({
  key, label: key, kind: "agent", cmd: "claude", cwd: "/work/loc", tmuxSession: tmux(key),
  scheduleTargetId: `target-${key}`, sessionId: `launch-${key}`, ...over,
} as TabEntry);

/** What `agent_tab_chats` holds for the folder: two pages. */
const PAGES = [
  {
    supported: true,
    chats: [
      { id: "c-now", title: "the chat it is in", updated: 30, current: true },
      { id: "c-tests", title: "fix the flaky tests", last: "and the lint", started: "2026-12-01T09:00:00Z", updated: 20, current: false },
    ],
    next: 2,
  },
  {
    supported: true,
    chats: [
      { id: "c-docs", title: "write the docs", updated: 10, current: false },
      { id: "c-docs2", title: "docs again", updated: 5, current: false },
    ],
  },
];

/** The opaque id the mocked `mobile_opaque_id` mints (no raw id inside). */
const minted = (value: string) => `chat:${btoa(value).replace(/=+$/u, "")}`;

async function ask(request: Record<string, unknown>) {
  const listener = vi.mocked(listen).mock.calls.find(([name]) => name === NAMES.mobileDesktopEvent);
  const deliver = listener![1] as (event: { payload: unknown }) => void;
  const invokeMock = vi.mocked(invoke);
  invokeMock.mockClear();
  deliver({ payload: request });
  await vi.waitFor(() => expect(invokeMock.mock.calls.some(([c]) => c === "mobile_desktop_respond")).toBe(true));
  const call = invokeMock.mock.calls.find(([c]) => c === "mobile_desktop_respond");
  return (call?.[1] as { response: Record<string, unknown> }).response;
}

const at = (key: string, project = "loc") => ({ project_id: project, tmux_session: tmux(key) });

describe("Mobile bridge — the phone's resume sheet", () => {
  beforeEach(async () => {
    forgetMobileChats();
    resumed.mockReset();
    resumed.mockResolvedValue("resumed");
    vi.mocked(invoke).mockImplementation((command: string, args?: unknown) => {
      if (command === "agent_tab_chats") {
        const { offset } = args as { offset: number };
        return Promise.resolve(PAGES[offset === 2 ? 1 : 0]);
      }
      if (command === "mobile_opaque_id") {
        const { domain, value } = args as { domain: string; value: string };
        return Promise.resolve(domain === "chat" ? minted(value) : `${domain}-${value}`);
      }
      if (command === "agent_schedules_list") return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
    vi.mocked(listen).mockResolvedValue(() => {});
    useProjectsStore.setState({ projects: [local, remote], activeId: null, loaded: true } as never);
    useSettingsStore.setState({ settings: {} as Settings, loaded: true });
    useTabsStore.setState({
      scope: "root",
      tabsByScope: {
        loc: [agentTab("claude"), agentTab("fresh", { sessionId: undefined }), agentTab("vibe", { cmd: "vibe" })],
        rem: [agentTab("onhost", { location: "remote" })],
      },
    } as never);
    useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
    render(<MobileBridgeHost />);
    await vi.waitFor(() => expect(vi.mocked(listen).mock.calls.length).toBeGreaterThan(0));
  });

  afterEach(() => {
    cleanup();
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
    useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  });

  it("lists a page under opaque ids, with the folder and offset the Reader would ask", async () => {
    const page = await ask({ type: "tab_chats", request_id: "l1", ...at("claude"), offset: 0 });
    expect(page).toMatchObject({ status: "tab_chats", supported: true, next: 2 });
    const chats = page.chats as { id: string; title: string; current: boolean; last?: string }[];
    expect(chats.map((chat) => chat.title)).toEqual(["the chat it is in", "fix the flaky tests"]);
    expect(chats[1]).toMatchObject({ last: "and the lint", started: "2026-12-01T09:00:00Z", current: false });
    expect(chats[0].current).toBe(true);
    // The CLI's ids never cross; each is minted over the tab's launch id too.
    expect(JSON.stringify(page)).not.toContain("c-tests");
    expect(chats[1].id).toBe(minted("launch-claude\nc-tests"));
    const listCall = vi.mocked(invoke).mock.calls.find(([c]) => c === "agent_tab_chats");
    expect(listCall?.[1]).toMatchObject({ agent: "claude", projectId: "loc", tabDir: "/work/loc", sessionId: "launch-claude", offset: 0 });
  });

  it("resumes a listed chat by its opaque id, and refuses the tab's own", async () => {
    const page = await ask({ type: "tab_chats", request_id: "l2", ...at("claude") });
    const [own, other] = page.chats as { id: string }[];
    expect(await ask({ type: "resume_chat", request_id: "r1", ...at("claude"), chat: other.id })).toEqual({ status: "seen" });
    expect(resumed).toHaveBeenCalledWith("loc", expect.objectContaining({ key: "claude" }), "/work/loc", "c-tests");
    expect(await ask({ type: "resume_chat", request_id: "r2", ...at("claude"), chat: own.id }))
      .toMatchObject({ status: "error", code: "chat_current" });
    expect(resumed).toHaveBeenCalledTimes(1);
  });

  it("finds an id the window no longer holds in the newest pages, and refuses one it cannot find", async () => {
    // A window that reloaded since the sheet listed: nothing kept.
    const token = minted("launch-claude\nc-docs");
    expect(await ask({ type: "resume_chat", request_id: "r3", ...at("claude"), chat: token })).toEqual({ status: "seen" });
    expect(resumed).toHaveBeenLastCalledWith("loc", expect.anything(), "/work/loc", "c-docs");
    // Another tab's id for the same chat names nothing here.
    expect(await ask({ type: "resume_chat", request_id: "r4", ...at("claude"), chat: minted("launch-other\nc-docs") }))
      .toMatchObject({ status: "error", code: "chat_not_found" });
    expect(resumed).toHaveBeenCalledTimes(1);
  });

  it("resolves a /resume's words as the Reader does: one resumes, several or none are refused", async () => {
    expect(await ask({ type: "resume_chat", request_id: "q1", ...at("claude"), query: "flaky" })).toEqual({ status: "seen" });
    expect(resumed).toHaveBeenLastCalledWith("loc", expect.anything(), "/work/loc", "c-tests");
    expect(await ask({ type: "resume_chat", request_id: "q2", ...at("claude"), query: "docs" }))
      .toMatchObject({ status: "error", code: "chat_ambiguous" });
    expect(await ask({ type: "resume_chat", request_id: "q3", ...at("claude"), query: "nothing like it" }))
      .toMatchObject({ status: "error", code: "chat_not_found" });
    expect(resumed).toHaveBeenCalledTimes(1);
  });

  it("refuses while the agent works or asks, as the Reader's Resume is disabled then", async () => {
    const page = await ask({ type: "tab_chats", request_id: "l3", ...at("claude") });
    const other = (page.chats as { id: string }[])[1];
    useActivityStore.setState({ busyByTab: { "loc:claude": true } });
    expect(await ask({ type: "resume_chat", request_id: "b1", ...at("claude"), chat: other.id }))
      .toMatchObject({ status: "error", code: "tab_busy" });
    useActivityStore.setState({ busyByTab: {}, attentionByTab: { "loc:claude": "decision" } });
    expect(await ask({ type: "resume_chat", request_id: "b2", ...at("claude"), query: "flaky" }))
      .toMatchObject({ status: "error", code: "tab_busy" });
    expect(resumed).not.toHaveBeenCalled();
  });

  it("says why a tab has no chats to resume", async () => {
    expect(await ask({ type: "tab_chats", request_id: "u1", ...at("onhost", "rem") }))
      .toMatchObject({ status: "error", code: "remote_tab" });
    expect(await ask({ type: "tab_chats", request_id: "u2", ...at("fresh") }))
      .toMatchObject({ status: "error", code: "chats_unsupported" });
    expect(await ask({ type: "resume_chat", request_id: "u3", ...at("vibe"), query: "x" }))
      .toMatchObject({ status: "error", code: "chats_unsupported" });
    expect(await ask({ type: "tab_chats", request_id: "u4", ...at("gone") }))
      .toMatchObject({ status: "error", code: "tab_not_found" });
    expect(resumed).not.toHaveBeenCalled();
  });
});

describe("mobileChats", () => {
  beforeEach(() => forgetMobileChats());

  it("drops a chat whose id cannot be minted and keeps the others' ids", async () => {
    const chats = [
      { id: "a", title: "A", updated: 2, current: false },
      { id: "b", title: "B", updated: 1, current: false },
    ];
    const mint = (value: string) => value.endsWith("\nb") ? Promise.reject(new Error("too long")) : Promise.resolve(`t-${value.length}`);
    const rows = await phoneChatRows("p:1", "launch", chats, mint);
    expect(rows).toEqual([{ id: "t-8", title: "A", updated: 2, current: false }]);
    const list = vi.fn();
    expect(await chatOfToken("p:1", "launch", "t-8", list, mint)).toMatchObject({ id: "a" });
    expect(list).not.toHaveBeenCalled();
    // Kept per pane: another tab's lookup reads its own pages.
    list.mockResolvedValue({ supported: false, chats: [] });
    expect(await chatOfToken("p:2", "launch", "t-8", list, mint)).toBeUndefined();
    expect(list).toHaveBeenCalledTimes(1);
  });
});
