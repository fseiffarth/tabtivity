/**
 * The Beam (`docs/lantern_ui_concept.md` §3.5, §5.7): the one command palette,
 * in Lantern dressed as a column of light with scope chips. A scope is a
 * prefix the user can type or pick: `#` files, `@` tabs, `>` actions and
 * settings, `?` ask the assistant.
 *
 * Classic keeps exactly its own two prefixes (`#`, `@`): `>` and `?` are read
 * as scopes only under Lantern, so a Classic search for "?foo" is unchanged.
 * Pure, no store or i18n import.
 */

export type BeamScope = "all" | "files" | "tabs" | "actions" | "ask";

export const BEAM_PREFIX: Record<Exclude<BeamScope, "all">, string> = {
  files: "#",
  tabs: "@",
  actions: ">",
  ask: "?",
};

/** The chips' order (All first). */
export const BEAM_SCOPES: readonly BeamScope[] = ["all", "files", "tabs", "actions", "ask"];

export interface BeamOptions {
  /** Lantern is on: `>` and `?` are scopes too. */
  lantern: boolean;
  /** The assistant is offered (its experiment on): `?` is a scope. */
  ask: boolean;
}

/** The scopes on offer under `options`. */
export function beamScopes(options: BeamOptions): BeamScope[] {
  return BEAM_SCOPES.filter((scope) => {
    if (scope === "actions") return options.lantern;
    if (scope === "ask") return options.lantern && options.ask;
    return true;
  });
}

/** The scope an input names and the query after its prefix (trimmed). */
export function parseBeam(input: string, options: BeamOptions): { scope: BeamScope; query: string } {
  const offered = beamScopes(options);
  for (const scope of offered) {
    if (scope === "all") continue;
    if (input.startsWith(BEAM_PREFIX[scope])) return { scope, query: input.slice(1).trim() };
  }
  return { scope: "all", query: input.trim() };
}

/** The input a chip pick leaves: the scope's prefix in front of the query. */
export function beamInput(scope: BeamScope, query: string): string {
  return scope === "all" ? query : `${BEAM_PREFIX[scope]}${query}`;
}
