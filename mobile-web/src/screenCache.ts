/**
 * The last reads of the two screens the reader goes back and forth between:
 * a project's detail (`Project.tsx`) and an agent tab's stored session
 * (`useSessionChat.ts`). Each switch mounts its screen afresh (`App.tsx`), and
 * both used to start empty: a skeleton or a loading row for a whole desktop
 * round trip, every time. With these the screen paints what it showed last at
 * once and its first read brings it up to date. A seeded transcript also lets
 * that first read ask by version, which the desktop answers `unchanged`.
 *
 * In memory only, a few entries each, for the page's life; `forgetDeviceData`
 * drops them. Apart from the screens so that it can do so without loading
 * their code.
 */
import type { ProjectDetail, SessionTranscript } from "./api";

/** Older than this, a project's detail is not drawn: the skeleton is more
 * honest than a tab list from long ago. A transcript has no such limit — its
 * first read asks by version and corrects it. */
export const DETAIL_MAX_AGE_MS = 10 * 60_000;
const DETAIL_ENTRIES = 12;
const TRANSCRIPT_ENTRIES = 6;

const details = new Map<string, { detail: ProjectDetail; at: number }>();
const transcripts = new Map<string, SessionTranscript>();

/** Keeps `map` to `limit` entries, the most recently written last. */
function put<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function rememberedDetail(project: string, now = Date.now()): ProjectDetail | null {
  const kept = details.get(project);
  return kept && now - kept.at <= DETAIL_MAX_AGE_MS ? kept.detail : null;
}

export function rememberDetail(project: string, detail: ProjectDetail, now = Date.now()): void {
  put(details, project, { detail, at: now }, DETAIL_ENTRIES);
}

export function rememberedTranscript(tabId: string): SessionTranscript | null {
  return transcripts.get(tabId) ?? null;
}

/** Only a session that is there to read is kept: an unavailable answer
 * (no session yet, a failed read) would decide the view before the tab's
 * own first read does. */
export function rememberTranscript(tabId: string, transcript: SessionTranscript): void {
  if (transcript.available) put(transcripts, tabId, transcript, TRANSCRIPT_ENTRIES);
  else transcripts.delete(tabId);
}

/** The tab's chat is no longer the one kept (a resume, a clear). */
export function forgetTranscript(tabId: string): void {
  transcripts.delete(tabId);
}

/** Part of `forgetDeviceData`, and the tests' clean start. */
export function forgetScreenCache(): void {
  details.clear();
  transcripts.clear();
}
