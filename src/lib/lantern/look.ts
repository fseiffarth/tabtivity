import type { MobileAgentState } from "../mobileAgentTurns";

/**
 * What one lantern looks like (`docs/lantern_ui_concept.md` §5.1): the state
 * an agent tab is in, drawn by ring shape, marks and motion first and hue
 * second (Fixed decision 8). Pure, no store or i18n import: the phone build
 * imports this too.
 */

/** A roster state (`lib/agents/agentRoster.ts` `deriveAgentRosterState`, the
 *  same union the phone's API carries), or a shell tab's own two. */
export type LanternState = MobileAgentState | "shell-busy" | "shell-idle";

/** The six looks. `asking` is the roster's `question`, `error` its
 *  `interrupted`; `shell` is a shell producing output. */
export type LanternKind = "working" | "asking" | "done" | "idle" | "error" | "shell";

/** How the ring is stroked: dotted while work goes on, solid when it settled,
 *  hairline at rest. */
export type LanternRing = "dotted" | "solid" | "thin";

export interface LanternLook {
  kind: LanternKind;
  ring: LanternRing;
  /** A shell is a rounded square, an agent a circle. */
  shape: "round" | "square";
  /** The core turns square on an error: a shape cue beyond colour. */
  core: "round" | "square";
  /** The flame (asking) at 12 o'clock, the unread dot (done) at 2. */
  mark: "flame" | "unread" | null;
  /** The ring turns and the halo breathes (working, a busy shell); calm and
   *  the CPU paint path still it in CSS. */
  moving: boolean;
  /** One character, drawn in the core (§5.1 point 3). */
  monogram: string;
  /** The i18n key naming the state, for the caller's `aria-label`
   *  ("Claude, ch4 figures, asking"): `lantern.state.<kind>`. */
  stateKey: LanternStateKey;
}

export const LANTERN_KINDS = ["working", "asking", "done", "idle", "error", "shell"] as const satisfies readonly LanternKind[];

export type LanternStateKey = `lantern.state.${LanternKind}`;

/** The CLI argument for a shell tab, and for a local-model (Ollama) agent tab. */
export const SHELL_CLI = "shell";
export const LOCAL_CLI = "local";

/** The concept's fixed monograms; any other CLI takes its id's first letter. */
const MONOGRAMS: Record<string, string> = {
  claude: "C",
  codex: "X",
  opencode: "O",
  gemini: "G",
  antigravity: "A",
  [LOCAL_CLI]: "L",
  ollama: "L",
};

/** The monogram for a CLI registry id (`lib/agents/agentCliTable.ts`),
 *  `LOCAL_CLI` for a local-model tab, `SHELL_CLI` for a shell (`>`). */
export function lanternMonogram(cli: string | null | undefined): string {
  const id = (cli ?? "").trim().toLowerCase();
  if (id === SHELL_CLI) return ">";
  const fixed = MONOGRAMS[id];
  if (fixed) return fixed;
  const first = /[a-z0-9]/.exec(id)?.[0];
  return first ? first.toUpperCase() : "?";
}

function look(kind: LanternKind, ring: LanternRing, mark: LanternLook["mark"], cli: string | null | undefined, shape: LanternLook["shape"]): LanternLook {
  return {
    kind,
    ring,
    shape,
    core: kind === "error" ? "square" : "round",
    mark,
    moving: ring === "dotted",
    monogram: lanternMonogram(cli),
    stateKey: `lantern.state.${kind}`,
  };
}

/**
 * The lantern for a tab in `state`, run by `cli` (a CLI registry id,
 * `LOCAL_CLI`, or `SHELL_CLI` for a shell tab). A shell is always square; it
 * is `shell` while it produces output and `idle` otherwise. An unknown state
 * reads as idle rather than throwing: a newer phone API must not break a lamp.
 */
export function lanternLook(state: LanternState | string | null | undefined, cli: string | null | undefined): LanternLook {
  const shell = cli === SHELL_CLI || state === "shell-busy" || state === "shell-idle";
  if (shell) {
    const busy = state === "shell-busy" || state === "working";
    return busy ? look("shell", "dotted", null, SHELL_CLI, "square") : look("idle", "thin", null, SHELL_CLI, "square");
  }
  switch (state) {
    case "working":
      return look("working", "dotted", null, cli, "round");
    case "question":
      return look("asking", "solid", "flame", cli, "round");
    case "done":
      return look("done", "solid", "unread", cli, "round");
    case "interrupted":
      return look("error", "solid", null, cli, "round");
    default:
      return look("idle", "thin", null, cli, "round");
  }
}

/** Night or Day: Lantern has no themes of its own (Fixed decision 6), a dark
 *  theme paints Night and a light one Day. The same list as
 *  `styles/lantern-tokens.css`'s Day selector and the phone's `theme.ts`. */
export const LANTERN_DAY_THEMES = ["light", "fancy_light", "light_lavender"] as const;

/** The paint for a RESOLVED theme id (`data-theme`, never `"system"`). */
export function lanternPaint(theme: string | null | undefined): "night" | "day" {
  return (LANTERN_DAY_THEMES as readonly string[]).includes(theme ?? "") ? "day" : "night";
}
