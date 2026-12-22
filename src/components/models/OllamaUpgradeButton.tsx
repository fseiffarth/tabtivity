import { useT } from "../../lib/i18n";
import type { OllamaVersionStatus } from "../../lib/agents/localDrivers";
import { UntestedTag } from "../common/UntestedTag";

/** The "Upgrade to X" click beside the installed Ollama version. Where no
 *  upgrade would change the copy in use (`shadowing_copy`), it says which
 *  program wins instead of offering one. */
export function OllamaUpgradeButton({
  version,
  className,
  onClick,
}: {
  version: OllamaVersionStatus | null | undefined;
  className: string;
  onClick: () => void;
}) {
  const t = useT();
  if (!version?.update_available) return null;
  if (version.shadowing_copy) {
    return (
      <span className="lm-status-note">
        {t("localModel.ollamaUpgradeShadowed", { latest: version.latest, path: version.shadowing_copy })}{" "}
        <UntestedTag id="ollama.upgradeShadowed" />
      </span>
    );
  }
  return (
    <button
      type="button"
      className={className}
      title={`${t("localModel.ollamaUpdateSentence", { latest: version.latest, current: version.current })} — ${t("localModel.ollamaUpgradeTitle", { latest: version.latest })}`}
      onClick={onClick}
    >
      {t("localModel.ov.upgradeTo", { latest: version.latest })}
    </button>
  );
}
