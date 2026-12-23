import type { MutableRefObject } from "react";
import { WebglAddon } from "@xterm/addon-webgl";
import { reportFrontendIssue } from "../../crashReporter";
import type { TerminalLife } from "./terminalViewLife";

/** How long an OPEN pane must stay hidden before its renderer addon is
 *  released. The WebGL renderer holds a GL context (plus its glyph atlas and
 *  full-pane canvas) that the browser evicts once too many are live, and every
 *  tab of every open project stays mounted, so a session with several
 *  projects carried that for every terminal ever shown. Releasing the addon
 *  leaves xterm's paused DOM renderer in place; the buffer, scrollback,
 *  selection and PTY are untouched, and the addon is re-loaded the moment the
 *  pane is shown again (the same swap a WebGL context loss or the renderer
 *  flag already performs). The delay keeps ordinary tab flipping from paying
 *  the re-load. A pane on the DOM renderer has no addon to release. */
export const RENDERER_RELEASE_MS = 60_000;

/** How many lost WebGL contexts a pane recovers from. WebKit keeps 16 live and
 *  evicts the oldest, even the pane in view (measured on 2.52.6: 24 panes, 8
 *  lost), so a loss is usually not a broken GPU. The cap is for the driver that
 *  really does reset on every load. Turning the flag off clears the count. */
export const WEBGL_LOSS_RETRIES = 3;

/** Which renderer paints this terminal. xterm 6 has two: its built-in DOM
 *  renderer (styled spans per visible row, on the safe software path) and
 *  WebGL (GPU glyph atlas, faster). The canvas renderer that used to sit
 *  between them — the default here, because the DOM renderer's per-row
 *  rebuild made scrolling densely colored agent output slow under WebKitGTK
 *  with GPU compositing disabled (WEBKIT_DISABLE_DMABUF_RENDERER=1) — was
 *  removed upstream in xterm 6. WebGL rides the GPU/driver territory the
 *  DMABUF re-test failed on (docs/typing_latency_plan.md Step 4), so it
 *  stays opt-in via the `terminal_webgl` experimental flag and demotes
 *  itself: a construction/load failure falls back to the DOM renderer in
 *  the same call, and a context lost at runtime (driver reset, or the
 *  browser evicting the oldest of too many live contexts — every open pane
 *  holds one) disposes the addon, which leaves the DOM renderer until the
 *  pane is next on screen (WEBGL_LOSS_RETRIES). Either way the reason goes
 *  to crash.log: a frozen build has no devtools, and the two renderers look
 *  alike. A renderer must never take the terminal down. term.dispose() in
 *  the cleanup disposes the addon if one is loaded, so no teardown is kept
 *  here. */
export function createTerminalRenderer(life: TerminalLife, { openedRef, visibleRef, webglWantedRef }: {
  openedRef: MutableRefObject<boolean>;
  visibleRef: MutableRefObject<boolean>;
  webglWantedRef: MutableRefObject<boolean>;
}) {
  let webglAddon: WebglAddon | null = null;
  const dropWebgl = () => {
    if (!webglAddon) return;
    const addon = webglAddon;
    webglAddon = null;
    try {
      addon.dispose();
    } catch {
      /* already torn down */
    }
  };
  // Hibernation state: true while a long-hidden pane has had its renderer
  // addon released (RENDERER_RELEASE_MS). While set, `applyRenderer` stands
  // down — a renderer-flag flip on a hidden pane would otherwise re-allocate
  // what was just released; `restoreRenderer` picks the current flag on show.
  let rendererReleased = false;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let webglLosses = 0;
  // A hidden pane takes the hibernation path back: `restoreRenderer` picks
  // the current flag on show, and spends no context until then.
  const onWebglLost = () => {
    if (!webglAddon) return;
    dropWebgl();
    webglLosses += 1;
    const retry = webglLosses <= WEBGL_LOSS_RETRIES;
    reportFrontendIssue(
      "terminal-webgl",
      `context lost, ${webglLosses} in this pane${retry ? "" : "; staying on the DOM renderer"}`,
    );
    if (!retry) return;
    if (visibleRef.current) applyRenderer(webglWantedRef.current);
    else rendererReleased = true;
  };
  const applyRenderer = (wantWebgl: boolean) => {
    const term = life.term();
    if (life.cancelled() || !openedRef.current || rendererReleased || !term) return;
    if (wantWebgl) {
      if (webglAddon) return;
      try {
        webglAddon = new WebglAddon();
        webglAddon.onContextLoss(onWebglLost);
        term.loadAddon(webglAddon);
      } catch (e) {
        dropWebgl();
        reportFrontendIssue("terminal-webgl", `renderer failed to load: ${String(e)}`);
      }
    } else {
      dropWebgl();
      webglLosses = 0;
    }
  };
  const releaseRenderer = () => {
    releaseTimer = null;
    if (life.cancelled() || !openedRef.current || visibleRef.current) return;
    if (!webglAddon) return;
    dropWebgl();
    rendererReleased = true;
  };
  const restoreRenderer = () => {
    if (releaseTimer) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
    if (!rendererReleased) return;
    rendererReleased = false;
    applyRenderer(webglWantedRef.current);
  };
  /** The pane was shown or hidden. */
  const rendererVisibility = (nowVisible: boolean) => {
    if (nowVisible) {
      restoreRenderer();
      return;
    }
    if (releaseTimer || rendererReleased || !openedRef.current) return;
    releaseTimer = setTimeout(releaseRenderer, RENDERER_RELEASE_MS);
  };
  /** Teardown: drop a release still pending (the terminal disposes the addon). */
  const stopRelease = () => {
    if (releaseTimer) clearTimeout(releaseTimer);
  };
  return { applyRenderer, restoreRenderer, rendererVisibility, stopRelease };
}
