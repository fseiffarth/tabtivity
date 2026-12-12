import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { subscribeTauri } from "../hooks/useTauriListener";
import { storageKey } from "../lib/brand";

/**
 * "A new version of the app is out", for the window's update card
 * (`AppUpdateCard`). The backend's daily release check asks GitHub once a day
 * (behind Manage CLIs' daily-release switch, with the CLIs and Ollama) and
 * stores the answer; Settings → Updates' own check stores its answer too. This
 * store only reads that stored answer (`app_release_status`, no request out)
 * at mount and on the backend's `app-release-checked` broadcast.
 *
 * × remembers the release it closed in localStorage, so the card stays down
 * until a newer one is out; Update… hides it for this run only.
 */

/** Backend `services::app_update::ReleaseStatus`. */
export interface AppReleaseStatus {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  checkedAt: number | null;
}

/** The backend's broadcast after the daily check stored the app's release. */
export const APP_RELEASE_CHECKED_EVENT = "app-release-checked";

const DISMISSED_KEY = storageKey("app-release-dismissed");

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

interface AppReleaseStore {
  status: AppReleaseStatus | null;
  /** The release × closed for good (until a newer one is out). */
  dismissed: string | null;
  /** The release Update… put away for this run. */
  hiddenThisRun: string | null;
  load: () => Promise<void>;
  dismiss: (latest: string) => void;
  hideThisRun: (latest: string) => void;
}

let inflight: Promise<void> | null = null;

export const useAppReleaseStore = create<AppReleaseStore>((set) => ({
  status: null,
  dismissed: readDismissed(),
  hiddenThisRun: null,
  load: () => {
    inflight ??= invoke<AppReleaseStatus>("app_release_status")
      .then((status) => set({ status }))
      .catch(() => {
        // An older backend, or a browser client that is not the server's
        // admin: no answer is no card.
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  },
  dismiss: (latest) => {
    try {
      localStorage.setItem(DISMISSED_KEY, latest);
    } catch {
      // Not stored: the card comes back next launch, nothing worse.
    }
    set({ dismissed: latest });
  },
  hideThisRun: (latest) => set({ hiddenThisRun: latest }),
}));

/** The release the card offers, or null: a stored lookup found one newer than
 *  the running build, and neither × nor Update… put it away. */
export function offeredRelease(state: Pick<AppReleaseStore, "status" | "dismissed" | "hiddenThisRun">): string | null {
  const latest = state.status?.updateAvailable ? state.status.latest : null;
  if (!latest || latest === state.dismissed || latest === state.hiddenThisRun) return null;
  return latest;
}

/** Re-read on the backend's daily-check broadcast, for a component's lifetime. */
export function subscribeAppRelease(): () => void {
  return subscribeTauri(() =>
    listen(APP_RELEASE_CHECKED_EVENT, () => void useAppReleaseStore.getState().load()),
  );
}

/** Test hook: forget the window's read. */
export function resetAppRelease() {
  inflight = null;
  useAppReleaseStore.setState({ status: null, dismissed: readDismissed(), hiddenThisRun: null });
}
