/**
 * Renders the real app (Lantern, Light Lavender) under jsdom once per promo
 * scene state and writes the DOM to docs/promo/snapshots.js, which promo.html
 * styles with the app's own stylesheet. The backend is mocked with the demo
 * data below; nothing here is a real project, person or host.
 *
 * Run through `node docs/promo/render.mjs --snapshots-only` (or as part of a render);
 * it is not part of the test suite (vitest.snapshot.config.mjs, not
 * vitest.config.ts, includes it).
 */
import { it, vi, afterAll } from "vitest";
import { render, act, cleanup, fireEvent } from "@testing-library/react";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { writeFileSync } from "node:fs";

const SRC = "../../src";
// vitest serves this file from the repo root, so the path is relative to it.
const OUT = "docs/promo/snapshots.js";

const seen = vi.hoisted(() => ({ cmds: new Map<string, number>(), demo: {} as Record<string, unknown> }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args?: Record<string, unknown>) => {
    seen.cmds.set(cmd, (seen.cmds.get(cmd) || 0) + 1);
    const d = seen.demo[cmd];
    if (d !== undefined) return Promise.resolve(typeof d === "function" ? (d as (a?: unknown) => unknown)(args) : d);
    if (/list|_page|requests|groups|drivers|accounts|boxes/.test(cmd)) return Promise.resolve([]);
    return Promise.resolve(null);
  }),
  convertFileSrc: (p: string) => p,
  transformCallback: () => 0,
  Channel: class { onmessage = null; },
}));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "main", setZoom: async () => {}, listen: async () => () => {} }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn(() => Promise.resolve()), once: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/api/window", () => {
  const noop = async () => () => {};
  const w = {
    label: "main", setFullscreen: vi.fn(async () => {}), destroy: vi.fn(async () => {}),
    onCloseRequested: vi.fn(noop), onResized: vi.fn(noop), onScaleChanged: vi.fn(noop), onMoved: vi.fn(noop), onFocusChanged: vi.fn(noop), listen: vi.fn(noop),
    scaleFactor: async () => 1, isFullscreen: async () => false, isMaximized: async () => false,
    innerSize: async () => ({ width: 1280, height: 720, toLogical: () => ({ width: 1280, height: 720 }) }),
    innerPosition: async () => ({ toLogical: () => ({ x: 0, y: 0 }) }),
  };
  return { getCurrentWindow: () => w, Window: { getCurrent: () => w }, cursorPosition: async () => ({ x: 0, y: 0 }) };
});

/* ---------- demo data ---------- */
const HOME = "/home/demo/projects";
const NOW = new Date(2026, 11, 17, 14, 32).getTime();
const f = (name: string, size = 0, dir = false) => ({ name, is_dir: dir, size, modified_secs: NOW / 1000 - 3600, extension: dir ? null : name.split(".").pop() ?? null, mime: null });
const FILES: Record<string, ReturnType<typeof f>[]> = {
  thesis: [f("chapters", 0, true), f("figures", 0, true), f("main.tex", 8200), f("refs.bib", 41000), f("main.pdf", 1240000), f("abstract.md", 2100)],
  "web-shop": [f("src", 0, true), f("public", 0, true), f("package.json", 2100), f("vite.config.ts", 900), f("README.md", 3300), f("AGENTS.md", 1200)],
  "hpc-sim": [f("jobs", 0, true), f("results", 0, true), f("train.py", 4100), f("sweep.yaml", 800), f("plot.ipynb", 220000), f("env.yml", 600)],
  notes: [f("ideas.md", 1800)],
};
const AGENTS = ["Claude", "Codex", "Gemini", "Copilot", "Cursor", "Qwen", "Grok", "OpenCode"].map(label => ({
  id: label.toLowerCase(), label, bin: label.toLowerCase(), installed: true, warmup: false,
  install_cmd: "", shell: "", shell_kind: "posix", uninstall_cmd: "", install_cmd_sudo: "", uninstall_cmd_sudo: "", docs: "",
}));
const at = (h: number, m: number) => new Date(2026, 11, 17, h, m).toISOString();
const P = (text: string, h: number, m: number) => ({ kind: "prompt", text, at: at(h, m) });
const A = (text: string, h: number, m: number, model = "claude-opus-5-5") => ({ kind: "answer", text, at: at(h, m), model });
const CHATS: Record<string, { kind: string; text: string; at?: string; model?: string; asking?: boolean; questions?: unknown[] }[]> = {
  thesis: [P("tighten the related-work section", 14, 20), A("I cut the section from 1.4 pages to one and kept every citation.\n\n## What changed\n\n- The three graph-kernel papers are one paragraph now.\n- **Neural approaches** open with the 2024 survey.\n- The closing paragraph says what this thesis adds.\n\n`latexmk` rebuilds cleanly.", 14, 24)],
  shop: [P("add a cart total to checkout", 14, 2), A("Added `cartTotal()` in `src/cart/total.ts` and wired it into the checkout page.\n\n- The total updates as items change.\n- **12 tests pass.**", 14, 6, "gpt-5.5-codex")],
  sim: [P("compare runs 48119 and 48121", 14, 10), A("Run **48121** converges faster: loss 0.323 after 20 epochs, against 0.412.\n\nThe plot is in `results/loss.png`.", 14, 12, "gemini-3-pro")],
  tests: [P("write tests for the cart total", 14, 31), A("Added 6 tests in `src/cart/total.test.ts`. All pass.", 14, 32, "qwen3-coder:30b")],
  checkout: [P("why does checkout show €84.49?", 14, 31), A("Prices are summed as floats, so one cent gets lost on the way.\n\n## 1. The cause\n\n- `total.ts` adds euro amounts like 0.1 + 0.2.\n- The sum is rounded only once, at the end.\n\n## 2. The fix\n\nSum whole cents and divide once:\n\n```ts\nconst cents = items.reduce((s, i) => s + i.cents, 0);\nreturn cents / 100;\n```\n\nI made that change; the 12 cart tests pass.", 14, 32)],
  talkA: [P("move prices to cents", 14, 28), A("The cart sums cents now (`src/cart/total.ts`). The API belongs to Codex, so I asked it there.\n\n**To Codex:** the cart reads cents now. Can `/api/prices` send cents too?", 14, 30)],
  talkB: [P("tidy the prices API", 14, 25), A("**Message from Claude:** the cart reads cents now. Can `/api/prices` send cents too?\n\nDone: `/api/prices` returns cents, and I told Claude. **18 tests pass.**", 14, 31, "gpt-5.5-codex")],
  markup: [P("Mark up main.pdf, page 4: 3 marks", 14, 26), A("All three marks are done:\n\n1. Deleted the struck sentence.\n2. Reworked Figure 3 with all six configurations.\n3. Cited Smith et al. after the second paragraph.\n\n`latexmk` rebuilt `main.pdf`.", 14, 29)],
  voice: [P("add a cart total to checkout", 14, 2), A("Done; **12 tests pass.**", 14, 6)],
  ask: [P("the checkout total is a cent off", 14, 28), A("The cart sums floats. Whole cents fix it, but the API sends euros.", 14, 29),
    { kind: "answer", text: "", at: at(14, 30), asking: true, questions: [{ header: "Prices", question: "Switch the cart to whole cents and ask Codex to send cents from the API?", options: [{ label: "Yes, both", description: "Cart and API move to cents together." }, { label: "Cart only", description: "Convert euros to cents on arrival." }, { label: "Not now" }] }] } as never],
};
const commit = (short: string, subject: string, date: string, refs = "", head = false) => ({ hash: short.padEnd(40, "0"), short, subject, author: "Demo", date, refs, is_head: head, parents: ["p"] });
const GIT_DIRTY = { staged: 0, unstaged: 2, untracked: 0, has_remote: true, is_repo: true, branch_exchange: { state: "branch", branch: "main", head: "a41c9e2", checkout: "main", upstream: "origin/main", ahead: 1, behind: 0, destinations: [] } };
const GIT = {
  git_log: [commit("a41c9e2", "fix(cart): sum whole cents", "now", "HEAD -> main", true), commit("7d02b11", "feat(api): prices in cents", "2m ago", "origin/main"), commit("c3e8f40", "feat(cart): live total", "26m ago"), commit("19ab7d3", "test(cart): cartTotal cases", "40m ago"), commit("e5f2c08", "chore: vite 7", "3h ago"), commit("0b9d6a1", "feat(checkout): address form", "4h ago")],
  git_branches: [{ name: "main", is_current: true, is_remote: false, upstream: "origin/main", ahead: 1, behind: 0 }, { name: "origin/main", is_current: false, is_remote: true }],
  git_status: (a?: unknown) => String((a as { projectDir?: string } | undefined)?.projectDir).endsWith("web-shop") ? GIT_DIRTY : { staged: 0, unstaged: 0, untracked: 0, has_remote: true, is_repo: true },
  git_dirty_probe: (a?: unknown) => ({ status: { staged: 0, unstaged: 0, untracked: 0, has_remote: true, is_repo: true }, unpushed: String((a as { projectDir?: string } | undefined)?.projectDir).endsWith("web-shop") ? 1 : 0 }),
  git_file_statuses: { "src/cart/total.ts": "M", "src/checkout/Summary.tsx": "M" },
  git_unpushed_commits: ["a41c9e2"],
  git_merge_state: { state: "none" },
  git_worktree_list: [],
  git_change_stats: [{ path: "src/cart/total.ts", added: 3, deleted: 1, binary: false }, { path: "src/checkout/Summary.tsx", added: 2, deleted: 2, binary: false }],
  git_diff_file: [
    "diff --git a/src/cart/total.ts b/src/cart/total.ts", "--- a/src/cart/total.ts", "+++ b/src/cart/total.ts", "@@ -3,6 +3,8 @@ import { formatPrice } from \"./format\";",
    " export function cartTotal(items: Item[]) {", "-  return items.reduce((s, i) => s + i.price, 0);", "+  // Whole cents, so no cent is lost on the way.", "+  const cents = items.reduce((s, i) => s + i.cents, 0);", "+  return cents / 100;", " }", "",
  ].join("\n"),
};
const TRAIN_PY = [
  "import torch", "from model import Net", "from data import loaders", "",
  "device = \"cuda\" if torch.cuda.is_available() else \"cpu\"", "model = Net().to(device)", "train, val = loaders(batch_size=64)", "",
  "def main():", "    for epoch in range(1, 21):", "        loss = model.fit(train)", "        print(f\"epoch {epoch}/20  loss {loss:.3f}\")", "    torch.save(model.state_dict(), \"results/net.pt\")", "",
  "if __name__ == \"__main__\":", "    main()", "",
].join("\n");
const BOARD = {
  tabs_mcp_traffic: [
    { id: "m1", fromTab: "tab-claude", toTab: "tab-codex", sentAt: at(14, 30), sentAtMs: new Date(2026, 11, 17, 14, 30).getTime(), text: "The cart reads cents now. Can /api/prices send cents too?", read: true },
    { id: "m2", fromTab: "tab-codex", toTab: "tab-claude", sentAt: at(14, 31), sentAtMs: new Date(2026, 11, 17, 14, 31).getTime(), replyTo: "m1", text: "Done: /api/prices returns cents. 18 tests pass.", read: true },
  ],
  tabs_mcp_board: { available: true, held: false, round: 2, maxRounds: 6, claims: [{ tab: "tab-claude", class: "cloud", paths: ["src/cart/"], atMs: new Date(2026, 11, 17, 14, 28).getTime() }, { tab: "tab-codex", class: "cloud", paths: ["src/api/"], atMs: new Date(2026, 11, 17, 14, 29).getTime() }] },
  tabs_mcp_changed: { tabs: [{ tab: "tab-codex", files: ["src/api/prices.ts"] }, { tab: "tab-claude", files: ["src/cart/total.ts"] }], partial: false },
};
const local = (d: number, h: number, m: number) => { const x = new Date(2026, 11, d, h, m); const p2 = (n: number) => String(n).padStart(2, "0"); return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}T${p2(x.getHours())}:${p2(x.getMinutes())}`; };
const ev = (id: string, title: string, d: number, h: number, m: number, mins: number, calendar_id = "work") => ({ id, calendar_id, title, start: local(d, h, m), end: local(d, h, m + mins), all_day: false });
const CALENDAR = {
  version: 1,
  calendars: [{ id: "work", name: "Work", color: "#7c5cff", visible: true, readonly: false }, { id: "uni", name: "Lab", color: "#2f9e7a", visible: true, readonly: false }],
  events: [
    ev("e1", "Standup", 14, 9, 30, 15), ev("e2", "Standup", 15, 9, 30, 15), ev("e3", "Standup", 16, 9, 30, 15), ev("e4", "Standup", 17, 9, 30, 15), ev("e5", "Standup", 18, 9, 30, 15),
    ev("e6", "Thesis meeting", 15, 14, 0, 60, "uni"), ev("e7", "Review: checkout", 16, 11, 0, 45), ev("e8", "Seminar talk", 17, 16, 0, 90, "uni"),
    ev("e9", "Release 2.4", 18, 13, 0, 30), ev("e10", "Reading group", 14, 15, 0, 60, "uni"), ev("e11", "1:1", 16, 15, 30, 30),
  ],
  tasks: [{ id: "t1", calendar_id: "work", title: "Send slides", due: local(17, 18, 0), priority: 1, percent: 0 }],
};
const project = (id: string, pos: number, active: string) => ({ id, name: id, status: id === active ? "current" : "active", position: pos, local_file: `${HOME}/${id}/project.json`, directory: `${HOME}/${id}` });

/** A tab to seed. `chat` names a transcript in CHATS (the tab gets that session id). */
interface Tab { label: string; cmd: string; group?: number; kind?: string; chat?: string; embedPath?: string; viewer?: string; id?: string }
type Step = (q: (sel: string) => Element | null) => Promise<void> | void;
interface State {
  name: string;
  active?: string;
  tabs?: Tab[];
  /** Index of the tab to focus, else the first. */
  focus?: number;
  settings?: Record<string, unknown>;
  demo?: Record<string, unknown>;
  /** Clicks after the tabs are seeded: one function, or steps, each flushed and settled before the next. */
  after?: Step | Step[];
  /** How long to let the app settle after `after` (lazy views load then). */
  wait?: number;
  /** Runs after the tabs are seeded, with the app's modules (as the app loaded them). */
  setup?: (imp: Imp) => Promise<void>;
}

const claude = (chat: string, extra: Partial<Tab> = {}): Tab => ({ label: "Claude", cmd: "claude", chat, ...extra });
const shell: Tab = { label: "Shell", cmd: "bash" };
const pdf = (group?: number): Tab => ({ label: "main.pdf", cmd: "", kind: "embed", embedPath: `${HOME}/thesis/main.pdf`, viewer: "pdf", group });
const click = (sel: string) => (q: (s: string) => Element | null) => { const el = q(sel); if (el) fireEvent.click(el); else console.log("snapshot: nothing to click at", sel); };

/** The cockpit's roster: agent tabs in three projects, one asking, two working, the rest done. */
type Imp = <T>(path: string) => Promise<T>;
async function seedRoster(imp: Imp) {
  const { useTabsStore } = await imp<typeof import("../../src/stores/tabs")>("/stores/tabs");
  const { useActivityStore } = await imp<typeof import("../../src/stores/activity")>("/stores/activity");
  const tabs = useTabsStore.getState();
  const more: [string, string, string, string?][] = [["thesis", "Claude", "claude", "thesis"], ["thesis", "Codex", "codex"], ["hpc-sim", "Gemini", "gemini", "sim"], ["hpc-sim", "Claude", "claude"]];
  for (const [scope, label, cmd, chat] of more) tabs.addTabToScope(scope, { label, cmd, args: [], env: {}, cwd: `${HOME}/${scope}`, kind: "agent", ...(chat ? { sessionId: chat } : {}) } as never);
  const by = useTabsStore.getState().tabsByScope as Record<string, { key: string; kind: string }[]>;
  const ids = Object.entries(by).flatMap(([scope, list]) => list.filter(t => t.kind === "agent").map(t => `${scope}:${t.key}`));
  const minute = 60_000, now = Date.now();
  const busy: Record<string, boolean> = {}, attention: Record<string, string> = {}, done: Record<string, number> = {}, working: Record<string, number> = {};
  ids.forEach((id, i) => {
    if (i === 0) attention[id] = "decision";
    else if (i === 1 || i === 4) busy[id] = true;
    else { done[id] = now - (i * 7) * minute; working[id] = now - (i * 7) * minute; }
  });
  // Hold the seeded states: nothing here produces PTY output to recompute them from.
  useActivityStore.setState({ recompute: () => {}, busyByTab: busy, attentionByTab: attention as never, lastDoneByTab: done, lastWorkingByTab: working });
}

const STATES: State[] = [
  // Scene 1: switching projects.
  { name: "thesis", active: "thesis", tabs: [claude("thesis"), shell, pdf(1)] },
  { name: "web-shop", active: "web-shop", tabs: [{ label: "Codex", cmd: "codex", chat: "shop" }, shell, { label: "localhost:5173", cmd: "", kind: "embed", embedPath: `${HOME}/web-shop/index.html`, viewer: "html", group: 1 }] },
  { name: "hpc-sim", active: "hpc-sim", tabs: [{ label: "Gemini", cmd: "gemini", chat: "sim" }, shell, { label: "loss.png", cmd: "", kind: "embed", embedPath: `${HOME}/hpc-sim/results/loss.png`, viewer: "image", group: 1 }] },
  // Scene 2: a new tab.
  { name: "newtab", active: "web-shop", tabs: [{ label: "Codex", cmd: "codex", chat: "shop" }, shell], after: click(".tab-new-btn") },
  { name: "opencode", active: "web-shop", tabs: [{ label: "Codex", cmd: "codex", chat: "shop" }, shell, { label: "OpenCode", cmd: "opencode", chat: "tests" }], focus: 2 },
  // Scene 3: the Chat view.
  { name: "chat", active: "web-shop", tabs: [claude("checkout"), shell] },
  // Scene 4: split and tear off.
  { name: "split1", active: "thesis", tabs: [claude("thesis"), pdf()] },
  { name: "split2", active: "thesis", tabs: [claude("thesis"), pdf(1)] },
  { name: "split3", active: "thesis", tabs: [claude("thesis"), shell] },
  // Scene 5: Git.
  { name: "git", active: "web-shop", tabs: [claude("checkout"), shell], demo: GIT, after: click('[aria-label="Show the Git panel"]') },
  { name: "git3", active: "web-shop", tabs: [claude("checkout"), shell], after: [click('[aria-label="Show the Git panel"]'), click('[data-scope="unstaged"] > .sp-head'), click('.git-change-row[title="src/cart/total.ts"]')], wait: 1200 },
  // Scene 6: a run on another machine.
  { name: "remote", active: "hpc-sim", tabs: [{ label: "train.py", cmd: "", kind: "embed", embedPath: `${HOME}/hpc-sim/train.py`, viewer: "code" }, { label: "Shell", cmd: "bash", group: 1 }] },
  // Scene 7: agents talking.
  { name: "talk", active: "web-shop", tabs: [claude("talkA"), { label: "Codex", cmd: "codex", chat: "talkB", group: 1 }] },
  { name: "board", active: "web-shop", tabs: [claude("talkA", { id: "tab-claude" }), { label: "Codex", cmd: "codex", chat: "talkB", id: "tab-codex", group: 1 }], demo: BOARD,
    after: [click(".cockpit-indicator-btn"), click('[data-root-view="projects"]'), click('[aria-label="Show the board of web-shop"]')], wait: 1500 },
  // Scene 8: PDF markup.
  { name: "markup", active: "thesis", tabs: [pdf(), claude("markup", { group: 1 })] },
  // Scene 9: the cockpit.
  { name: "cockpit", active: "web-shop", tabs: [claude("ask"), { label: "Codex", cmd: "codex", chat: "shop" }, { label: "OpenCode", cmd: "opencode", chat: "tests" }, shell], setup: seedRoster, after: click(".cockpit-indicator-btn") },
  // Scene 10: Tabby and voice.
  { name: "tabby", active: "web-shop", tabs: [claude("voice"), shell], demo: { assistant_options: { clis: [{ id: "claude", label: "Claude", local: false, installed: true, signedIn: true, ready: true }, { id: "codex", label: "Codex", local: false, installed: true, signedIn: true, ready: true }], localModels: ["qwen3:8b"], ollamaReachable: true, defaultCli: "claude", defaultModel: null, search: { kind: "searxng", searxngUrl: "http://localhost:8888", ollamaKeyStored: null, keyring: "unlocked", configured: true } } }, after: click(".assistant-indicator-btn"), wait: 4000 },
  { name: "voice", active: "web-shop", tabs: [claude("voice"), shell] },
  // Scene 12: calendar.
  { name: "calendar", active: "web-shop", tabs: [{ label: "Codex", cmd: "codex", chat: "shop" }, shell], demo: { calendar_load: CALENDAR }, after: click(".calendar-indicator-btn"), wait: 4000 },
];

/* ---------- the run ---------- */
const snaps: Record<string, string> = {};

async function settle(ms: number) { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); }

for (const st of STATES) {
  it(st.name, async () => {
    vi.resetModules();
    const active = st.active ?? "web-shop";
    Object.assign(seen.demo, {
      get_settings: { color_scheme: "light_lavender", side_panel_open: true, onboarding_seen: true, remote_features_prompted: true, stay_after_quit_prompted: true, hints_enabled: false, time_format_24h: true, ui_style: "lantern", ...st.settings },
      get_projects: ["thesis", "web-shop", "hpc-sim", "notes"].map((id, i) => project(id, i, active)),
      list_agents: AGENTS,
      agent_tab_transcript: (a?: unknown) => {
        const id = String((a as { sessionId?: string } | undefined)?.sessionId ?? "");
        const entries = CHATS[id];
        return entries ? { available: true, entries, truncated: false, version: "v1", watched: true } : { available: false, reason: "no_transcript", entries: [], truncated: false };
      },
      list_dir: (a?: unknown) => {
        const { projectDir, relPath } = (a ?? {}) as { projectDir?: string; relPath?: string };
        if (relPath) return [];
        const id = String(projectDir ?? "").split("/").pop() ?? "";
        return (FILES[id] ?? []).map(e => ({ ...e, path: `${projectDir}/${e.name}` }));
      },
      os_clock_format: "24h",
      file_source: "local",
      voice_status: { session: null },
      get_opened_windows: [],
      python_interpreter_for: "/usr/bin/python3",
      file_mtime: NOW / 1000 - 600,
      read_file_text: (a?: unknown) => String((a as { path?: string } | undefined)?.path ?? "").endsWith("train.py") ? TRAIN_PY : "",
      // One Git state in every scene, so the status bar and folder marks agree.
      ...GIT,
      ...st.demo,
    });
    (window as unknown as { __TAURI_INTERNALS__: { metadata: unknown } }).__TAURI_INTERNALS__.metadata = { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } };
    vi.useFakeTimers({ toFake: ["Date"], now: NOW, shouldAdvanceTime: true });
    const { App } = await import(SRC + "/App");
    // Warm the views the cockpit loads lazily, so a click shows them, not a spinner.
    await Promise.all(["/components/calendar/CalendarView", "/components/calendar/CalendarPane", "/components/assistant/AssistantView"].map(p => import(/* @vite-ignore */ SRC + p).catch((e: unknown) => console.log("snapshot: preload failed", p, String(e)))));
    const { useTabsStore } = await import(SRC + "/stores/tabs");
    // Chat over the terminal, as a user who picked it has it for every CLI.
    const { useAgentReaderStore } = await import(SRC + "/stores/agents/agentReader");
    for (const a of AGENTS) useAgentReaderStore.getState().set(a.id, true);
    try {
      await act(async () => { render(<App />); });
      await settle(1200);
      const keys: string[] = [];
      let second: string | null = null;
      for (const t of st.tabs ?? []) {
        await act(async () => {
          const s = useTabsStore.getState();
          const { group: _g, chat, ...spec } = t;
          const entry = s.addTab({ args: [], env: {}, cwd: `${HOME}/${active}`, kind: t.cmd === "bash" ? "shell" : "agent", ...spec, ...(chat ? { sessionId: chat } : {}) } as never);
          keys.push(entry.key);
          if (t.group === 1) {
            if (!second) { s.splitWithTab(entry.key, s.focusedGroupId!, "right"); second = useTabsStore.getState().focusedGroupId; }
            else s.moveTab(entry.key, second);
          }
        });
      }
      const fk = keys[st.focus ?? 0];
      if (fk) await act(async () => { useTabsStore.getState().setActive?.(fk); });
      await settle(1500);
      if (st.setup) await act(async () => { await st.setup!(<T,>(p: string) => import(/* @vite-ignore */ SRC + p) as Promise<T>); });
      for (const step of [st.after ?? []].flat()) {
        await act(async () => { await step(sel => document.querySelector(sel)); });
        await settle(st.wait ?? 500);
      }
    } catch (e) {
      console.log(`snapshot ${st.name}: render failed:`, String(e));
    }
    document.getElementById("app-dev-perf-layer")?.remove();
    snaps[st.name] = document.body.innerHTML;
    cleanup();
    vi.useRealTimers();
  });
}

afterAll(() => {
  writeFileSync(OUT, "// Generated by docs/promo/snapshot.test.tsx: the real app's DOM per promo scene. Do not edit.\n/* eslint-disable */\nwindow.SNAPSHOTS = " + JSON.stringify(snaps) + ";\n");
  console.log("snapshots:", Object.keys(snaps).join(", "), "->", OUT);
  console.log("commands seen:", [...seen.cmds.keys()].sort().join(" "));
});
