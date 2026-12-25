import { useEffect, useRef, useState } from "react";
import { useT } from "../../../lib/i18n";
import { useSettingsStore } from "../../../stores/settings";
import type { Settings } from "../../../types";
import { ErrorNote } from "../../common/ErrorNote";
import { FeatureCard } from "../../common/FeatureCard";
import { UntestedTag } from "../../common/UntestedTag";

/**
 * Intro page "Your tools": which optional surfaces the user wants — VPN
 * control, the SSH machines list, contextual hints. Each card is its Settings
 * row (same key, same default on) and saves on the toggle, only that key, so
 * paging past changes nothing. `onSeen` tells the launch that the separate
 * `RemoteFeaturesPrompt` ask is answered here.
 */
export function ToolsPage({ onSeen }: { onSeen?: () => void }) {
  const t = useT();
  const vpn = useSettingsStore((s) => s.settings?.vpn_enabled ?? true);
  const machines = useSettingsStore((s) => s.settings?.machines_enabled ?? true);
  const hints = useSettingsStore((s) => s.settings?.hints_enabled ?? true);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const [error, setError] = useState<string | null>(null);

  // Once per showing, also when the caller passes a new function each render.
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current) return;
    reported.current = true;
    onSeen?.();
  }, [onSeen]);

  const save = (patch: Partial<Settings>) => {
    setError(null);
    // A failed write puts the switch back by itself (the store reverts).
    updateSettings(patch).catch((e: unknown) => setError(String(e)));
  };

  return (
    <>
      <p className="settings-help">
        {t("intro.tools.lead")} <UntestedTag id="desktop.intro.tools" />
      </p>
      <div className="remote-features-choices" role="group" aria-label={t("intro.page.tools")}>
        <FeatureCard
          title={t("settings.vpnEnabled")}
          desc={t("remoteFeatures.vpnDesc")}
          checked={vpn}
          onChange={(on) => save({ vpn_enabled: on })}
        />
        <FeatureCard
          title={t("settings.machinesEnabled")}
          desc={t("remoteFeatures.machinesDesc")}
          checked={machines}
          onChange={(on) => save({ machines_enabled: on })}
        />
        <FeatureCard
          title={t("settings.showHints")}
          desc={t("intro.tools.hintsDesc")}
          checked={hints}
          onChange={(on) => save({ hints_enabled: on })}
        />
      </div>
      {error && <ErrorNote className="project-dialog-error" error={error} role="alert" />}
      <p className="settings-help">
        {t("intro.tools.later", { remote: t("settings.remoteFeatures"), hints: t("settings.hintsOnboarding") })}
      </p>
    </>
  );
}
