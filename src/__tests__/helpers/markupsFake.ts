/**
 * An in-memory backend for the desktop's `markups_*` commands
 * (`docs/markup_objects_plan.md` §1.2, §2.2), for tests that mock `invoke`:
 * one project's objects keyed by the file's absolute path, written with the
 * plan's page-level compare-and-swap. `handle` answers a command it knows and
 * returns `undefined` for any other, so a test's own `invoke` mock calls it
 * first and goes on with its own commands.
 *
 * `seed` puts a file's layer (and message, rounds, ticks) in place as if an
 * earlier session had saved it. The bridge options let a test written against
 * the old IndexedDB store keep its seeding and its save assertions: `legacy`
 * is read for a file with no object (as if the record had been adopted), and
 * `onSave` hears the whole layer after every accepted write.
 */
import { EMPTY_LAYER, type Layer } from "../../../mobile-web/src/markup/layer";
import type {
  MarkupChange,
  MarkupFile,
  MarkupObject,
  MarkupRound,
  MarkupSaved,
  MarkupSummary,
  MarkupTickRecord,
  WirePage,
} from "../../../mobile-web/src/markup/object";
import { decodeObject, encodeChange } from "../../../mobile-web/src/markup/wire";

/** The old IndexedDB record's shape, as the tests seed it. */
type LegacyRecord = { layer: Layer; fingerprint?: Stored["fingerprint"]; message?: string } | null | undefined | "unavailable";

export type MarkupsBridge = {
  legacy?: (path: string) => LegacyRecord | Promise<LegacyRecord>;
  onSave?: (path: string, layer: Layer) => unknown;
  /** The agents' ticks as the object holds them at each read. */
  ticks?: () => readonly { round: string; page: number; mark: number }[];
};

type Stored = MarkupObject<MarkupFile>;

export type MarkupsFake = ReturnType<typeof markupsFake>;

export function markupsFake(bridge: MarkupsBridge = {}) {
  const objects = new Map<string, Stored>();
  /** Files whose legacy record was read already. */
  const adopted = new Set<string>();
  let seq = 0;
  const saves: { path: string; base: number | null; change: MarkupChange }[] = [];
  const empty = (id: string, path: string): Stored => ({
    v: 1,
    id,
    kind: "pdf",
    file: { files: path },
    created: "2026-12-16T10:00:00Z",
    updated: "2026-12-16T10:00:00Z",
    rev: 0,
    fingerprint: null,
    pages: {},
    sent: { pages: {}, rounds: 0, log: [], logRev: 0 },
    message: "",
    messageRev: 0,
    rounds: [],
    ticks: [],
  });
  const write = (path: string, base: number | null, change: MarkupChange): MarkupSaved => {
    let object = objects.get(path);
    if (!object) {
      if (base !== null) throw "conflict";
      object = empty(`mk-${(++seq).toString(16).padStart(8, "0")}`, path);
    } else {
      if (base === null) throw "conflict";
      const moved = (rev: number | undefined) => rev !== undefined && rev > base;
      for (const key of Object.keys(change.pages ?? {})) if (moved(object.pages[Number(key)]?.rev)) throw "conflict";
      for (const key of Object.keys(change.sentPages ?? {})) if (moved(object.sent.pages[Number(key)]?.rev)) throw "conflict";
      if ((change.log || change.sentRounds !== undefined) && object.sent.logRev > base) throw "conflict";
      if (change.message !== undefined && object.messageRev > base) throw "conflict";
    }
    const rev = object.rev + 1;
    const next: Stored = structuredClone(object);
    next.rev = rev;
    const apply = (into: Record<number, WirePage>, pages: MarkupChange["pages"]) => {
      for (const [key, page] of Object.entries(pages ?? {})) {
        if (page) into[Number(key)] = { rev, size: page.size, marks: structuredClone(page.marks) };
        else delete into[Number(key)];
      }
    };
    apply(next.pages, change.pages);
    apply(next.sent.pages, change.sentPages);
    if (change.log) {
      next.sent.log = structuredClone(change.log);
      next.sent.logRev = rev;
    }
    if (change.sentRounds !== undefined) next.sent.rounds = change.sentRounds;
    if (change.message !== undefined) {
      next.message = change.message;
      next.messageRev = rev;
    }
    if (change.fingerprint) next.fingerprint = change.fingerprint;
    if (change.kind) next.kind = change.kind;
    if (change.view) next.view = structuredClone(change.view);
    const gone = !Object.keys(next.pages).length && !Object.keys(next.sent.pages).length && !next.rounds.some((round) => round.state === "out");
    if (gone) {
      objects.delete(path);
      bridge.onSave?.(path, EMPTY_LAYER);
      return { id: next.id, rev, ended: true };
    }
    objects.set(path, next);
    if (bridge.onSave) {
      const decoded = decodeObject(next);
      if (decoded) bridge.onSave(path, decoded.layer);
    }
    return { id: next.id, rev, ended: false };
  };
  const byId = (id: unknown) => [...objects.entries()].find(([, object]) => object.id === id);
  const summary = ([path, object]: [string, Stored]): MarkupSummary<string> => {
    const count = (pages: Record<number, WirePage>) => Object.values(pages).reduce((sum, page) => sum + page.marks.length, 0);
    return {
      id: object.id,
      kind: object.kind,
      file: path.replace(/^\//, ""),
      fileName: path.split(/[\\/]/).filter(Boolean).slice(-1)[0] ?? path,
      missing: false,
      rev: object.rev,
      updated: object.updated,
      unsent: count(object.pages),
      sent: count(object.sent.pages),
      ticked: object.ticks.length,
      asks: 0,
      rounds: object.rounds.map((round) => ({ id: round.id, at: round.at, state: round.state, mode: round.mode, target: round.target ?? null })),
    };
  };
  /** The file's layer as an earlier session saved it, with its extras. */
  const seed = (path: string, layer: Layer, extra: { message?: string; rounds?: MarkupRound[]; ticks?: MarkupTickRecord[]; fingerprint?: Stored["fingerprint"]; kind?: Stored["kind"]; view?: Stored["view"] } = {}): Stored | null => {
    adopted.add(path);
    const change = encodeChange(EMPTY_LAYER, layer);
    if (extra.message) change.message = extra.message;
    if (extra.fingerprint) change.fingerprint = extra.fingerprint;
    if (extra.kind) change.kind = extra.kind;
    if (extra.view) change.view = extra.view;
    if (!Object.keys(change).length && !extra.rounds?.length) return null;
    const onSave = bridge.onSave;
    bridge.onSave = undefined;
    try {
      write(path, objects.get(path)?.rev ?? null, change);
    } finally {
      bridge.onSave = onSave;
    }
    const object = objects.get(path);
    if (!object) return null;
    if (extra.rounds) object.rounds = structuredClone(extra.rounds);
    if (extra.ticks) object.ticks = structuredClone(extra.ticks);
    return object;
  };
  /** A file with no object yet reads its legacy record once (the bridge). */
  const adoptOnRead = async (path: string) => {
    if (!bridge.legacy || adopted.has(path) || objects.has(path)) return;
    adopted.add(path);
    const record = await bridge.legacy(path);
    if (!record || record === "unavailable") return;
    seed(path, record.layer, { message: record.message, fingerprint: record.fingerprint ?? null });
  };
  return {
    objects,
    saves,
    seed,
    /** An agent's tick on the object (a backend-only bump). */
    tick(path: string, tick: MarkupTickRecord): void {
      const object = objects.get(path)!;
      object.rev += 1;
      object.ticks.push(tick);
    },
    /** A write from another view or device. */
    foreign(path: string, change: MarkupChange): MarkupSaved {
      return write(path, objects.get(path)?.rev ?? null, change);
    },
    /** `pdf_markup_submit` as the backend records it (§2.3): the round on
     *  the file's object and the Submit's `markup` write with it — answered
     *  as the test's own answer plus `markup: {id, rev, saved}`. */
    submitted<A extends { mode?: string; undo?: string | null; noUndo?: string | null; marked?: string | null }>(args: Record<string, unknown> | undefined, answer: A): A & { markup?: { id: string; rev: number; saved: boolean } } {
      const a = args ?? {};
      const path = String(a.path);
      const markup = a.markup as { base: number | null; change: MarkupChange } | undefined;
      let saved = false;
      if (markup) {
        try {
          write(path, markup.base, markup.change);
          saved = true;
        } catch {
          saved = false;
        }
      }
      const object = objects.get(path) ?? (() => {
        const fresh = empty(`mk-${(++seq).toString(16).padStart(8, "0")}`, path);
        objects.set(path, fresh);
        return fresh;
      })();
      object.rev += 1;
      object.rounds.push({
        id: String(a.round ?? `r${object.rounds.length + 1}`),
        at: new Date().toISOString(),
        target: (a.target as string | undefined) ?? null,
        origin: "desktop",
        mode: answer.mode === "apply" ? "apply" : "list",
        undo: answer.undo ?? null,
        noUndo: answer.noUndo ?? null,
        marked: answer.marked ?? null,
        state: "out",
      });
      return { ...answer, markup: { id: object.id, rev: object.rev, saved } };
    },
    /** The answer to a `markups_*` command, or `undefined` for any other. */
    handle(command: string, args: Record<string, unknown> | undefined): Promise<unknown> | undefined {
      const a = args ?? {};
      switch (command) {
        case "markups_list":
          return Promise.resolve([...objects.entries()].map(summary));
        case "markups_read":
          return (async () => {
            if (typeof a.path === "string") await adoptOnRead(a.path);
            const found = typeof a.path === "string" ? objects.get(a.path) : byId(a.id)?.[1];
            if (!found) return null;
            const copy = structuredClone(found);
            if (bridge.ticks) copy.ticks = bridge.ticks().map((tick) => ({ ...tick, by: "s1", at: "2026-12-16T10:05:00Z" }));
            return copy;
          })();
        case "markups_save": {
          const path = String(a.path);
          const change = a.change as MarkupChange;
          saves.push({ path, base: a.base as number | null, change: structuredClone(change) });
          try {
            return Promise.resolve(write(path, a.base as number | null, change));
          } catch (error) {
            return Promise.reject(error);
          }
        }
        case "markups_finish": {
          const found = byId(a.id);
          if (found) objects.delete(found[0]);
          return Promise.resolve(null);
        }
        case "markups_round_state": {
          const found = byId(a.id);
          if (!found) return Promise.reject("not_found");
          const object = found[1];
          object.rev += 1;
          object.rounds = object.rounds.map((round) => (round.id === a.round ? { ...round, state: a.state as MarkupRound["state"] } : round));
          return Promise.resolve({ rev: object.rev, ended: false });
        }
        default:
          return undefined;
      }
    },
  };
}
