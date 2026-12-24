/**
 * Which tabs the phone can attach to, and what it may create, per project type
 * (`lib/projectTabHost`). The reachability rule is the sidecar's
 * `discovery::runs_on_this_machine`; the remote and VM rows come from the table
 * both sides read (`tabLocality.fixture.json`, its `pinned` rows a VM's), so a
 * drift in either fails one of the two tests.
 */
import { beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readdirSync, readFileSync } from "node:fs";
import { effectiveTabLocation, type TabKind, type TabLocation } from "../../stores/tabs";
import { shouldPersistLocalTab } from "../../lib/terminal/tmuxSession";
import type { ProjectEntry } from "../../types";
import {
  phoneCreateVerdict,
  phoneListsTab,
  phoneProjectFolder,
  phoneReachesTab,
  projectHostKind,
  tabRunsInContainer,
} from "../../lib/projectTabHost";
import { HOST_REACH_KEY, phoneReachHost } from "../../components/mobile/MobileAccessPicker";
import { translateNow } from "../../lib/i18n";
import table from "./tabLocality.fixture.json";
import hostTable from "./projectHostReach.fixture.json";

const base: ProjectEntry = {
  id: "p1",
  name: "P",
  status: "active",
  position: 1,
  local_file: "/state/projects/p1/project.json",
  directory: "/state/projects/p1",
};
const remote = { host: "h.invalid", user: "u", remote_path: "/srv/p" } as ProjectEntry["remote"];
const remoteProject: ProjectEntry = { ...base, remote };
const vmProject: ProjectEntry = { ...base, remote, vm: { enabled: true } as ProjectEntry["vm"] };
const remoteOnlyProject: ProjectEntry = { ...base, remote: { ...remote, remote_only: true } as ProjectEntry["remote"] };
const containerProject: ProjectEntry = { ...base, sandbox: { enabled: true } };
const agentsContainer: ProjectEntry = { ...base, sandbox: { enabled: true, scope: "agents" } };

/** The bridge host and every module of `bridge/`, where its answers live. */
const BRIDGE_DIR = "src/components/mobile/bridge";
const BRIDGE_FILES = [
  "src/components/mobile/MobileBridgeHost.tsx",
  ...(readdirSync(BRIDGE_DIR) as string[]).sort().map((name) => `${BRIDGE_DIR}/${name}`),
];

const tab = (kind: string, location: string | null) => ({
  kind: kind as TabKind,
  ...(location ? { location: location as TabLocation } : {}),
});

beforeEach(() => {
  try { localStorage.clear(); } catch { /* none */ }
});

describe("the shared locality table, over a project of each host", () => {
  for (const row of table) {
    const name = `${row.kind} ${row.location ?? "(no location)"}${row.pinned ? " in a VM project" : ""}`;
    it(`${name} is ${row.local ? "reachable" : "not reachable"}`, () => {
      const project = row.pinned ? vmProject : remoteProject;
      expect(phoneReachesTab(project, tab(row.kind, row.location), "p1")).toBe(row.local);
    });
  }

  // A remote-only project has nothing on this machine, not even a
  // `local_agent` (D11): it lists every tab and reaches none here.
  it("a remote-only project lists every row and reaches none", () => {
    for (const row of table) {
      expect(phoneReachesTab(remoteOnlyProject, tab(row.kind, row.location), "p1"), JSON.stringify(row)).toBe(false);
      expect(phoneListsTab(remoteOnlyProject, tab(row.kind, row.location), "p1"), JSON.stringify(row)).toBe(true);
    }
  });
});

/** The whole table (project type x tab kind x location), read by the sidecar's
 * `the_project_host_table_matches_the_windows` too: the host word, whether the
 * phone reaches the tab here, whether its list may hold it (a remote project's
 * host tab too, `docs/done/mobile_remote_host_tabs_plan.md`) and the create
 * verdict (of a project with a folder). */
describe("the shared project-host table", () => {
  for (const row of hostTable) {
    const name = `${row.project}: ${row.kind} ${row.location ?? "(no location)"}`;
    it(`${name} is ${row.reach ? "reachable" : "not reachable"}, ${row.lists ? "listed" : "not listed"}, host ${row.host}, create ${row.create}`, () => {
      const project = { ...base, ...row.record } as ProjectEntry;
      expect(projectHostKind(project)).toBe(row.host);
      expect(phoneReachesTab(project, tab(row.kind, row.location), "p1")).toBe(row.reach);
      expect(phoneListsTab(project, tab(row.kind, row.location), "p1")).toBe(row.lists);
      expect(phoneCreateVerdict(project)).toBe(row.create);
    });
  }

  it("lists what it reaches, plus a remote project's host tabs, and nothing else", () => {
    for (const row of hostTable) expect(row.lists, JSON.stringify(row)).toBe(row.reach || row.host === "remote");
    expect(hostTable.some((row) => row.lists && !row.reach)).toBe(true);
  });
});

describe("remote-host tabs", () => {
  it("are listed in a remote project, a worker's too, but never reached here", () => {
    for (const location of ["remote", "host:w1"]) {
      expect(phoneListsTab(remoteProject, tab("agent", location), "p1")).toBe(true);
      expect(phoneReachesTab(remoteProject, tab("agent", location), "p1")).toBe(false);
    }
    // A shell with no location runs on the host.
    expect(phoneListsTab(remoteProject, tab("shell", null), "p1")).toBe(true);
    expect(phoneReachesTab(remoteProject, tab("shell", null), "p1")).toBe(false);
  });

  it("are not listed for a VM or a container project", () => {
    expect(phoneListsTab(vmProject, tab("agent", "remote"), "p1")).toBe(false);
    expect(phoneListsTab(vmProject, tab("shell", null), "p1")).toBe(false);
    expect(phoneListsTab(containerProject, tab("agent", null), "p1")).toBe(false);
  });

  it("feed the bridge's per-tab handlers, while create and reopen stay on reach", () => {
    const src = BRIDGE_FILES.map((file) => readFileSync(file, "utf8") as string).join("\n");
    expect(src).toContain(".filter((tab) => phoneListsTab(project, tab, scopeId));");
    expect(src).toContain(".filter((closed) => phoneReachesTab(scope.project, closed.tab, scope.id));");
    expect(src).toContain("if (wanted && !phoneReachesTab(scope.project, wanted.tab, scope.id)) return notAttachable;");
  });
});

/** Which requests of the bridge reach a scope the phone named without asking
 * the gate, read from the source: the type of a request says whether it names
 * a scope or a tab (`DesktopRequest`), `handleRequest` says who answers it, and
 * that handler may hand the raw id to `mobileScope`, or to a bridge helper held
 * to the same, and to nothing else, before the gate or after it. A tab is then
 * looked up under the scope the gate returned.
 *
 * It reads text, so it fails closed on a shape it does not know (an arrow
 * function, a destructured parameter, an alias) and it cannot see what a
 * handler does before the gate WITHOUT the id. That is what
 * `MobileBridgeReach.test.tsx` runs every request kind for. */
function pastTheGate(files: string[]): string[] {
  const src = files.join("\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  const functionOf = (name: string) => new RegExp(`function ${name}\\(\\s*(\\w+)([\\s\\S]*?\\n\\})`).exec(src);
  /** Who takes the raw id in `name`, in order; "" for a use that is no call. */
  const takers = (name: string): string[] => {
    const [, param, body] = functionOf(name) ?? [];
    if (!param) return [];
    const raw = param === "request" ? "request\\.project_id" : param;
    return [...body.matchAll(new RegExp(`(\\w+\\()?(?<![\\w.])${raw}\\b(?!\\??\\s*:)`, "g"))].map((use) => use[1]?.slice(0, -1) ?? "");
  };
  const gated = (name: string): boolean => {
    const all = takers(name);
    return all.length > 0 && all.every((taker) => taker === "mobileScope" || (taker !== "" && taker !== name && gated(taker)));
  };
  const findsTab = (name: string): boolean => {
    if (/\b(scheduleTargetTab|mobileTargetTab|phoneTabs)\(scope\.id\b/.test(functionOf(name)?.[2] ?? "")) return true;
    return takers(name).some((taker) => taker !== "" && taker !== "mobileScope" && taker !== name && findsTab(taker));
  };

  const wire = /export type DesktopRequest =([\s\S]*?)export type DesktopResponse/.exec(src)?.[1] ?? "";
  const cases = /function handleRequest\(([\s\S]*?)\n\}/.exec(src)?.[1].split(/\n {4}(?=case |default:)/) ?? [];
  const found: string[] = [];
  for (const [, type, fields] of wire.matchAll(/\{ type: "(\w+)";(.*)\}/g)) {
    if (!/\bproject_id\??:|: CreateRequest\b/.test(fields)) {
      // No scope to gate, so no tab either: a name alone belongs to none.
      if (/\btmux_session\??:/.test(fields)) found.push(type);
      continue;
    }
    const answer = cases.find((entry) => entry.startsWith(`case "${type}":`)) ?? "";
    const handlers = [...answer.matchAll(/(\w+)\(request\.(?:project_id|request)\b/g)].map((call) => call[1]);
    const named = answer.match(/request\.(?:project_id|request)\b/g) ?? [];
    // A call of the arm that takes another field takes the scope before it.
    const loose = /\w\(request\.(?!(?:project_id|request)\b)/.test(answer);
    const ok = !loose && handlers.length > 0 && handlers.length === named.length && handlers.every(gated)
      && (!/\btmux_session\??:/.test(fields) || handlers.every(findsTab));
    if (!ok) found.push(type);
  }
  return found;
}

describe("the bridge's reach gate", () => {
  const files = BRIDGE_FILES.map((file) => readFileSync(file, "utf8") as string);

  it("is asked by every handler of a scope or a tab the phone names", () => {
    // `refresh` alone: the Mobile host's own "re-read this" after it wrote a
    // file, never a phone's call. It hands nothing back (`seen`), and the host
    // names the scope it wrote, whose switch it has already checked.
    expect(pastTheGate(files)).toEqual(["refresh"]);
  });

  it("knows every field a request can carry", () => {
    const wire = /export type DesktopRequest =([\s\S]*?)export type DesktopResponse/.exec(files.join("\n"))?.[1] ?? "";
    const kinds = [...wire.matchAll(/\{ type: "\w+";(.*)\}/g)];
    // One line per kind, or the scan would not see it.
    expect(kinds.length).toBe(wire.match(/\btype:/g)?.length);
    const fields = new Set(kinds.flatMap(([, rest]) => [...rest.matchAll(/(\w+)\??:/g)].map((field) => field[1])));
    // The scope and its tabs, which the scan follows. A new way to name a scope
    // or a tab (a move's destination, a second tab) has to be taught to it.
    const scoped = ["project_id", "request", "tmux_session", "anchor_tmux_session"];
    // A thing inside the gated scope, looked up there by its handler.
    const inside = ["ask_id", "archive_id", "chat", "closed_id", "held_id", "image_id", "location", "member", "path", "paths", "subagent", "talk", "worktree"];
    // Host-wide ids, words and options: no scope's.
    const rest = [
      "action", "alert_id", "answers", "body", "color", "config", "device_id", "draft", "expect", "folder_id", "from", "idempotency_key",
      "interrupt", "label", "limit", "message", "message_id", "model", "month", "offset", "op", "option", "phase", "place", "query",
      "refresh", "request_id", "signature", "slices", "version", "warm",
    ];
    expect([...fields].sort()).toEqual([...scoped, ...inside, ...rest].sort());
  });

  it("looks a named tab up under the gate's scope only", () => {
    const lookups = files.flatMap((text, index) => (BRIDGE_FILES[index].endsWith("/scope.ts") ? [] : [...text.matchAll(/\b(?:scheduleTargetTab|mobileTargetTab)\(([^,)]*)/g)].map((call) => call[1])));
    expect(new Set(lookups)).toEqual(new Set(["scope.id"]));
  });

  it("names a handler that loses it", () => {
    const without = (from: string, to: string) => files.map((text) => text.replace(from, to));
    const whole = files.join("\n");
    for (const [from, to, type] of [
      ["function promptsFor(projectId: string): Promise<DesktopResponse> {", "$& liveTalks(projectId);", "prompts"],
      ["getState().load(scope.id);\n  return { status: \"prompts\"", "getState().load(scope?.id ?? projectId);\n  return { status: \"prompts\"", "prompts"],
      ["case \"close_tab\": return", "case \"close_tab\": closeAny(request.tmux_session); return", "close_tab"],
      ["case \"prompts\": return promptsFor(request.project_id);", "case \"prompts\": return load(request.project_id);", "prompts"],
      ["scheduleTargetTab(scope.id, tmuxSession)?.scheduleTargetId", "scheduleTargetTab(tmuxSession, tmuxSession)?.scheduleTargetId", "schedules"],
    ]) {
      expect(whole, from).toContain(from);
      expect(pastTheGate(without(from, to)), to).toContain(type);
    }
  });

  it("is where the bridge reads a scope's tabs", () => {
    const raw = files.flatMap((text, index) => (BRIDGE_FILES[index].endsWith("/scope.ts") ? [] : text.match(/tabsByScope\[[^\]]*\]/g) ?? []));
    // The VPN shell the bridge itself opened in the root console.
    expect(raw).toEqual(["tabsByScope[ROOT_SCOPE]"]);
  });
});

describe("project hosts", () => {
  it("tells the four types apart, a VM before its forwarded remote", () => {
    expect(projectHostKind(undefined)).toBe("local");
    expect(projectHostKind(base)).toBe("local");
    expect(projectHostKind(remoteProject)).toBe("remote");
    expect(projectHostKind(vmProject)).toBe("vm");
    expect(projectHostKind(containerProject)).toBe("container");
    expect(projectHostKind({ ...base, sandbox: { enabled: false } })).toBe("local");
  });

  it("reaches everything in a local project, a box, root and the assistant", () => {
    for (const kind of ["agent", "shell", "local_agent"]) {
      expect(phoneReachesTab(base, tab(kind, null), "p1")).toBe(true);
      expect(phoneReachesTab(undefined, tab(kind, "remote"), "box:b1")).toBe(true);
    }
  });

  it("reaches a container project's host tabs only", () => {
    expect(phoneReachesTab(containerProject, tab("agent", null), "p1")).toBe(false);
    expect(phoneReachesTab(containerProject, tab("shell", null), "p1")).toBe(false);
    expect(phoneReachesTab(containerProject, tab("local_agent", null), "p1")).toBe(true);
    expect(phoneReachesTab(agentsContainer, tab("agent", null), "p1")).toBe(false);
    expect(phoneReachesTab(agentsContainer, tab("shell", null), "p1")).toBe(true);
    expect(tabRunsInContainer(agentsContainer, "shell", "p1")).toBe(false);
    expect(tabRunsInContainer(containerProject, "agent", "root")).toBe(false);
  });

  it("says what the phone may create: anything, agents, nothing", () => {
    expect(phoneCreateVerdict(undefined)).toBe("all");
    expect(phoneCreateVerdict(base)).toBe("all");
    expect(phoneCreateVerdict(remoteProject)).toBe("agents");
    expect(phoneCreateVerdict(containerProject)).toBe("none");
    expect(phoneCreateVerdict(agentsContainer)).toBe("none");
    expect(phoneCreateVerdict(vmProject)).toBe("none");
    // On its machines alone: with no host named the bridge has no folder to start in.
    expect(phoneCreateVerdict(remoteOnlyProject)).toBe("agents");
  });

  it("uses the folder the sidecar uses", () => {
    expect(phoneProjectFolder(base)).toBe("/state/projects/p1");
    expect(phoneProjectFolder(containerProject)).toBe("/state/projects/p1");
    // A remote project's directory holds project.json only; its files are the mirror.
    expect(phoneProjectFolder(remoteProject)).toBe("/state/projects/p1/mirror");
    expect(phoneProjectFolder({ ...remoteProject, mirror: "/work/p1-mirror/" })).toBe("/work/p1-mirror");
    // A VM has no folder on the host unless the user opted into a mirror.
    expect(phoneProjectFolder(vmProject)).toBe("");
    expect(phoneProjectFolder({ ...vmProject, mirror: "/work/vm-mirror" })).toBe("/work/vm-mirror");
    // A remote-only project has no local copy, whatever a stale mirror key says.
    expect(phoneProjectFolder(remoteOnlyProject)).toBe("");
    expect(phoneProjectFolder({ ...remoteOnlyProject, mirror: "/work/old-mirror" })).toBe("");
  });

  it("words a remote-only project's phone reach apart from a mirrored one's and a VM's", () => {
    expect(phoneReachHost(remoteOnlyProject)).toBe("remote_only");
    expect(phoneReachHost(remoteProject)).toBe("remote");
    expect(phoneReachHost(vmProject)).toBe("vm");
    expect(phoneReachHost(base)).toBe("local");
    expect(translateNow(HOST_REACH_KEY.remote_only)).toMatch(/^Remote-only project: nothing of it is on this computer/);
  });
});

describe("the Mobile switch's tmux wrap stays off a tab that runs elsewhere", () => {
  it("wraps no agent that runs on a remote host or a login node", () => {
    // PaneSlot: `localRunning = !remoteProject || location === "local"`.
    const localRunning = (tab: { kind: TabKind; location?: TabLocation }) => effectiveTabLocation(tab) === "local";
    const wrapped = (tab: { kind: TabKind; location?: TabLocation }) =>
      shouldPersistLocalTab(tab.kind, "p1", localRunning(tab), true, true, true);
    expect(wrapped({ kind: "agent" })).toBe(true);
    expect(wrapped({ kind: "agent", location: "remote" })).toBe(false);
    expect(wrapped({ kind: "agent", location: "host:w1" })).toBe(false);
  });

  it("is the expression PaneSlot actually evaluates", () => {
    const src = readFileSync("src/components/layout/PaneSlot.tsx", "utf8") as string;
    expect(src).toContain('const localRunning = !paneRemoteProj || location === "local";');
    expect(src).toContain("const location = effectiveTabLocation(tab, { hostPinned });");
  });
});
