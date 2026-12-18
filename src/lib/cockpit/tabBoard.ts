/**
 * The project Board's pure readings (`components/cockpit/ProjectBoard`): where
 * two tabs claim or changed the same path, and the one timeline of a scope's
 * traffic. Everything here is courtesy data from agents (claims) or a floor
 * (changed files): a warning, never a lock, and nothing is refused on it.
 */
import type { TranslationKey } from "../i18n";
import type { TabMessage, TabMessagesChanged, TabMessagesClaim } from "../window/tabsMcp";

const parts = (path: string) => path.replace(/\/+$/, "").split("/");

/** Whether two project-relative paths overlap: equal, or one a prefix of the
 *  other by whole components (`src/` and `src/a.ts`, never `src` and `srcx`).
 *  The same rule the backend applies to `tabs_claim`. */
export function pathsOverlap(a: string, b: string): boolean {
  const x = parts(a);
  const y = parts(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** The more specific of two overlapping paths (the deeper one). */
const deeper = (a: string, b: string) => (parts(b).length > parts(a).length ? b : a);

/** One overlap worth showing the user. */
export interface BoardWarning {
  /** `claimed`: two tabs claim it. `changed`: two tabs changed it.
   *  `claimedChanged`: one tab changed what another claims. */
  kind: "claimed" | "changed" | "claimedChanged";
  path: string;
  /** Saved tab ids, in a stable order; for `claimedChanged` the claimant first, then the changer. */
  tabs: string[];
}

/** Every overlap among the claims and the changed files, each once. */
export function boardWarnings(claims: readonly TabMessagesClaim[], changed: TabMessagesChanged | null): BoardWarning[] {
  const seen = new Set<string>();
  const out: BoardWarning[] = [];
  const add = (warning: BoardWarning) => {
    const key = `${warning.kind}\0${warning.path}\0${warning.tabs.join("\0")}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(warning);
  };
  for (let i = 0; i < claims.length; i++) {
    for (let j = i + 1; j < claims.length; j++) {
      const [a, b] = claims[i].tab < claims[j].tab ? [claims[i], claims[j]] : [claims[j], claims[i]];
      for (const p of a.paths) {
        for (const q of b.paths) if (pathsOverlap(p, q)) add({ kind: "claimed", path: deeper(p, q), tabs: [a.tab, b.tab] });
      }
    }
  }
  const tabs = changed?.tabs ?? [];
  const byPath = new Map<string, Set<string>>();
  for (const { tab, files } of tabs) {
    for (const file of files) byPath.set(file, (byPath.get(file) ?? new Set()).add(tab));
  }
  for (const [path, who] of byPath) {
    if (who.size > 1) add({ kind: "changed", path, tabs: [...who].sort() });
  }
  for (const claim of claims) {
    for (const { tab, files } of tabs) {
      if (tab === claim.tab) continue;
      for (const file of files) {
        if (claim.paths.some((p) => pathsOverlap(p, file))) add({ kind: "claimedChanged", path: file, tabs: [claim.tab, tab] });
      }
    }
  }
  return out;
}

/** The timeline: every message of the scope in time order (oldest first; the
 *  id breaks a tie so the order is stable between refreshes). */
export function timeline(messages: readonly TabMessage[]): TabMessage[] {
  const at = (m: TabMessage) => m.sentAtMs ?? (Date.parse(m.sentAt) || 0);
  return [...messages].sort((a, b) => at(a) - at(b) || a.id.localeCompare(b.id));
}

/** One host event as a sentence, from its structured fields. The event is
 *  recorded by the app, but the paths in it were chosen by an agent: all of it
 *  is plain React text. `labelOf` names a saved tab id. */
export function hostEventText(
  m: TabMessage,
  labelOf: (id: string) => string,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  const event = m.event ?? {};
  const name = typeof event.event === "string" ? event.event : "";
  const tab = typeof event.tab === "string" ? labelOf(event.tab) : labelOf(m.toTab);
  if (name === "claim_conflict") {
    const paths = Array.isArray(event.paths) ? event.paths.filter((p): p is string => typeof p === "string").join(", ") : "";
    return t("tabsMcp.board.event.claim_conflict", { tab, paths });
  }
  if (name === "helper") {
    return t("tabsMcp.board.event.helper", { tab: labelOf(m.toTab), status: typeof event.status === "string" ? event.status : "" });
  }
  return t("tabsMcp.board.event.other", { event: name });
}
