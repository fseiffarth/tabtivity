import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../lib/i18n";
import { offeredRelease, subscribeAppRelease, useAppReleaseStore } from "../../stores/appRelease";
import { shownPrintRequests, usePrintRequestsStore } from "../../stores/printRequests";
import { CloseIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";

/**
 * Shell-mounted "<app> <latest> is out" card, bottom-left: the app's twin of a
 * new agent tab's "<CLI> <latest> is out" card. Reads only the stored release
 * lookup (`stores/appRelease`): at mount and when the backend's daily check
 * announces a new answer. Update… opens Settings → Updates (which downloads
 * and installs) and puts the card away for this run; × keeps that release
 * quiet until a newer one is out. Steps aside while an agent print request
 * holds the same corner — that one is waiting on the user.
 */
export function AppUpdateCard() {
  const t = useT();
  const status = useAppReleaseStore((s) => s.status);
  const latest = useAppReleaseStore(offeredRelease);
  const printing = usePrintRequestsStore((s) => shownPrintRequests(s).length > 0);

  useEffect(() => {
    void useAppReleaseStore.getState().load();
    return subscribeAppRelease();
  }, []);

  if (!latest || !status || printing) return null;
  const { dismiss, hideThisRun } = useAppReleaseStore.getState();
  return createPortal(
    <div className="cal-alarm-popup app-update-popup" role="status" aria-label={t("appUpdate.title", { latest })}>
      <div className="cal-alarm-head">
        <span className="cal-alarm-title">
          {t("appUpdate.title", { latest })} <UntestedTag id="appUpdate.card" />
        </span>
        <button
          type="button"
          className="btn-quiet"
          aria-label={t("appUpdate.dismiss")}
          title={t("appUpdate.dismiss")}
          onClick={() => dismiss(latest)}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="cal-alarm-list">
        <div className="cal-alarm-row">
          <div className="cal-alarm-when">{t("appUpdate.body", { current: status.current })}</div>
          <div className="cal-alarm-actions">
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                hideThisRun(latest);
                window.dispatchEvent(new CustomEvent("app:open-settings", { detail: "updates" }));
              }}
            >
              {t("appUpdate.open")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
