import { useEffect, useState } from "react";
import { BRAND } from "../../lib/brand";
import { useT } from "../../lib/i18n";
import { LogoIcon } from "./LogoIcon";

/**
 * A small launch curtain gives the otherwise-empty WebView a clear "Tabtivity is
 * starting" state while the settings and project records arrive over IPC. It
 * has a minimum display time so a warm launch does not flash a single frame.
 */
export function StartupSplash({ ready }: { ready: boolean }) {
  const t = useT();
  const [closing, setClosing] = useState(false);
  const [shown, setShown] = useState(true);

  useEffect(() => {
    if (!ready) return;
    const closeAfter = Math.max(0, 700 - performance.now());
    const closeTimer = window.setTimeout(() => setClosing(true), closeAfter);
    const removeTimer = window.setTimeout(() => setShown(false), closeAfter + 360);
    return () => {
      window.clearTimeout(closeTimer);
      window.clearTimeout(removeTimer);
    };
  }, [ready]);

  if (!shown) return null;
  const message = t(ready ? "startup.ready" : "startup.opening");

  return (
    <div
      className={`startup-splash${closing ? " leaving" : ""}`}
      role="status"
      aria-live="polite"
      aria-label={message}
    >
      <div className="startup-splash-mark" aria-hidden="true">
        <span className="startup-splash-orbit startup-splash-orbit-one" />
        <span className="startup-splash-orbit startup-splash-orbit-two" />
        <LogoIcon />
      </div>
      <div className="startup-splash-name">{BRAND.display.toUpperCase()}</div>
      <div className="startup-splash-message">{message}</div>
      <div className="startup-splash-progress" aria-hidden="true"><span /></div>
    </div>
  );
}
