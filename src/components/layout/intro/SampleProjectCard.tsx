import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { openSampleProject } from "../../../lib/projects/sampleProject";
import { ErrorNote } from "../../common/ErrorNote";
import { UntestedTag } from "../../common/UntestedTag";

/**
 * The intro's practice page: one click makes the sample project and opens its
 * start page in Mark up, so the first mark needs no document of one's own.
 * The wizard closes once the page is open, and stays with the reason if not.
 */
export function SampleProjectCard({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      await openSampleProject(t);
      onClose();
    } catch (e) {
      setError(t("intro.sample.failed", { error: String(e) }));
      setBusy(false);
    }
  };

  return (
    <div className="settings-card">
      <div className="how-to-start-step-title">
        {t("intro.sample.title")} <UntestedTag id="desktop.intro.sample" />
      </div>
      <div className="settings-help">{t("intro.sample.body")}</div>
      <div className="settings-link-row">
        <button type="button" className="settings-btn" disabled={busy} onClick={() => void open()}>
          {t(busy ? "intro.sample.opening" : "intro.sample.open")}
        </button>
      </div>
      {error && <ErrorNote error={error} />}
    </div>
  );
}
