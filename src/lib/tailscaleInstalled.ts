import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isServerClient } from "./transport/linkState";

/**
 * Whether Tailscale is installed on the desktop's own machine. `null` while
 * unknown, and always `null` for a server client or when the backend cannot
 * answer — the caller offers no install then. Asked again whenever the window
 * regains focus, so an install finished in a terminal shows. The probe runs the
 * CLI (10 s limit), so only one is out at a time.
 */
export function useTailscaleInstalled(): boolean | null {
  const [installed, setInstalled] = useState<boolean | null>(null);
  useEffect(() => {
    if (isServerClient()) return;
    let alive = true;
    let pending = false;
    const probe = async () => {
      if (pending) return;
      pending = true;
      try {
        const answer = await invoke<{ installed?: unknown } | undefined>("mobile_tailscale_serve_status");
        if (alive && typeof answer?.installed === "boolean") setInstalled(answer.installed);
      } catch {
        // The last answer stays.
      } finally {
        pending = false;
      }
    };
    void probe();
    window.addEventListener("focus", probe);
    return () => {
      alive = false;
      window.removeEventListener("focus", probe);
    };
  }, []);
  return installed;
}
