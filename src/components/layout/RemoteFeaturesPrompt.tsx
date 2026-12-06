import { useModalFocus } from "../../hooks/useModalFocus";
import { useState } from "react";
import { Toggle } from "../common/Toggle";
import { useSettingsStore } from "../../stores/settings";
import { useT } from "../../lib/i18n";
import { CloseIcon } from "../common/icons/Icon";

/**
 * First-run ask for the two machine-wide remote surfaces that live in the
 * header — OpenVPN tunnel control and the global SSH machines list. Both
 * default ON, so this is what lets someone who does not use them switch them
 * off once instead of hunting for the toggles in Settings. Each switch is a
 * `toggle-card` with a worked example, so the choice can be made without
 * knowing what "global machines" means. Shown once (`Settings.remote_features_prompted`, marked seen
 * by the caller before this ever mounts); re-toggleable any time from
 * Settings' main panel. Reuses the `.modal-backdrop` + `.settings-dialog`
 * chrome, like `HowToStart`.
 */
export function RemoteFeaturesPrompt({ onClose }: { onClose: () => void }) {
  const t = useT();
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const [vpn, setVpn] = useState(true);
  const [machines, setMachines] = useState(true);

  // Escape saves the switches as they are now, like the backdrop. (The old
  // mount-time listener saved the ones it was mounted with.)
  const modalRef = useModalFocus(() => finish());

  const finish = () => {
    void updateSettings({ vpn_enabled: vpn, machines_enabled: machines });
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={finish}>
      <div
        ref={modalRef}
        tabIndex={-1}
        className="settings-dialog remote-features-prompt-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.remoteFeatures")}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="settings-title-row">
          <h2>{t("remoteFeatures.title")}</h2>
          <button aria-label={t("common.close")} type="button" className="dialog-close-btn" onClick={finish}><CloseIcon /></button>
        </div>
        <p className="settings-help">{t("remoteFeatures.help")}</p>

        <div className="remote-features-choices">
          <FeatureCard
            title={t("settings.vpnEnabled")}
            desc={t("remoteFeatures.vpnDesc")}
            checked={vpn}
            onChange={setVpn}
          />
          <FeatureCard
            title={t("settings.machinesEnabled")}
            desc={t("remoteFeatures.machinesDesc")}
            checked={machines}
            onChange={setMachines}
          />
        </div>

        <div className="settings-link-row">
          <button type="button" className="how-to-start-got-it" onClick={finish}>
            {t("remoteFeatures.continue")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One switch as a `toggle-card`: what it is, an example of who wants it. */
function FeatureCard({ title, desc, checked, onChange }: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className={`toggle-card${checked ? " is-on" : ""}`}>
      <span className="toggle-card-body">
        <span className="toggle-card-title">{title}</span>
        <span className="toggle-card-desc">{desc}</span>
      </span>
      <Toggle checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
