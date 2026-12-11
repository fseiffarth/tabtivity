/**
 * The phone's Lantern logic (plan step C), pure: the Quay deck's order and
 * its "Later", Surfacing's trigger, the bloom's petals per place, the Tide's
 * stops and stepping, and how a phone tab row reads as a lamp.
 */
import { describe, expect, it } from "vitest";
import type { ActivityTab, MobileAlertItem } from "../../../mobile-web/src/api";
import { bloomActions, BLOOM_ORDER } from "../../../mobile-web/src/components/lantern/bloom";
import { tabCli, tabGlyphKind, tabLook } from "../../../mobile-web/src/components/lantern/phoneLantern";
import { deckOrder, pruneLater, quayCards, sendLater, surfacingKey } from "../../../mobile-web/src/components/lantern/quayOrder";
import { nextAhead, nowStopIndex, phoneTideInputs, tideStep, tideStops } from "../../../mobile-web/src/components/lantern/tidePhone";
import { lanternCliOfTab } from "../../components/lantern/tabLantern";
import { AGENT_CLI_ROWS } from "../../lib/agents/agentCliTable";
import { lanternLook } from "../../lib/lantern/look";

function tab(id: string, status: ActivityTab["agent_status"], extra: Partial<ActivityTab> = {}): ActivityTab {
  return { id, label: id, kind: "agent", agent_status: status, available: true, viewer_busy: false, project_id: "p1", project_label: "Alpha", ...extra };
}
const alert = (title: string, severity: MobileAlertItem["severity"], extra: Partial<MobileAlertItem> = {}): MobileAlertItem => ({ kind: "task", severity, title, detail: "", all_day: false, alert_id: `row-${title}`, task_id: `task-${title}`, ...extra });

const keys = (cards: { key: string }[]) => cards.map((card) => card.key);

describe("the Quay deck's order", () => {
  it("puts a red alert first, then asking and cut-off tabs, finished ones, and the reminders last", () => {
    const cards = quayCards(
      [tab("ask", "question"), tab("cut", "interrupted")],
      [tab("done", "done")],
      [alert("soon", "soon"), alert("late", "overdue")],
    );
    expect(keys(cards)).toEqual(["alert:row-late", "tab:ask", "tab:cut", "tab:done", "alert:row-soon"]);
    expect(cards.map((card) => card.kind)).toEqual(["alert", "asking", "interrupted", "finished", "alert"]);
  });

  it("keys an alert with no handle by its own facts", () => {
    const [card] = quayCards([], [], [alert("x", "now", { alert_id: undefined, at: "t" })]);
    expect(card.key).toBe("alert:task-t-x-0");
  });

  it("sends a card Later to the back, the latest Later last", () => {
    const cards = quayCards([tab("a", "question"), tab("b", "question"), tab("c", "question")], [], []);
    let later = sendLater([], "tab:a");
    expect(keys(deckOrder(cards, later))).toEqual(["tab:b", "tab:c", "tab:a"]);
    later = sendLater(later, "tab:b");
    expect(keys(deckOrder(cards, later))).toEqual(["tab:c", "tab:a", "tab:b"]);
    // Sent back again: it moves behind the others, never listed twice.
    later = sendLater(later, "tab:a");
    expect(later).toEqual(["tab:b", "tab:a"]);
    expect(keys(deckOrder(cards, later))).toEqual(["tab:c", "tab:b", "tab:a"]);
  });

  it("forgets a Later whose card left the deck", () => {
    const cards = quayCards([tab("b", "question")], [], []);
    expect(keys(deckOrder(cards, ["tab:gone", "tab:b"]))).toEqual(["tab:b"]);
    expect(pruneLater(["tab:gone", "tab:b"], cards)).toEqual(["tab:b"]);
    const same = ["tab:b"];
    expect(pruneLater(same, cards)).toBe(same);
  });
});

describe("Surfacing", () => {
  it("flies only a tab that just started asking, never on the first draw", () => {
    expect(surfacingKey(null, { key: "tab:a", kind: "asking" })).toBeNull();
    expect(surfacingKey(new Set(), { key: "tab:a", kind: "asking" })).toBe("tab:a");
    expect(surfacingKey(new Set(["tab:a"]), { key: "tab:a", kind: "asking" })).toBeNull();
    expect(surfacingKey(new Set(), { key: "tab:a", kind: "finished" })).toBeNull();
    expect(surfacingKey(new Set(), { key: "alert:x", kind: "alert" })).toBeNull();
    expect(surfacingKey(new Set(), undefined)).toBeNull();
  });
});

describe("the bloom's petals", () => {
  it("offers on Home only what Home already does", () => {
    expect(bloomActions({ place: "home", kind: "agent", status: "question", available: true })).toEqual(["answer", "open"]);
    expect(bloomActions({ place: "home", kind: "agent", status: "working", available: true })).toEqual(["open"]);
    expect(bloomActions({ place: "home", kind: "agent", status: "interrupted", available: true })).toEqual(["open", "continue"]);
    expect(bloomActions({ place: "home", kind: "agent", status: "interrupted", available: true, aiOff: true })).toEqual(["open"]);
    expect(bloomActions({ place: "home", kind: "agent", status: "interrupted", available: true, continued: true })).toEqual(["open"]);
    // No session here: the row opens its project, nothing else.
    expect(bloomActions({ place: "home", kind: "agent", status: "question", available: false })).toEqual(["open"]);
    expect(bloomActions({ place: "home", kind: "shell", status: "interrupted", available: true })).toEqual(["open"]);
  });

  it("offers in the chat the question and the working row's Stop", () => {
    expect(bloomActions({ place: "chat", asking: true, busy: true, connected: true })).toEqual(["answer", "stop"]);
    expect(bloomActions({ place: "chat", asking: false, busy: true, connected: false })).toEqual([]);
    expect(bloomActions({ place: "chat", asking: false, busy: false, connected: true })).toEqual([]);
  });

  it("keeps the petals clockwise from 12", () => {
    expect(BLOOM_ORDER).toEqual(["answer", "open", "stop", "continue"]);
  });
});

describe("the phone's Tide", () => {
  const now = Date.UTC(2026, 11, 6, 14, 0);
  const hour = 3_600_000;

  it("reads turns, upcoming schedules, meetings and due to-dos from what the phone holds", () => {
    const inputs = phoneTideInputs([
      tab("busy", "working", { turn_started_at: now - hour, agent_label: "Codex CLI" }),
      tab("done", "done", { done_at: now - 2 * hour, schedules: { total: 1, enabled: 1, upcoming: [{ text: "nightly", at: new Date(now + 3 * hour).toISOString() }] } }),
      tab("nostamp", "question"),
    ], [
      { kind: "event", severity: "soon", title: "Call", detail: "", all_day: false, minutes_away: 60, alert_id: "e1" },
      { kind: "task", severity: "overdue", title: "Draft", detail: "", all_day: false, minutes_away: -30, task_id: "card-1" },
      { kind: "task", severity: "soon", title: "No card", detail: "", all_day: false, minutes_away: 10 },
      { kind: "mail", severity: "now", title: "Mail", detail: "", all_day: false },
    ], now);
    expect(inputs.turns).toEqual([
      { ptyId: "busy", title: "Alpha · busy", at: now - hour, state: "working", cli: "codex" },
      { ptyId: "done", title: "Alpha · done", at: now - 2 * hour, state: "done", cli: "" },
    ]);
    expect(inputs.comingUp).toEqual([{ id: `done:${new Date(now + 3 * hour).toISOString()}`, kind: "schedule", at: now + 3 * hour, title: "nightly", ptyId: "done" }]);
    expect(inputs.events).toEqual([{ id: "e1", start: now + hour, title: "Call" }]);
    expect(inputs.todos).toEqual([{ id: "card-1", due: now - 30 * 60_000, title: "Draft" }]);
  });

  it("puts Now between the past and what is ahead, and steps within the ends", () => {
    const stops = tideStops([
      tab("done", "done", { done_at: now - 2 * hour }),
      tab("busy", "working", { turn_started_at: now - hour }),
    ], [{ kind: "event", severity: "soon", title: "Call", detail: "", all_day: false, minutes_away: 60, alert_id: "e1" }], now);
    expect(stops.map((stop) => (stop.kind === "now" ? "now" : stop.event.title))).toEqual(["Alpha · done", "Alpha · busy", "now", "Call"]);
    const home = nowStopIndex(stops);
    expect(home).toBe(2);
    expect(tideStep(stops.length, home, -1)).toBe(1);
    expect(tideStep(stops.length, home, -9)).toBe(0);
    expect(tideStep(stops.length, home, 9)).toBe(3);
    expect(tideStep(0, 0, 1)).toBe(0);
    expect(nextAhead(stops)?.title).toBe("Call");
    expect(stops[3].kind === "event" && stops[3].event.target).toEqual({ kind: "calendar", eventId: "e1" });
    expect(stops[1].kind === "event" && stops[1].event.target).toEqual({ kind: "tab", ptyId: "busy" });
  });

  it("is just Now when the phone knows of nothing", () => {
    const stops = tideStops([], [], now);
    expect(stops).toEqual([{ kind: "now", at: now }]);
    expect(nextAhead(stops)).toBeNull();
  });
});

describe("a phone tab as a lamp", () => {
  it("names the CLI by the label's first word, a shell and a local model by their own", () => {
    expect(tabCli({ kind: "agent", agent_label: "Codex CLI" })).toBe("codex");
    expect(tabCli({ kind: "agent", agent_label: "Claude" })).toBe("claude");
    expect(tabCli({ kind: "agent", agent_label: "Claude", local_model: true })).toBe("local");
    expect(tabCli({ kind: "shell" })).toBe("shell");
    expect(tabLook({ kind: "agent", agent_label: "Codex CLI", agent_status: "question" })).toMatchObject({ kind: "asking", monogram: "X", mark: "flame" });
    expect(tabLook({ kind: "shell", agent_status: "working" })).toMatchObject({ kind: "shell", shape: "square", moving: true });
    expect(tabLook({ kind: "agent", agent_label: "Claude" }, "working")).toMatchObject({ kind: "working", moving: true });
  });

  it("draws the tab kind's symbol, as the desktop's lamps do", () => {
    expect(tabGlyphKind({ kind: "agent" })).toBe("agent");
    expect(tabGlyphKind({ kind: "agent", local_model: true })).toBe("local_agent");
    expect(tabGlyphKind({ kind: "shell" })).toBe("shell");
  });

  // Final review: `agent_label` is the registry's display name, and "Google
  // Antigravity" read as `google` wore G on the phone where the desktop's
  // lamp wears A ("Mistral" M where the desktop wears V).
  it("wears the desktop lamp's monogram for every registry CLI", () => {
    expect(tabCli({ kind: "agent", agent_label: "Google Antigravity" })).toBe("antigravity");
    for (const row of AGENT_CLI_ROWS) {
      const phone = tabLook({ kind: "agent", agent_label: row.label }).monogram;
      const desktop = lanternLook("idle", lanternCliOfTab({ kind: "agent", cmd: row.bin })).monogram;
      expect([row.id, phone]).toEqual([row.id, desktop]);
    }
  });
});
