/**
 * `ScheduleSheet` on its own (opening it from the Project screen is
 * MobileProjectSchedule). What the sheet itself promises: the three rule shapes
 * cross the wire as the desktop's own JSON — weekdays sorted, `once` as a local
 * stamp — the empty-prompt / no-weekday refusal sends nothing, an edit fills
 * the form and PUTs against the schedule's id, and a closed desktop disables
 * every control rather than letting a write fail one at a time.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScheduledPrompt } from "../../../mobile-web/src/api";
import { ScheduleSheet } from "../../../mobile-web/src/screens/ScheduleSheet";
import { BRAND } from "../../lib/brand";

// The phone's clock field follows the phone's own locale; pin the 24-hour face
// so typing "18" means the same hour on every machine that runs this.
vi.mock("../../../mobile-web/src/terminal/chatTimes", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/terminal/chatTimes")>()),
  phoneUse24h: () => true,
}));

const TAB = "tab one";
const PATH = "/api/v1/tabs/tab%20one/schedules";

let schedules: ScheduledPrompt[] = [];
// What the tab's stored session and its CLI's usage panel answer; unset = the
// route fails, as for a tab with no stored session.
let transcriptUsage: unknown;
let statusUsage: unknown;
const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const tabPath = "/api/v1/tabs/tab%20one";
  if (url.startsWith(`${tabPath}/transcript`)) {
    return transcriptUsage === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify({ transcript: { entries: [], truncated: false, usage: transcriptUsage } }), { status: 200 });
  }
  if (url.startsWith(`${tabPath}/status`)) {
    return statusUsage === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify({ report: { state: "idle", label: "", project: "", today: { prompts: 0, worked_s: 0, decisions: 0, done: 0 }, usage: statusUsage } }), { status: 200 });
  }
  if (!url.startsWith(PATH)) throw new Error(`unexpected ${method} ${url}`);
  if (method === "POST") {
    schedules = [...schedules, { id: `s${schedules.length + 1}`, ...JSON.parse(String(init?.body)) }];
  } else if (method === "PUT") {
    const id = decodeURIComponent(url.slice(PATH.length + 1));
    schedules = schedules.map((s) => (s.id === id ? { id, ...JSON.parse(String(init?.body)) } : s));
  } else if (method === "DELETE") {
    const id = decodeURIComponent(url.slice(PATH.length + 1));
    schedules = schedules.filter((s) => s.id !== id);
  }
  return new Response(JSON.stringify({ schedules, time_zone: "Europe/Berlin", next_runs: { s1: "2026-09-16T09:00" } }), { status: 200 });
});

const calls = (method: string) => fetchMock.mock.calls.filter(([, init]) => (init?.method ?? "GET") === method);
const lastBody = (method: string) => {
  const list = calls(method);
  return JSON.parse(String(list[list.length - 1][1]?.body));
};

beforeEach(() => {
  schedules = [];
  transcriptUsage = undefined;
  statusUsage = undefined;
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  fetchMock.mockClear();
  vi.unstubAllGlobals();
});

describe("Mobile schedule sheet", () => {
  it("creates a daily rule with the desktop's payload shape, then clears the form", async () => {
    render(<ScheduleSheet tabId={TAB} label="Claude" onClose={() => {}} />);
    expect(await screen.findByText("No prompts are scheduled for this tab.")).toBeTruthy();
    expect(screen.getByText("Desktop time zone: Europe/Berlin")).toBeTruthy();
    // A new schedule starts as an "In …" one-time prompt; recurring is opt-in.
    expect((screen.getByLabelText("Recurrence") as HTMLSelectElement).value).toBe("in");
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Review the diff" } });
    fireEvent.change(screen.getByLabelText("Recurrence"), { target: { value: "daily" } });
    fireEvent.change(screen.getByLabelText("Desktop-local time (h)"), { target: { value: "07" } });
    fireEvent.change(screen.getByLabelText("Desktop-local time (min)"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls("POST")).toHaveLength(1));
    expect(lastBody("POST")).toEqual({ enabled: true, message: "Review the diff", rule: { type: "daily", time: "07:30" } });
    expect(await screen.findByText("Daily · 07:30")).toBeTruthy();
    expect(screen.getByText("Next: 2026-09-16 09:00 (Europe/Berlin)")).toBeTruthy();
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("");
    expect((screen.getByLabelText("Recurrence") as HTMLSelectElement).value).toBe("in");
  });

  it("sends the weekdays sorted, and refuses a rule with none picked without a request", async () => {
    render(<ScheduleSheet tabId={TAB} onClose={() => {}} initialMessage="Nightly build" />);
    await screen.findByText("No prompts are scheduled for this tab.");
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("Nightly build");
    fireEvent.change(screen.getByLabelText("Recurrence"), { target: { value: "weekdays" } });
    // Mon–Fri are preselected; drop them all, then pick Sun and Wed in that order.
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri"]) fireEvent.click(screen.getByLabelText(day));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert").textContent).toBe("Enter a prompt and choose at least one weekday.");
    expect(calls("POST")).toHaveLength(0);
    fireEvent.click(screen.getByLabelText("Sun"));
    fireEvent.click(screen.getByLabelText("Wed"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls("POST")).toHaveLength(1));
    expect(lastBody("POST").rule).toEqual({ type: "weekdays", weekdays: [3, 7], time: "09:00" });
    expect(await screen.findByText("Wed, Sun · 09:00")).toBeTruthy();
  });

  it("sends a one-time rule as the typed local stamp and lists it with a space for the T", async () => {
    render(<ScheduleSheet tabId={TAB} onClose={() => {}} />);
    await screen.findByText("No prompts are scheduled for this tab.");
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Ship it" } });
    fireEvent.change(screen.getByLabelText("Recurrence"), { target: { value: "once" } });
    // The day from the phone's date picker, the hour in the shared clock field.
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-24" } });
    fireEvent.change(screen.getByLabelText("Time (h)"), { target: { value: "18" } });
    fireEvent.change(screen.getByLabelText("Time (min)"), { target: { value: "00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls("POST")).toHaveLength(1));
    expect(lastBody("POST").rule).toEqual({ type: "once", at: "2026-12-24T18:00" });
    expect(await screen.findByText("2026-12-24 18:00")).toBeTruthy();
  });

  it("refuses an empty prompt without a request", async () => {
    render(<ScheduleSheet tabId={TAB} onClose={() => {}} />);
    await screen.findByText("No prompts are scheduled for this tab.");
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(calls("POST")).toHaveLength(0);
  });

  it("edits in place — the form fills from the rule and the save PUTs against its id, keeping its enabled state", async () => {
    schedules = [{ id: "s1", enabled: false, message: "Old text", rule: { type: "weekdays", weekdays: [1, 5], time: "10:15" } }];
    render(<ScheduleSheet tabId={TAB} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.getByText("Edit schedule")).toBeTruthy();
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("Old text");
    expect((screen.getByLabelText("Recurrence") as HTMLSelectElement).value).toBe("weekdays");
    expect((screen.getByLabelText("Desktop-local time (h)") as HTMLInputElement).value).toBe("10");
    expect((screen.getByLabelText("Desktop-local time (min)") as HTMLInputElement).value).toBe("15");
    expect((screen.getByLabelText("Mon") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Tue") as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "New text" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls("PUT")).toHaveLength(1));
    expect(String(calls("PUT")[0][0])).toBe(`${PATH}/s1`);
    expect(lastBody("PUT")).toEqual({ enabled: false, message: "New text", rule: { type: "weekdays", weekdays: [1, 5], time: "10:15" } });
    expect(calls("POST")).toHaveLength(0);
    await waitFor(() => expect(screen.getByText("Add schedule")).toBeTruthy());
  });

  it("Cancel leaves an edit without writing, and the toggle and Delete address the rule's id", async () => {
    schedules = [{ id: "s1", enabled: true, message: "Keep", rule: { type: "daily", time: "09:00" }, last: { occurrence: "x", result: "delivered", at: "2026-09-15T09:00:00Z" } }];
    render(<ScheduleSheet tabId={TAB} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Add schedule")).toBeTruthy();
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByText(/Last: delivered/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Enabled"));
    await waitFor(() => expect(calls("PUT")).toHaveLength(1));
    expect(lastBody("PUT")).toMatchObject({ enabled: false, message: "Keep" });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls("DELETE")).toHaveLength(1));
    expect(String(calls("DELETE")[0][0])).toBe(`${PATH}/s1`);
    expect(await screen.findByText("No prompts are scheduled for this tab.")).toBeTruthy();
  });

  it("disables the whole form when the desktop is closed, and says why", async () => {
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: "desktop_unavailable" }), { status: 503 }));
    render(<ScheduleSheet tabId={TAB} onClose={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toBe(`Open desktop ${BRAND.display} to manage scheduled prompts.`);
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByLabelText("Recurrence") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the form live when the host answered off its files with no window (H3), and says so", async () => {
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ schedules: [], time_zone: "Europe/Berlin", next_runs: {}, desktop_available: false }), { status: 200 }));
    render(<ScheduleSheet tabId={TAB} onClose={() => {}} />);
    expect((await screen.findByRole("status")).textContent).toContain(`The ${BRAND.display} window is closed`);
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("closes from ✕ and the backdrop, not from a tap inside the sheet", async () => {
    const onClose = vi.fn();
    render(<ScheduleSheet tabId={TAB} onClose={onClose} />);
    await screen.findByText("No prompts are scheduled for this tab.");
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("presentation"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
  describe("when the tab's usage limit is hit", () => {
    // 10:00 UTC; a window resetting at 12:00 UTC puts the default at 12:10 UTC,
    // 13:10 on the desktop's Berlin clock.
    const NOW = new Date("2026-12-02T10:00:00Z");
    const RESET_SECS = Date.parse("2026-12-02T12:00:00Z") / 1000;
    const field = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
    const open = async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      render(<ScheduleSheet tabId={TAB} onClose={() => {}} />);
      await screen.findByText("No prompts are scheduled for this tab.");
    };

    it("defaults to ten minutes after the reset, says so, and Save stores that instant", async () => {
      transcriptUsage = { session: { used: 100, resetsAt: RESET_SECS }, week: { used: 40 } };
      await open();
      await waitFor(() => expect(field("Hours from now")).toBe("2"));
      expect(field("Minutes from now")).toBe("10");
      expect(screen.getByRole("status").textContent).toMatch(/10 min after the usage limit resets/);
      fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "continue" } });
      // Time passes with the sheet open: the stored instant does not move.
      vi.setSystemTime(new Date(NOW.getTime() + 7 * 60_000));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(calls("POST")).toHaveLength(1));
      expect(lastBody("POST")).toEqual({ enabled: true, message: "continue", rule: { type: "once", at: "2026-12-02T13:10" } });
    });

    it("reads a Claude tab's exhausted usage panel through the status route", async () => {
      statusUsage = { label: "Claude", supported: true, cached: true, raw: "Current session: 100% used · resets 12pm (UTC)\nCurrent week (all models): 38% used · resets Mon 9am", readAt: NOW.getTime() };
      await open();
      await waitFor(() => expect(field("Hours from now")).toBe("2"));
      expect(field("Minutes from now")).toBe("10");
      expect(screen.getByRole("status").textContent).toContain("12pm (UTC)");
    });

    it("keeps the one-hour default when a reset is merely known, not hit", async () => {
      statusUsage = { label: "Claude", supported: true, cached: true, raw: "Current session: 71% used · resets 12pm (UTC)", readAt: NOW.getTime() };
      transcriptUsage = undefined;
      await open();
      await waitFor(() => expect(statusUsage).toBeDefined());
      expect(field("Hours from now")).toBe("1");
      expect(field("Minutes from now")).toBe("0");
      expect(screen.queryByRole("status")).toBeNull();
      fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "later" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(calls("POST")).toHaveLength(1));
      expect(lastBody("POST").rule).toEqual({ type: "once", at: "2026-12-02T12:00" });
    });

    it("rounds the anchored instant up to the minute when the reset has seconds", async () => {
      // Resets 12:00:30 UTC: reset + 10 min is 12:10:30, so the stored minute is 12:11 UTC (13:11 Berlin), never 12:10.
      transcriptUsage = { session: { used: 100, resetsAt: RESET_SECS + 30 } };
      await open();
      await waitFor(() => expect(field("Hours from now")).toBe("2"));
      expect(field("Minutes from now")).toBe("11");
      fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "continue" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(calls("POST")).toHaveLength(1));
      expect(lastBody("POST").rule).toEqual({ type: "once", at: "2026-12-02T13:11" });
    });

    it("does not carry the anchor into an edit that then switches to \"In …\"", async () => {
      transcriptUsage = { session: { used: 100, resetsAt: RESET_SECS } };
      schedules = [{ id: "s1", enabled: true, message: "daily one", rule: { type: "daily", time: "09:00" } } as ScheduledPrompt];
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      render(<ScheduleSheet tabId={TAB} onClose={() => {}} />);
      await waitFor(() => expect(field("Minutes from now")).toBe("10"));
      expect(screen.getByRole("status")).toBeTruthy();
      fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
      fireEvent.change(screen.getByLabelText("Recurrence"), { target: { value: "in" } });
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("drops the anchor as soon as a box is edited", async () => {
      transcriptUsage = { session: { used: 100, resetsAt: RESET_SECS } };
      await open();
      await waitFor(() => expect(field("Minutes from now")).toBe("10"));
      fireEvent.change(screen.getByLabelText("Minutes from now"), { target: { value: "5" } });
      expect(screen.queryByRole("status")).toBeNull();
      fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "sooner" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(calls("POST")).toHaveLength(1));
      // Counted from the save: 10:00 UTC + 2 h 5 min, on the Berlin clock.
      expect(lastBody("POST").rule).toEqual({ type: "once", at: "2026-12-02T13:05" });
    });
  });
});
