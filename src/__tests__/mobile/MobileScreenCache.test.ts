/**
 * The phone's last project detail and agent session (`screenCache.ts`), drawn
 * at once when the reader goes back and forth between a tab and its project.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { ProjectDetail, SessionTranscript } from "../../../mobile-web/src/api";
import {
  DETAIL_MAX_AGE_MS, forgetScreenCache, forgetTranscript, rememberDetail, rememberTranscript,
  rememberedDetail, rememberedTranscript,
} from "../../../mobile-web/src/screenCache";

const detail = (id: string) => ({ project: { id, label: id }, tabs: [] }) as unknown as ProjectDetail;
const session = (version: string, available = true): SessionTranscript =>
  ({ available, version, entries: [], truncated: false });

describe("screenCache", () => {
  beforeEach(() => forgetScreenCache());

  it("draws a project's detail until it is too old to trust", () => {
    rememberDetail("p1", detail("p1"), 1_000);
    expect(rememberedDetail("p1", 1_000 + DETAIL_MAX_AGE_MS)).toEqual(detail("p1"));
    expect(rememberedDetail("p1", 1_001 + DETAIL_MAX_AGE_MS)).toBeNull();
    expect(rememberedDetail("p2", 1_000)).toBeNull();
  });

  it("keeps a few projects, dropping the one written longest ago", () => {
    for (let index = 0; index < 13; index += 1) rememberDetail(`p${index}`, detail(`p${index}`), 1_000);
    expect(rememberedDetail("p0", 1_000)).toBeNull();
    expect(rememberedDetail("p12", 1_000)).not.toBeNull();
    // Writing one again makes it the newest.
    rememberDetail("p1", detail("p1"), 1_000);
    rememberDetail("p13", detail("p13"), 1_000);
    expect(rememberedDetail("p1", 1_000)).not.toBeNull();
    expect(rememberedDetail("p2", 1_000)).toBeNull();
  });

  it("keeps only a session that is there to read", () => {
    rememberTranscript("t1", session("v1"));
    expect(rememberedTranscript("t1")?.version).toBe("v1");
    // An unavailable answer must not decide the next open's view.
    rememberTranscript("t1", session("v2", false));
    expect(rememberedTranscript("t1")).toBeNull();
  });

  it("forgets a tab's chat it left, and everything at once", () => {
    rememberTranscript("t1", session("v1"));
    rememberTranscript("t2", session("v1"));
    rememberDetail("p1", detail("p1"));
    forgetTranscript("t1");
    expect(rememberedTranscript("t1")).toBeNull();
    expect(rememberedTranscript("t2")).not.toBeNull();
    forgetScreenCache();
    expect(rememberedTranscript("t2")).toBeNull();
    expect(rememberedDetail("p1")).toBeNull();
  });
});
