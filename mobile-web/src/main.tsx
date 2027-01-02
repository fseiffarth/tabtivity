// First: storage keys an older build wrote move to their current names
// before any module reads them (a no-op while the app's name is unchanged).
import "../../src/lib/brandMigrationBoot";
import React from "react";
import ReactDOM from "react-dom/client";
// The app inside the desktop switcher (`shell/`): the home natively, another
// linked desktop in a frame.
import { DesktopShell } from "./shell/DesktopShell";
import { ErrorBoundary } from "./ErrorBoundary";
import "./style.css";
import "./themes.css";
import "./steering/steering.css";
// The work blocks' step colours, the desktop's too: outside the colour rewrite.
import "../../src/styles/step-colors.css";
// Last: Lantern (`uiStyle.ts`), all of it scoped to [data-ui="lantern"]. The
// shared tokens and lamp are their own modules, outside the colour rewrite
// (see lantern.css).
import "../../src/styles/lantern-tokens.css";
import "../../src/styles/lantern-lamp.css";
import "./lantern.css";
import "./lantern-chat.css";
import "./lantern-sideways.css";
import "./lantern-answer.css";
import { applyPhoneTheme } from "./theme";
import { applyPhoneUiStyle } from "./uiStyle";
import { rememberPushLanguage } from "./pushTitles";
import { hardenPrototype } from "../../src/lib/hardenPrototype";
import { traceConnect } from "./api";
import { storageDashKey } from "../../src/lib/brand";

/** The voice probe page (docs/phone_voice_plan.md, step 0): a developer tool,
 * shown instead of the app only for `?voiceProbe` while the desktop's "Show
 * untested tags" is on — the flag App.tsx caches from the status probe. Its
 * own chunk, so the app never loads it otherwise. Deleted in agent step S11. */
const VoiceProbe = React.lazy(() => import("./voiceProbe").then((module) => ({ default: module.VoiceProbe })));
function voiceProbeWanted(): boolean {
  try {
    return new URLSearchParams(window.location.search).has("voiceProbe")
      && localStorage.getItem(storageDashKey("show-untested-tags")) === "true";
  } catch {
    return false;
  }
}

hardenPrototype();
// An uncaught error or a rejection nobody awaited is otherwise invisible on a
// phone; the connect trace is the one place a failed sign-in already shows.
const traceFailure = (kind: string, cause: unknown) => {
  const text = cause instanceof Error ? cause.message : String(cause);
  // The browser's own harmless layout notice, not a failure: it only buried
  // the sign-in lines a bug report needs.
  if (text.startsWith("ResizeObserver loop")) return;
  traceConnect(`${kind}: ${text.slice(0, 160)}`);
};
window.addEventListener("error", (event) => traceFailure("error", event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => traceFailure("unhandled rejection", event.reason));
applyPhoneTheme();
applyPhoneUiStyle();
rememberPushLanguage();
if ("serviceWorker" in navigator) window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js"));
const page = voiceProbeWanted() ? <React.Suspense fallback={null}><VoiceProbe /></React.Suspense> : <DesktopShell />;
ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><ErrorBoundary>{page}</ErrorBoundary></React.StrictMode>);

