/**
 * The one save queue between a markup view and its object
 * (`docs/markup_objects_plan.md` §3) — the desktop's viewers and the phone's
 * markup view both drive their object through it, each with its own
 * `MarkupTransport`.
 *
 * - **One write in flight.** `save` hands over the layer (and message) the
 *   view shows now; while a write flies, the newest waiting state replaces the
 *   one before it, and the next write sends what changed from the object as
 *   last seen to that (`encodeChange`) — per-stroke saves coalesce.
 * - **Conflict → re-read → rebase.** A write refused as `conflict` reads the
 *   object again and rebases the view's state onto it (`rebaseLayer`: pieces
 *   only someone else changed are theirs, the view's own are sent again, a
 *   page both changed keeps both — ink is never dropped), tells the view
 *   (`onForeign`, the merged layer to show) and writes again.
 * - **Foreign writes are found.** An accepted write whose new revision is not
 *   the next one, or `adopt(rev)` after a change event or poll showed a newer
 *   revision, reads the object; whatever someone else changed meanwhile comes
 *   to the view through `onForeign`, with its own unsaved state kept on top.
 * - **Rounds and ticks** are the backend's: every read hands the whole object
 *   to `onState`.
 *
 * Usage (desktop and phone alike):
 *
 * ```ts
 * const sync = createMarkupSync(transport, source, {
 *   view: () => ({ layer: history.present, message }),
 *   onState: (state, cause) => setObject(state),        // rounds, ticks, rev
 *   onForeign: (layer, message) => replaceHistory(layer), // a change from elsewhere
 *   onStatus: (status, code) => setStorage(status),
 * });
 * const first = await sync.load();          // null: no object yet
 * sync.save({ layer, message, fingerprint, kind }); // after every change
 * await sync.flush();                       // before a Submit builds its change
 * sync.acknowledge(after, saved);           // a Submit's own write landed
 * void sync.adopt(summary.rev);             // `markups-changed` / poll
 * ```
 *
 * The phone's offline pending change (`store.ts` `savePending`) is
 * `sync.unsaved()` when a write failed, replayed later with `sync.replay`.
 */

import { sameModelView, type ModelViewState } from "../../../shared/model3d/view";
import { EMPTY_LAYER, isEmpty, hasSent, type Layer } from "./layer";
import { isConflict, markupCallCode, type MarkupChange, type MarkupFingerprint, type MarkupKind, type MarkupSaved, type MarkupTransport } from "./object";
import { decodeObject, encodeChange, foreignPieces, isEmptyChange, rebaseLayer, rebaseMessage, type DecodedMarkup } from "./wire";

/** What a view hands `save`: its layer and message as shown now; the file's
 *  fingerprint and the kind ride along whenever a write goes out. */
export type MarkupDraft = {
  layer: Layer;
  message?: string;
  fingerprint?: MarkupFingerprint | null;
  kind?: MarkupKind;
  /** The camera a `model` markup is drawn on. Written when the object has
   *  none or a different one, so a host sends it only while the object is
   *  new or holds no marks (the backend refuses a change with marks). */
  view?: ModelViewState | null;
  /** Write the fingerprint even when nothing else changed — the marks now sit
   *  on a new version of the file (a Reload under them). Only an object that
   *  exists is stamped. */
  stamp?: boolean;
};

/** How saving goes: written (`saved`), a write under way (`saving`), or not
 *  written (`unsaved`, with the refusal's code). */
export type MarkupSyncStatus = "saved" | "saving" | "unsaved";

/** Why `onState` was called: a read, an accepted write, or the object ended
 *  (finished, emptied, or gone). */
export type MarkupStateCause = "read" | "saved" | "ended";

/** A draft the backend has not taken yet, with the object it was made on —
 *  what the phone keeps for a write that could not reach the desktop. */
export type UnsavedDraft = MarkupDraft & { base: Layer; baseMessage: string; rev: number | null };

export type MarkupSyncOptions<F> = {
  /** The view's state now — what `adopt` keeps on top of a foreign change
   *  when the view changed something it has not handed to `save` yet. */
  view?: () => { layer: Layer; message?: string };
  onState?: (state: DecodedMarkup<F> | null, cause: MarkupStateCause) => void;
  /** Someone else changed the object under the view: `layer` and `message`
   *  are what to show from now on (the view's unsaved changes kept on top).
   *  A view clears its undo steps here — they were made on another layer. */
  onForeign?: (layer: Layer, message: string, state: DecodedMarkup<F> | null) => void;
  onStatus?: (status: MarkupSyncStatus, code?: string) => void;
  /** How many conflicts in a row a write rebases through before it gives up
   *  as `unsaved` / `conflict` (default 5). */
  maxRebases?: number;
};

export interface MarkupSync<F> {
  /** Reads the object (`null`: the file has none) and takes it as the state
   *  writes are made against. Rejects as the transport's `read` does. */
  load(): Promise<DecodedMarkup<F> | null>;
  /** The object as last read or written, or null. */
  current(): DecodedMarkup<F> | null;
  /** Queues the view's state; a write sends what changed. */
  save(draft: MarkupDraft): void;
  /** Resolves once nothing waits and nothing is in flight. */
  flush(): Promise<void>;
  /** Reads the object when `rev` is newer than the one known (always without
   *  `rev`) and nothing waits — a change event or a poll. */
  adopt(rev?: number): Promise<void>;
  /** A write made outside the queue (a Submit's own `markup` change) landed
   *  as `saved`: `draft` is now the object's state at `saved.rev`. */
  acknowledge(draft: MarkupDraft, saved: MarkupSaved): void;
  /** Whether something waits or is in flight. */
  busy(): boolean;
  /** The draft the last failed write could not save, with its base — for the
   *  phone's pending store; null when everything handed over is written. */
  unsaved(): UnsavedDraft | null;
  /** A draft kept from an earlier session (`unsaved()`), rebased onto the
   *  object as loaded and queued. Call after `load`. */
  replay(draft: UnsavedDraft): void;
  /** Sends the last failed draft again. */
  retry(): void;
  /** No more callbacks and no new drafts; a write in flight, and the draft
   *  waiting behind it, are let go out unheard. */
  dispose(): void;
}

function sameFingerprint(a: MarkupFingerprint | null | undefined, b: MarkupFingerprint | null | undefined): boolean {
  return (a ?? null) === (b ?? null) || (!!a && !!b && a.size === b.size && a.modified === b.modified);
}

/** Whether a layer holds nothing on either side. */
function blank(layer: Layer): boolean {
  return isEmpty(layer) && !hasSent(layer);
}

export function createMarkupSync<S, F>(transport: MarkupTransport<S, F>, source: S, options: MarkupSyncOptions<F> = {}): MarkupSync<F> {
  let server: DecodedMarkup<F> | null = null;
  /** The newest draft waiting for its write. */
  let waiting: MarkupDraft | null = null;
  /** The draft the last write failed to save (not a conflict). */
  let failed: { draft: MarkupDraft; base: Layer; baseMessage: string; rev: number | null } | null = null;
  let flying = false;
  let disposed = false;
  let flushers: (() => void)[] = [];
  /** The object moved on in a way the state here does not show (a Submit's
   *  round): the next `adopt` reads it whatever revision it is told. */
  let stale = false;
  const maxRebases = options.maxRebases ?? 5;

  const layerOf = () => server?.layer ?? EMPTY_LAYER;
  /** `draft` with the view's layer and message as they are now. */
  const viewDraft = (draft: MarkupDraft): MarkupDraft => {
    const view = options.view?.();
    return view ? { ...draft, layer: view.layer, message: view.message ?? draft.message } : draft;
  };
  const messageOf = () => server?.message ?? "";
  const status = (value: MarkupSyncStatus, code?: string) => {
    if (!disposed) options.onStatus?.(value, code);
  };
  const state = (cause: MarkupStateCause) => {
    if (!disposed) options.onState?.(server, cause);
  };
  const settle = () => {
    if (flying || waiting) return;
    const done = flushers;
    flushers = [];
    for (const resolve of done) resolve();
  };

  /** The change from the object as known to `draft`. */
  const changeFor = (draft: MarkupDraft): MarkupChange => {
    const change = encodeChange(layerOf(), draft.layer);
    if (draft.message !== undefined && draft.message !== messageOf()) change.message = draft.message;
    const restamp = !!draft.stamp && !!server && !!draft.fingerprint && !sameFingerprint(draft.fingerprint, server.fingerprint);
    if (isEmptyChange(change) && !restamp) return change;
    if (draft.fingerprint && !sameFingerprint(draft.fingerprint, server?.fingerprint)) change.fingerprint = draft.fingerprint;
    if (draft.kind && (!server || draft.kind !== server.kind)) change.kind = draft.kind;
    if (draft.view && !sameModelView(draft.view, server?.view)) change.view = draft.view;
    return change;
  };

  /** The object read again: whatever someone else changed since `baseRev`
   *  (the writer's own revisions `own` aside) is merged under the view's
   *  state, which `latest` gives once the read is back (whatever was handed to
   *  `save` meanwhile is in it). Returns the merged draft, or null when the
   *  object ended with nothing new on top. */
  const reread = async (latest: () => MarkupDraft, base: Layer, baseMessage: string, baseRev: number, own: ReadonlySet<number>): Promise<MarkupDraft | null> => {
    const wire = await transport.read(source);
    stale = false;
    const mine = latest();
    if (!wire) {
      const hadObject = server !== null;
      server = null;
      state("ended");
      // Finished elsewhere: the marks go with it — but what the view drew
      // since its last write is its own and starts a new object.
      const added = rebaseLayer(base, mine.layer, decodeObject(emptyWire()), { page: () => true, sentPage: () => true, log: true, message: true, any: true });
      if (hadObject && !disposed) options.onForeign?.(added, mine.message ?? "", null);
      return blank(added) ? null : { ...mine, layer: added };
    }
    const theirs = decodeObject(wire);
    const foreign = foreignPieces(base, baseRev, theirs, own);
    // Nothing of the layer changed elsewhere: the read brings rounds, ticks
    // and the revision, and the layer stays the very objects the view holds —
    // so the next write still names only what the view changes.
    server = foreign.any ? theirs : { ...theirs, layer: base, message: baseMessage };
    state("read");
    if (!foreign.any) return { ...mine };
    const layer = rebaseLayer(base, mine.layer, theirs, foreign);
    const message = rebaseMessage(baseMessage, mine.message ?? baseMessage, theirs.message);
    if (!disposed) options.onForeign?.(layer, message, theirs);
    return { ...mine, layer, message };
  };

  // A disposed queue still writes what was handed to it — unheard (no
  // callbacks), so a view that goes away right after a stroke loses no ink.
  const pump = async () => {
    if (flying) return;
    let rebases = 0;
    let wrote = false;
    flying = true;
    try {
      while (waiting) {
        const draft = waiting;
        waiting = null;
        const change = changeFor(draft);
        if (isEmptyChange(change)) continue;
        const base = layerOf();
        const baseMessage = messageOf();
        const baseRev = server?.rev ?? 0;
        const created = server === null;
        status("saving");
        wrote = true;
        let saved: MarkupSaved;
        try {
          saved = await transport.save(source, server ? server.rev : null, change);
          // A host that answered nothing usable (an older backend) did not write.
          if (!saved || typeof saved !== "object" || typeof saved.id !== "string" || typeof saved.rev !== "number") throw "invalid_answer";
        } catch (error) {
          if (isConflict(error) && rebases < maxRebases) {
            rebases += 1;
            try {
              waiting = await reread(() => waiting ?? draft, base, baseMessage, baseRev, new Set());
            } catch (readError) {
              failed = { draft: waiting ?? draft, base, baseMessage, rev: created ? null : baseRev };
              waiting = null;
              status("unsaved", markupCallCode(readError));
            }
            continue;
          }
          // Not written: kept for `retry` (and the phone's pending store); a
          // newer draft waiting is tried next anyway.
          failed = { draft: waiting ?? draft, base, baseMessage, rev: created ? null : baseRev };
          waiting = null;
          status("unsaved", markupCallCode(error));
          continue;
        }
        failed = null;
        rebases = 0;
        if (saved.ended) {
          server = null;
          state("ended");
        } else {
          const revs = server ? { ...server.revs, pages: { ...server.revs.pages }, sent: { ...server.revs.sent } } : { pages: {}, sent: {}, log: 0, message: 0 };
          for (const key of Object.keys(change.pages ?? {})) revs.pages[Number(key)] = saved.rev;
          for (const key of Object.keys(change.sentPages ?? {})) revs.sent[Number(key)] = saved.rev;
          if (change.log) revs.log = saved.rev;
          if (change.message !== undefined) revs.message = saved.rev;
          server = {
            ...(server ?? { file: undefined as F, rounds: [], ticks: [], fingerprint: null }),
            id: saved.id,
            kind: change.kind ?? server?.kind ?? draft.kind ?? "pdf",
            view: change.view ?? server?.view ?? draft.view ?? null,
            rev: saved.rev,
            fingerprint: change.fingerprint ?? server?.fingerprint ?? null,
            layer: draft.layer,
            message: change.message ?? messageOf(),
            revs,
          };
          state("saved");
          // A revision skipped is someone else's write in between (an agent's
          // tick, a round, another device): read it, and the object a new one
          // was created as.
          if (created || saved.rev !== baseRev + 1) {
            const written = server.message;
            try {
              waiting = await reread(() => waiting ?? viewDraft(draft), draft.layer, written, baseRev, new Set([saved.rev]));
            } catch {
              // The write stands; the next change event reads it again.
            }
          }
        }
      }
      if (wrote && !failed && !disposed) status("saved");
    } finally {
      flying = false;
      settle();
    }
  };

  /** `adopt`, with `hint` standing in for the view: right after
   *  `acknowledge` the view has not drawn the acknowledged layer yet, and
   *  reading it then would write the old one back over the host's write. */
  const adoptWith = async (rev: number | undefined, hint: MarkupDraft | null): Promise<void> => {
    if (disposed || flying || waiting) return;
    if (!stale && rev !== undefined && server && rev <= server.rev) return;
    const base = layerOf();
    const baseMessage = messageOf();
    const baseRev = server?.rev ?? 0;
    const latest = (): MarkupDraft => {
      if (waiting) return waiting;
      if (hint) return hint;
      const view = options.view?.();
      return { layer: view?.layer ?? base, message: view?.message ?? baseMessage };
    };
    try {
      flying = true;
      // The view's changes not written yet go on top (an empty change when
      // there were none).
      waiting = await reread(latest, base, baseMessage, baseRev, new Set());
    } catch {
      // Unreadable now: the next event tries again.
    } finally {
      flying = false;
    }
    if (waiting) void pump();
    else settle();
    };

  return {
    async load() {
      const wire = await transport.read(source);
      server = wire ? decodeObject(wire) : null;
      state("read");
      return server;
    },
    current: () => server,
    save(draft) {
      if (disposed) return;
      waiting = draft;
      void pump();
    },
    flush() {
      if (!flying && !waiting) return Promise.resolve();
      return new Promise((resolve) => flushers.push(resolve));
    },
    async adopt(rev) {
      await adoptWith(rev, null);
    },
    acknowledge(draft, saved) {
      if (disposed) return;
      if (saved.ended) {
        server = null;
        state("ended");
        return;
      }
      const change = changeFor(draft);
      const revs = server ? { ...server.revs, pages: { ...server.revs.pages }, sent: { ...server.revs.sent } } : { pages: {}, sent: {}, log: 0, message: 0 };
      for (const key of Object.keys(change.pages ?? {})) revs.pages[Number(key)] = saved.rev;
      for (const key of Object.keys(change.sentPages ?? {})) revs.sent[Number(key)] = saved.rev;
      if (change.log) revs.log = saved.rev;
      if (change.message !== undefined) revs.message = saved.rev;
      server = {
        ...(server ?? { file: undefined as F, rounds: [], ticks: [], fingerprint: null, kind: draft.kind ?? "pdf" }),
        id: saved.id,
        view: change.view ?? server?.view ?? draft.view ?? null,
        rev: saved.rev,
        layer: draft.layer,
        message: draft.message ?? messageOf(),
        revs,
      };
      state("saved");
      // The Submit also recorded a round, which only a read brings: the next
      // `adopt` reads whatever revision it is told, and one is tried now.
      stale = true;
      void adoptWith(undefined, { layer: draft.layer, message: draft.message ?? messageOf() });
    },
    busy: () => flying || waiting !== null,
    unsaved: () => (failed ? { ...failed.draft, base: failed.base, baseMessage: failed.baseMessage, rev: failed.rev } : null),
    replay(draft) {
      if (disposed) return;
      const theirs = server;
      if (!theirs) {
        waiting = { layer: draft.layer, message: draft.message, fingerprint: draft.fingerprint, kind: draft.kind, view: draft.view };
      } else if (draft.rev !== null && draft.rev === theirs.rev) {
        waiting = { layer: draft.layer, message: draft.message, fingerprint: draft.fingerprint, kind: draft.kind, view: draft.view };
      } else {
        const foreign = foreignPieces(draft.base, draft.rev ?? 0, theirs);
        const layer = rebaseLayer(draft.base, draft.layer, theirs, foreign);
        const message = rebaseMessage(draft.baseMessage, draft.message ?? draft.baseMessage, theirs.message);
        waiting = { layer, message, fingerprint: draft.fingerprint, kind: draft.kind, view: draft.view };
        options.onForeign?.(layer, message, theirs);
      }
      void pump();
    },
    retry() {
      if (!failed || disposed) return;
      if (!waiting) waiting = failed.draft;
      failed = null;
      void pump();
    },
    dispose() {
      disposed = true;
      // What waits goes out unheard (`pump`); nothing new is taken.
      if (waiting && !flying) void pump();
      settle();
    },
  };
}

/** An object with nothing in it, for merging against "gone". */
function emptyWire() {
  return {
    v: 1 as const, id: "", kind: "pdf" as const, file: null, created: "", updated: "", rev: 0, fingerprint: null,
    pages: {}, sent: { pages: {}, rounds: 0, log: [], logRev: 0 }, message: "", messageRev: 0, rounds: [], ticks: [],
  };
}
