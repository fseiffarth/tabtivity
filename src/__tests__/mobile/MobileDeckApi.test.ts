/**
 * The phone's deck calls (`mobile-web/src/api.ts`) over the routes of
 * `docs/phone_deck_plan.md` step 1, behind a stubbed `fetch`: the exact
 * requests (raw deck text as the save's body, the version in the query), the
 * answers read, and the refusals as `ApiError`s the editor maps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError, listPresenting, readDeckFile, saveDeckFile, stepPresenting, type PresentingTalk,
} from "../../../mobile-web/src/api";

type Seen = { method: string; url: string; body: unknown; headers: Record<string, string> };
let seen: Seen[];
let answer: (url: string, init?: RequestInit) => { status?: number; body: unknown };

const ROW = { token: "tok-deck", name: "talk.tabdeck.json", kind: "text/plain; charset=utf-8", size: 10, modified: 5 };

beforeEach(() => {
  seen = [];
  answer = () => ({ body: {} });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({
      method: init?.method ?? "GET", url, body: init?.body,
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
    });
    const reply = answer(url, init);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("readDeckFile", () => {
  it("asks for the deck by its token and reads text, version, base and assets", async () => {
    answer = () => ({ body: { text: "{}", version: "ab".repeat(32), base: ROW, assets: { "../fig.png": { ...ROW, token: "tok-fig", kind: "image/png" } } } });
    const read = await readDeckFile("p 1", "tok/1");
    expect(seen[0]).toMatchObject({ method: "GET", url: "/api/v1/projects/p%201/files/deck?f=tok%2F1" });
    expect(read).toMatchObject({ text: "{}", version: "ab".repeat(32), base: ROW });
    expect(Object.keys(read.assets)).toEqual(["../fig.png"]);
  });

  it("defaults a missing base and assets, and refuses an answer without text or version", async () => {
    answer = () => ({ body: { text: "{}", version: "v" } });
    expect(await readDeckFile("p1", "t")).toEqual({ text: "{}", version: "v", base: null, assets: {} });
    answer = () => ({ body: { text: "{}" } });
    await expect(readDeckFile("p1", "t")).rejects.toMatchObject({ code: "malformed_response" });
  });

  it("surfaces the route's refusals by code", async () => {
    for (const [status, code] of [[404, "decks_off"], [415, "unsupported"], [413, "file_too_large"], [404, "file_not_found"]] as const) {
      answer = () => ({ status, body: { error: code } });
      await expect(readDeckFile("p1", "t")).rejects.toMatchObject({ status, code });
    }
  });
});

describe("saveDeckFile", () => {
  it("posts the raw deck text with the version it read and answers the new version and row", async () => {
    const text = `${JSON.stringify({ version: 1, slides: [] }, null, 2)}\n`;
    answer = () => ({ body: { version: "cd".repeat(32), file: ROW } });
    const saved = await saveDeckFile("p1", "tok/1", "ab".repeat(32), text);
    expect(seen[0]).toMatchObject({ method: "POST", url: `/api/v1/projects/p1/files/deck?f=tok%2F1&version=${"ab".repeat(32)}`, body: text });
    expect(seen[0].headers["Content-Type"]).toMatch(/^text\/plain/);
    expect(saved).toEqual({ version: "cd".repeat(32), file: ROW });
  });

  it("throws the refusal's status and code: a changed file, the switch, a vanished file", async () => {
    for (const [status, code] of [[409, "file_changed"], [403, "uploads_off"], [404, "file_not_found"], [400, "invalid"], [413, "file_too_large"]] as const) {
      answer = () => ({ status, body: { error: code } });
      const failure = await saveDeckFile("p1", "t", "v", "{}").catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiError);
      expect(failure).toMatchObject({ status, code });
    }
    answer = () => ({ body: { version: "v" } });
    await expect(saveDeckFile("p1", "t", "v", "{}")).rejects.toMatchObject({ code: "malformed_response" });
  });
});

const TALK: PresentingTalk = {
  id: "0b9e6f9a-1c2d-4e3f-8a4b-5c6d7e8f9a0b", name: "talk.tabdeck.json", slide: 2, total: 9, step: 1, steps: 3,
  stop: 4, notes: "hi", black: false, elapsedMs: 1000, paused: false,
};

describe("the clicker calls", () => {
  it("lists the project's talks and reads a headless desktop as none", async () => {
    answer = () => ({ body: { talks: [TALK] } });
    expect(await listPresenting("p1")).toEqual({ talks: [TALK], desktop_available: undefined });
    expect(seen[0]).toMatchObject({ method: "GET", url: "/api/v1/projects/p1/presenting" });
    answer = () => ({ body: { talks: [], desktop_available: false } });
    expect(await listPresenting("p1")).toEqual({ talks: [], desktop_available: false });
    answer = () => ({ body: {} });
    expect((await listPresenting("p1")).talks).toEqual([]);
    // The open deck's token narrows the answer to that very file.
    await listPresenting("p1", undefined, "tok/1");
    expect(seen[seen.length - 1]).toMatchObject({ method: "GET", url: "/api/v1/projects/p1/presenting?f=tok%2F1" });
  });

  it("presses one of the five actions, echoing the stop the phone saw", async () => {
    answer = () => ({ body: { seen: true } });
    await stepPresenting("p1", TALK.id, "next_slide", 4);
    await stepPresenting("p1", TALK.id, "black");
    expect(seen[0]).toMatchObject({ method: "POST", url: `/api/v1/projects/p1/presenting/${TALK.id}/step` });
    expect(JSON.parse(String(seen[0].body))).toEqual({ action: "next_slide", from: 4 });
    expect(JSON.parse(String(seen[1].body))).toEqual({ action: "black" });
  });

  it("reads a talk that ended and a desktop that is gone as their codes", async () => {
    answer = () => ({ status: 404, body: { error: "not_presenting" } });
    await expect(stepPresenting("p1", TALK.id, "next", 1)).rejects.toMatchObject({ status: 404, code: "not_presenting" });
    answer = () => ({ status: 503, body: { error: "desktop_unavailable" } });
    await expect(stepPresenting("p1", TALK.id, "next")).rejects.toMatchObject({ status: 503, code: "desktop_unavailable" });
  });
});
