/**
 * An in-memory host for the phone's markup objects
 * (`docs/markup_objects_plan.md` §2.5): one project's objects keyed by the
 * route's `source` (`files:<token>` / `outbox:<leaf>`), written with the
 * plan's page-level compare-and-swap.
 *
 * Two ways in:
 * - `handle(input, init)` answers the HTTP routes (for a test of `api.ts`
 *   over a stubbed `fetch`); `undefined` for any other request.
 * - `markupApiFakes()` stands in for the api functions themselves, over the
 *   shared `phoneMarkups` instance, so a view test keeps its own `fetch`
 *   stub: `vi.mock(<api>, async (o) => ({ ...await o(), ...(await
 *   import(<this>)).markupApiFakes() }))`. `resetPhoneMarkups()` in
 *   `beforeEach`.
 *
 * `legacyStoreBridge(store)` lets a test written against the phone's old
 * per-file layer store keep seeding and reading through its mocked
 * `loadLayer` / `saveLayer` / `clearLayer`: a record `loadLayer` answers is
 * adopted into the object as an older build's would be (§7), and every write
 * of the object is mirrored into `saveLayer(key, layer)` — the empty layer
 * when the write ended it.
 */
import { EMPTY_LAYER, type Layer } from "../../../mobile-web/src/markup/layer";
import type { MarkupChange, MarkupObject, MarkupRound, MarkupSaved, MarkupSummary, MarkupTickRecord, WirePage } from "../../../mobile-web/src/markup/object";
import { decodeObject, encodeChange } from "../../../mobile-web/src/markup/wire";
import type { MarkupSync } from "../../../mobile-web/src/markup/sync";
import type { PhoneMarkupAsk, PhoneMarkupFile } from "../../../mobile-web/src/api";
import type { ModelViewState } from "../../../shared/model3d/view";

type Stored = MarkupObject<PhoneMarkupFile | null>;
type Ask = PhoneMarkupAsk & { tab: string | null };

export type PhoneMarkupsFake = ReturnType<typeof phoneMarkupsFake>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const conflict = () => Object.assign(new Error("conflict"), { status: 409, code: "conflict" });

export function phoneMarkupsFake(options: { onSave?: (source: string, layer: Layer, ended: boolean) => void; file?: (source: string) => PhoneMarkupFile | null } = {}) {
  const objects = new Map<string, Stored>();
  const asks = new Map<string, Ask[]>();
  let seq = 0;
  let recording = true;
  /** A refusal every call answers with, while set (`offline`). */
  let down: Error | null = null;
  const saves: { source: string; base: number | null; change: MarkupChange }[] = [];
  /** Every accepted write's whole layer after it (seeds aside), oldest first. */
  const saved: [string, Layer][] = [];
  const reads: string[] = [];
  const roundStates: { id: string; round: string; state: string }[] = [];
  const finished: string[] = [];
  const answered: { id: string; askId: string; answers?: unknown }[] = [];
  const empty = (id: string, source: string): Stored => ({
    v: 1, id, kind: "pdf", file: options.file?.(source) ?? null,
    created: "2026-12-16T10:00:00Z", updated: "2026-12-16T10:00:00Z", rev: 0, fingerprint: null,
    pages: {}, sent: { pages: {}, rounds: 0, log: [], logRev: 0 }, message: "", messageRev: 0, rounds: [], ticks: [],
  });
  const mint = () => `mk-${(++seq).toString(16).padStart(8, "0")}`;
  const endsNow = (object: Stored) => !Object.keys(object.pages).length && !Object.keys(object.sent.pages).length && !object.message
    && !object.rounds.some((round) => round.state === "out") && !(asks.get(object.id)?.length);
  const write = (source: string, base: number | null, change: MarkupChange): MarkupSaved => {
    let object = objects.get(source);
    if (!object) {
      if (base !== null) throw conflict();
      object = empty(mint(), source);
    } else {
      if (base === null) throw conflict();
      const moved = (rev: number | undefined) => rev !== undefined && rev > base;
      for (const key of Object.keys(change.pages ?? {})) if (moved(object.pages[Number(key)]?.rev)) throw conflict();
      for (const key of Object.keys(change.sentPages ?? {})) if (moved(object.sent.pages[Number(key)]?.rev)) throw conflict();
      if ((change.log || change.sentRounds !== undefined) && object.sent.logRev > base) throw conflict();
      if (change.message !== undefined && object.messageRev > base) throw conflict();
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
    if (change.log) { next.sent.log = structuredClone(change.log); next.sent.logRev = rev; }
    if (change.sentRounds !== undefined) next.sent.rounds = change.sentRounds;
    if (change.message !== undefined) { next.message = change.message; next.messageRev = rev; }
    if (change.fingerprint) next.fingerprint = change.fingerprint;
    if (change.kind) next.kind = change.kind;
    if (change.view) next.view = structuredClone(change.view);
    if (endsNow(next)) {
      objects.delete(source);
      if (recording) saved.push([source, EMPTY_LAYER]);
      if (recording) options.onSave?.(source, EMPTY_LAYER, true);
      return { id: next.id, rev, ended: true };
    }
    objects.set(source, next);
    const layer = decodeObject(next).layer;
    if (recording) saved.push([source, layer]);
    if (recording) options.onSave?.(source, layer, false);
    return { id: next.id, rev, ended: false };
  };
  const byId = (id: string) => [...objects.entries()].find(([, object]) => object.id === id);
  const count = (pages: Record<number, WirePage>) => Object.values(pages).reduce((sum, page) => sum + page.marks.length, 0);
  const leafOf = (source: string) => (source.startsWith("outbox:") ? source.slice("outbox:".length) : null);
  const summary = ([source, object]: [string, Stored]): MarkupSummary<PhoneMarkupFile | null> & { outbox: string | null } => ({
    id: object.id, kind: object.kind, file: object.file, outbox: leafOf(source), fileName: object.file?.name ?? source.replace(/^(files|outbox):/, ""), missing: false,
    rev: object.rev, updated: object.updated, unsent: count(object.pages), sent: count(object.sent.pages), ticked: object.ticks.length,
    asks: asks.get(object.id)?.length ?? 0, rounds: object.rounds.map((round) => ({ id: round.id, at: round.at, state: round.state, tab: round.tab ?? null })),
  });
  const guard = () => { if (down) throw down; };
  const fake = {
    objects,
    saves,
    saved,
    reads,
    roundStates,
    finished,
    answered,
    /** Every call fails with `error` until called with null (no link). */
    offline(error: Error | null = Object.assign(new Error("offline"), { status: 0, code: "offline" })) {
      down = error;
    },
    /** The last accepted write's layer (null: none yet). */
    lastSaved(): Layer | null {
      return saved.length ? saved[saved.length - 1][1] : null;
    },
    /** The layer the object of `source` holds now (null: none). */
    layer(source: string): Layer | null {
      const object = objects.get(source);
      return object ? decodeObject(object).layer : null;
    },
    object(source: string): Stored | undefined {
      return objects.get(source);
    },
    /** The only object (tests of one file). */
    only(): Stored | undefined {
      return objects.size === 1 ? [...objects.values()][0] : undefined;
    },
    /** The file's layer as an earlier session saved it, with its extras. */
    seed(source: string, layer: Layer, extra: { message?: string; rounds?: MarkupRound[]; ticks?: MarkupTickRecord[]; fingerprint?: Stored["fingerprint"]; file?: PhoneMarkupFile | null; kind?: "pdf" | "image" | "model"; view?: ModelViewState } = {}): Stored {
      const had = objects.get(source);
      const change = encodeChange(had ? decodeObject(had).layer : EMPTY_LAYER, layer);
      if (extra.message) change.message = extra.message;
      if (extra.fingerprint) change.fingerprint = extra.fingerprint;
      if (extra.kind) change.kind = extra.kind;
      if (extra.view) change.view = extra.view;
      recording = false;
      try {
        if (Object.keys(change).length) write(source, had?.rev ?? null, change);
      } finally {
        recording = true;
      }
      let object = objects.get(source);
      if (!object) { object = empty(mint(), source); object.rev = 1; objects.set(source, object); }
      if (extra.rounds) object.rounds = structuredClone(extra.rounds);
      if (extra.ticks) object.ticks = structuredClone(extra.ticks);
      if (extra.file !== undefined) object.file = extra.file;
      return object;
    },
    /** An agent's ticks on the object (a host-only bump). */
    tick(source: string, ...ticks: MarkupTickRecord[]): void {
      const object = objects.get(source)!;
      object.rev += 1;
      object.ticks.push(...ticks);
    },
    /** An agent's question on the object of `source`. */
    ask(source: string, ask: PhoneMarkupAsk, tab: string | null = null): void {
      const object = objects.get(source) ?? fake.seed(source, EMPTY_LAYER);
      asks.set(object.id, [...(asks.get(object.id) ?? []), { ...ask, tab }]);
    },
    /** A write from another view or device. */
    foreign(source: string, change: MarkupChange): MarkupSaved {
      return write(source, objects.get(source)?.rev ?? null, change);
    },
    /** A round sent to `tab` (the host's half of a Submit, §2.3). */
    round(source: string, round: Partial<MarkupRound> & { id: string; tab: string }): void {
      const object = objects.get(source) ?? fake.seed(source, EMPTY_LAYER);
      object.rev += 1;
      object.rounds.push({ at: "2026-12-16T10:00:00Z", origin: "phone", mode: "list", undo: null, noUndo: null, state: "out", ...round });
    },
    /** A Submit as the host records it (§2.3): its `markup` change, then the
     *  round, answered as `answer` plus `markup: {id, rev, saved}`. */
    submitted<A extends object>(tab: string, body: { source?: { files: string } | { outbox: string }; round?: string; markup?: { base: number | null; change: MarkupChange } }, answer: A & { mode?: string; undo?: string | null; noUndo?: string | null }) {
      const source = body.source ? ("files" in body.source ? `files:${body.source.files}` : `outbox:${body.source.outbox}`) : "";
      let wrote = false;
      if (body.markup) {
        try { write(source, body.markup.base, body.markup.change); wrote = true; } catch { wrote = false; }
      }
      let object = objects.get(source);
      if (!object) { object = empty(mint(), source); objects.set(source, object); }
      object.rev += 1;
      object.rounds.push({
        id: String(body.round ?? `r${object.rounds.length + 1}`), at: new Date().toISOString(), tab, origin: "phone",
        mode: answer.mode === "apply" ? "apply" : "list", undo: answer.undo ?? null, noUndo: answer.noUndo ?? null, state: "out",
      });
      return { ...answer, markup: { id: object.id, rev: object.rev, saved: wrote } };
    },
    // ── The calls, as the api functions answer them ───────────────────────
    list(): (MarkupSummary<PhoneMarkupFile | null> & { outbox: string | null })[] {
      guard();
      return [...objects.entries()].map(summary);
    },
    /** As the phone route answers it (§2.5): with `fileName` and `outbox`. */
    read(source: string): (Stored & { fileName: string; outbox: string | null }) | null {
      guard();
      reads.push(source);
      const object = objects.get(source);
      return object ? { ...structuredClone(object), fileName: object.file?.name ?? source.replace(/^(files|outbox):/, ""), outbox: leafOf(source) } : null;
    },
    save(source: string, base: number | null, change: MarkupChange): MarkupSaved {
      guard();
      saves.push({ source, base, change: structuredClone(change) });
      return write(source, base, change);
    },
    finish(id: string): void {
      guard();
      finished.push(id);
      const found = byId(id);
      if (found) objects.delete(found[0]);
    },
    roundState(id: string, round: string, state: "done" | "undone"): { rev: number; ended: boolean } {
      guard();
      roundStates.push({ id, round, state });
      const found = byId(id);
      if (!found) throw Object.assign(new Error("markup_not_found"), { status: 404, code: "markup_not_found" });
      const object = found[1];
      object.rev += 1;
      object.rounds = object.rounds.map((entry) => (entry.id === round ? { ...entry, state } : entry));
      if (endsNow(object)) { objects.delete(found[0]); return { rev: object.rev, ended: true }; }
      return { rev: object.rev, ended: false };
    },
    asksOf(id: string): Ask[] {
      guard();
      return structuredClone(asks.get(id) ?? []);
    },
    settle(id: string, askId: string, answers?: unknown): void {
      guard();
      answered.push({ id, askId, answers });
      asks.set(id, (asks.get(id) ?? []).filter((ask) => ask.id !== askId));
    },
    /** The answer to a markup route, or `undefined` for any other request. */
    handle(input: string | URL | Request, init?: RequestInit): Response | undefined {
      const url = new URL(String(input instanceof Request ? input.url : input), "http://phone.test");
      const method = (init?.method ?? "GET").toUpperCase();
      const path = url.pathname;
      const call = (run: () => unknown) => {
        try {
          return json(run());
        } catch (error) {
          const { status, code } = error as { status?: number; code?: string };
          return json({ error: code ?? "other" }, status || 500);
        }
      };
      if (path === "/api/v1/markups/attention") return call(() => ({ projects: {} }));
      const match = /^\/api\/v1\/projects\/[^/]+\/markups(?:\/(.*))?$/.exec(path);
      if (!match) return undefined;
      const rest = match[1] ?? "";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      if (!rest && method === "GET") return call(() => ({ markups: fake.list() }));
      if (rest === "at") {
        const source = url.searchParams.get("source") ?? "";
        if (method === "GET") return call(() => ({ markup: fake.read(source) }));
        if (method === "PUT") return call(() => fake.save(source, (body?.base ?? null) as number | null, (body?.change ?? {}) as MarkupChange));
      }
      const [rawId, action, round] = rest.split("/");
      const id = decodeURIComponent(rawId ?? "");
      if (action === "finish" && method === "POST") return call(() => { fake.finish(id); return {}; });
      if (action === "rounds" && method === "POST" && round) return call(() => fake.roundState(id, decodeURIComponent(round), body?.state as "done" | "undone"));
      if (action === "questions" && method === "GET") return call(() => ({ asks: fake.asksOf(id) }));
      if ((action === "answer" || action === "dismiss") && method === "POST") return call(() => { fake.settle(id, String(body?.ask_id), body?.answers); return {}; });
      return json({ error: "not_found" }, 404);
    },
  };
  return fake;
}

// ── The shared instance the api fakes answer from ─────────────────────────

let bridge: { saveLayer?: (key: string, layer: Layer) => unknown } = {};
/** The legacy key each source was opened under (`legacyStoreBridge`). */
const keys = new Map<string, string>();
const mirror = (source: string, layer: Layer, ended: boolean) => {
  const key = keys.get(source);
  if (!key) return;
  // An ended object reads as an emptied layer, as the old store wrote it.
  void bridge.saveLayer?.(key, ended ? EMPTY_LAYER : layer);
};
export const phoneMarkups: { current: PhoneMarkupsFake; lastRead: string | null } = { current: phoneMarkupsFake({ onSave: mirror }), lastRead: null };

/** A fresh host for the next test. */
export function resetPhoneMarkups(options: { file?: (source: string) => PhoneMarkupFile | null } = {}): PhoneMarkupsFake {
  keys.clear();
  phoneMarkups.lastRead = null;
  phoneMarkups.current = phoneMarkupsFake({ ...options, onSave: mirror });
  return phoneMarkups.current;
}

const later = <T,>(run: () => T): Promise<T> => Promise.resolve().then(run);

/** The api functions of the markup objects, answered by `phoneMarkups`. */
export function markupApiFakes() {
  const host = () => phoneMarkups.current;
  const read = (source: string) => {
    phoneMarkups.lastRead = source;
    return host().read(source);
  };
  return {
    markupsTransport: () => ({
      list: () => later(() => host().list()),
      read: (source: string) => later(() => read(source)),
      save: (source: string, base: number | null, change: MarkupChange) => later(() => host().save(source, base, change)),
      finish: (id: string) => later(() => host().finish(id)),
      roundState: (id: string, round: string, state: "done" | "undone") => later(() => host().roundState(id, round, state)),
    }),
    listMarkups: (_project: string) => later(() => host().list()),
    readMarkupAt: (_project: string, source: string) => later(() => read(source)),
    saveMarkupAt: (_project: string, source: string, base: number | null, change: MarkupChange) => later(() => host().save(source, base, change)),
    finishMarkup: (_project: string, id: string) => later(() => host().finish(id)),
    setMarkupRoundState: (_project: string, id: string, round: string, state: "done" | "undone") => later(() => host().roundState(id, round, state)),
    readMarkupAsks: (_project: string, id: string) => later(() => host().asksOf(id)),
    answerMarkupAsk: (_project: string, id: string, askId: string, answers: unknown) => later(() => host().settle(id, askId, answers)),
    dismissMarkupAsk: (_project: string, id: string, askId: string) => later(() => host().settle(id, askId)),
    readMarkupAttention: () => later(() => ({})),
  };
}

interface LegacyStore {
  loadLayer: (key: string) => unknown;
  saveLayer: (key: string, layer: Layer) => unknown;
  clearLayer?: (key: string) => unknown;
}

/** `adoptLegacyLayer` over a test's mocked legacy store (see the top). */
export function legacyStoreBridge(store: LegacyStore) {
  return {
    async adoptLegacyLayer<F>(key: string, sync: MarkupSync<F>, extra: { kind?: "pdf" | "image" | "model"; message?: string; fingerprint?: Stored["fingerprint"] } = {}) {
      bridge = store;
      const source = phoneMarkups.lastRead;
      if (!source) return { result: "none" as const, layer: null };
      // Writes are mirrored under the file's own key, the first one asked.
      if (!keys.has(source)) keys.set(source, key);
      const stored = await store.loadLayer(key) as { layer: Layer; past?: Layer[]; fingerprint?: Stored["fingerprint"] } | null | "unavailable" | undefined;
      if (!stored || stored === "unavailable") return { result: stored === "unavailable" ? "kept" as const : "none" as const, layer: null };
      // A file that already has an object keeps it: the record was adopted.
      if (phoneMarkups.current.object(source)) return { result: "dropped" as const, layer: null };
      phoneMarkups.current.seed(source, stored.layer, { fingerprint: extra.fingerprint ?? stored.fingerprint, kind: extra.kind, message: extra.message });
      // Read as the view's own (the real adoption writes through the queue).
      await sync.load();
      return { result: "adopted" as const, layer: stored.layer, past: stored.past ?? [] };
    },
  };
}
