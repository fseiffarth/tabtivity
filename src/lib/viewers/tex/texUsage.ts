// How often the user writes each TeX command and environment across their
// documents: the "general usage" half of the command dropdown's ranking (the
// document's own counts are the other half, see `rankTexCompletions`).
//
// Each gather of a document's sources records that document's counts here,
// replacing its previous snapshot, so re-gathering never inflates them. The
// general count of a name is then its sum over the OTHER documents: the one
// being edited is already counted, from its live text, by the document half.
// Kept per window in localStorage, bounded, keyed by a hash of the document's
// root path (the path itself is never stored).

import { storageKey } from "../../brand";

/** How many times each command (name without its backslash) and each
 *  environment (`\begin{name}`) appears. */
export interface TexNameCounts {
  cmd: Map<string, number>;
  env: Map<string, number>;
}

/** The same counts overall and per context: the innermost environment around
 *  the use (starless, `figure*` is `figure`), and `$math` or `$text`. */
export interface TexUseCounts extends TexNameCounts {
  ctx?: Map<string, TexNameCounts>;
}

export function texUseCountsEmpty(): TexUseCounts {
  return { cmd: new Map(), env: new Map(), ctx: new Map() };
}

const KEY = storageKey("tex-usage");
/** Documents remembered; the least recently gathered drops out first. */
const MAX_DOCS = 40;
/** Names kept per family per document, the most used first. */
const MAX_NAMES = 250;
/** Contexts kept per document (the most used), and names kept per context. */
const MAX_CONTEXTS = 40;
const MAX_CONTEXT_NAMES = 60;

type Counts = Record<string, number>;
interface StoredDoc {
  at: number;
  cmd: Counts;
  env: Counts;
  ctx: Record<string, { cmd: Counts; env: Counts }>;
}
interface Stored {
  v: 1;
  docs: Record<string, StoredDoc>;
}

/** FNV-1a, hex: a stable short key for a document's root path. */
export function texUsageDocKey(rootPath: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < rootPath.length; i++) {
    h ^= rootPath.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function validCounts(raw: unknown): Counts {
  const out: Counts = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = v;
  }
  return out;
}

function load(): Stored {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return { v: 1, docs: {} };
    const docs: Record<string, StoredDoc> = {};
    const rawDocs = (raw as { docs?: unknown }).docs;
    if (rawDocs && typeof rawDocs === "object") {
      for (const [key, d] of Object.entries(rawDocs as Record<string, unknown>)) {
        if (!d || typeof d !== "object") continue;
        const doc = d as { at?: unknown; cmd?: unknown; env?: unknown; ctx?: unknown };
        const ctx: StoredDoc["ctx"] = {};
        if (doc.ctx && typeof doc.ctx === "object") {
          for (const [c, v] of Object.entries(doc.ctx as Record<string, unknown>)) {
            if (!v || typeof v !== "object") continue;
            const part = v as { cmd?: unknown; env?: unknown };
            ctx[c] = { cmd: validCounts(part.cmd), env: validCounts(part.env) };
          }
        }
        docs[key] = {
          at: typeof doc.at === "number" ? doc.at : 0,
          cmd: validCounts(doc.cmd),
          env: validCounts(doc.env),
          ctx,
        };
      }
    }
    return { v: 1, docs };
  } catch {
    return { v: 1, docs: {} };
  }
}

function topCounts(m: ReadonlyMap<string, number>, limit = MAX_NAMES): Counts {
  const out: Counts = {};
  for (const [k, v] of [...m].sort((a, b) => b[1] - a[1]).slice(0, limit)) out[k] = v;
  return out;
}

function total(c: TexNameCounts): number {
  let n = 0;
  for (const v of c.cmd.values()) n += v;
  for (const v of c.env.values()) n += v;
  return n;
}

function addInto(into: Map<string, number>, from: Counts): void {
  for (const [k, v] of Object.entries(from)) into.set(k, (into.get(k) ?? 0) + v);
}

/** Record one document's counts, replacing what an earlier gather recorded for
 *  it. Best-effort: a full or unavailable storage only loses the history. */
export function recordTexDocumentUsage(docKey: string, uses: TexUseCounts, now = Date.now()): void {
  const stored = load();
  const ctx: StoredDoc["ctx"] = {};
  for (const [c, part] of [...(uses.ctx ?? [])].sort((a, b) => total(b[1]) - total(a[1])).slice(0, MAX_CONTEXTS)) {
    ctx[c] = { cmd: topCounts(part.cmd, MAX_CONTEXT_NAMES), env: topCounts(part.env, MAX_CONTEXT_NAMES) };
  }
  stored.docs[docKey] = { at: now, cmd: topCounts(uses.cmd), env: topCounts(uses.env), ctx };
  const keys = Object.keys(stored.docs);
  if (keys.length > MAX_DOCS) {
    keys
      .sort((a, b) => stored.docs[a].at - stored.docs[b].at)
      .slice(0, keys.length - MAX_DOCS)
      .forEach((k) => delete stored.docs[k]);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(stored));
  } catch {
    // Storage full or blocked: the ranking falls back to the document alone.
  }
}

/** Summed counts over every remembered document except `excludeDocKey`. */
export function texGeneralUsage(excludeDocKey?: string): TexUseCounts {
  const out = texUseCountsEmpty();
  for (const [key, doc] of Object.entries(load().docs)) {
    if (key === excludeDocKey) continue;
    addInto(out.cmd, doc.cmd);
    addInto(out.env, doc.env);
    for (const [c, part] of Object.entries(doc.ctx)) {
      let into = out.ctx!.get(c);
      if (!into) out.ctx!.set(c, (into = { cmd: new Map(), env: new Map() }));
      addInto(into.cmd, part.cmd);
      addInto(into.env, part.env);
    }
  }
  return out;
}
