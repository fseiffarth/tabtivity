/**
 * The message under "Where this project runs": every agent CLI is allowed by
 * default, what to pick instead for safety- or privacy-critical work, and the
 * pros and cons of each option the dialog offers right now. The selected
 * option's points are always visible; the full comparison sits in a fold.
 * Order: this computer, Local models only, Docker, virtual machine last.
 */
import { useT, type TranslationKey } from "../../lib/i18n";
import { IS_HOST_WINDOWS } from "../../lib/platform";
import { UntestedTag } from "../common/UntestedTag";

type Option = "local" | "localOnly" | "container" | "vm";

const NAME: Record<Option, TranslationKey> = {
  local: "projectDialog.guide.localName",
  localOnly: "agentPrivacy.localTitle",
  container: "projectDialog.guide.containerName",
  vm: "projectDialog.guide.vmName",
};

const PROS: Record<Option, TranslationKey[]> = {
  local: ["projectDialog.guide.localProClis", "projectDialog.guide.localProTools", "projectDialog.guide.localProDisk"],
  localOnly: ["projectDialog.guide.localOnlyProCloud"],
  container: ["projectDialog.guide.containerProReach", "projectDialog.guide.containerProFiles"],
  vm: ["projectDialog.guide.vmProIsolation", "projectDialog.guide.vmProNetwork"],
};

const CONS: Record<Option, TranslationKey[]> = {
  local: [
    // Windows has no agent sandbox (`agent_fence`).
    IS_HOST_WINDOWS ? "projectDialog.guide.localConNoSandbox" : "projectDialog.guide.localConShells",
    "projectDialog.guide.conCloud",
  ],
  localOnly: [
    "projectDialog.guide.localOnlyConModel",
    "projectDialog.guide.localOnlyConFiles",
    "projectDialog.guide.localOnlyConNetwork",
  ],
  container: [
    "projectDialog.guide.containerConDocker",
    "projectDialog.guide.containerConClis",
    "projectDialog.guide.containerConTools",
    "projectDialog.guide.conCloud",
    "projectDialog.guide.containerConWrites",
  ],
  vm: [
    "projectDialog.guide.vmConDisk",
    "projectDialog.guide.vmConResources",
    "projectDialog.guide.vmConFiles",
    "projectDialog.guide.vmConClis",
    "projectDialog.guide.conCloud",
  ],
};

function OptionPoints({ option }: { option: Option }) {
  const t = useT();
  const name = t(NAME[option]);
  const list = (label: string, keys: TranslationKey[]) => (
    <>
      <span className="project-tier-guide-label">{label}</span>
      <ul aria-label={`${name}: ${label}`}>
        {keys.map((key) => (
          <li key={key}>{t(key)}</li>
        ))}
      </ul>
    </>
  );
  return (
    <div className="project-tier-guide-option" role="group" aria-label={name} data-option={option}>
      <strong>{name}</strong>
      {list(t("projectDialog.guide.pros"), PROS[option])}
      {list(t("projectDialog.guide.cons"), CONS[option])}
    </div>
  );
}

export function ProjectTierGuide({
  tier,
  localOnly,
  localOnlyOffered,
  containerOffered,
  vmOffered,
}: {
  tier: "local" | "container" | "vm";
  localOnly: boolean;
  localOnlyOffered: boolean;
  containerOffered: boolean;
  vmOffered: boolean;
}) {
  const t = useT();
  const offered: Option[] = [
    "local",
    ...(localOnlyOffered ? (["localOnly"] as const) : []),
    ...(containerOffered ? (["container"] as const) : []),
    ...(vmOffered ? (["vm"] as const) : []),
  ];
  const selected = offered.filter((o) => o === tier || (o === "localOnly" && localOnly));
  const stricter = offered.filter((o) => o !== "local").map((o) => t(NAME[o]));
  return (
    <div className="project-dialog-path project-tier-guide" data-testid="project-tier-guide">
      <p>
        {t("projectDialog.guide.allClis")}
        {stricter.length > 0 && ` ${t("projectDialog.guide.stricter", { options: stricter.join(", ") })}`}{" "}
        <UntestedTag id="projectDialog.tierGuide" />
      </p>
      <div data-testid="project-tier-selected">
        {selected.map((o) => (
          <OptionPoints key={o} option={o} />
        ))}
      </div>
      <details>
        <summary>{t("projectDialog.guide.compare")}</summary>
        {offered.map((o) => (
          <OptionPoints key={o} option={o} />
        ))}
      </details>
    </div>
  );
}
