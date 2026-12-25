import { useModalFocus } from "../../hooks/useModalFocus";
import { useSettingsStore } from "../../stores/settings";
import { SETTINGS_ANCHORS } from "../layout/settingsUi";
import { runInstallInTab, tailscaleInstall, tailscaleInstallNextKey, tmuxInstallCmd } from "../../lib/installCommand";
import { useTmuxAvailable } from "../../lib/tmuxAvailable";
import { useTailscaleInstalled } from "../../lib/tailscaleInstalled";
import { tailscaleServeCommand, tailscaleServeLine } from "../../lib/tailscaleServeCommand";
import { UntestedTag } from "../common/UntestedTag";
import { useT, translateNow } from "../../lib/i18n";
import { MOBILE_HOST_KEY } from "../../lib/brand";
import { useDialogs } from "../common/PromptDialogs";
import { CloseIcon } from "../common/icons/Icon";

const DEFAULT_PORT = 8742;

// Where each step's Tailscale part is done. Store pages, not a generic search,
// so the phone link lands on the real app.
const TAILSCALE_ABOUT_URL = "https://tailscale.com/kb/1151/what-is-tailscale";
const TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";
const TAILSCALE_APP_STORE_URL = "https://apps.apple.com/app/tailscale/id1470499037";
const TAILSCALE_PLAY_URL = "https://play.google.com/store/apps/details?id=com.tailscale.ipn";
const TAILSCALE_MACHINES_URL = "https://login.tailscale.com/admin/machines";
const TAILSCALE_SERVE_DOCS_URL = "https://tailscale.com/docs/features/tailscale-serve";

function ExternalLinks({ links }: { links: Array<[string, string]> }) {
  return (
    <div className="settings-link-row">
      {links.map(([href, label]) => (
        <a key={href} href={href} target="_blank" rel="noreferrer">{label} ↗</a>
      ))}
    </div>
  );
}

/**
 * The setup instruction behind the header's phone icon while Tabtivity Mobile is
 * off — the one door into Mobile for someone who has never used it.
 *
 * The full guide lives in Mobile settings, which is exactly the problem it
 * solves: a feature nobody has switched on is a feature nobody goes looking for
 * in the settings scroll. The icon is therefore shown *before* setup too, and
 * clicking it opens this — the same six steps, in the order they are performed,
 * with the two that Tabtivity can do for the user (run the `tailscale serve`
 * command, land on the Mobile section of Settings) as buttons in their own step.
 *
 * Chrome is `HowToStart`'s down to the class names — `.modal-backdrop` +
 * `.settings-dialog` split-scroll frame, `.how-to-start-steps` — because it is
 * the same kind of object: a numbered, one-screen instruction. No new CSS.
 */
export function MobileSetupGuide({ onClose }: { onClose: () => void }) {
  const t = useT();
  const stored = useSettingsStore((s) => s.settings?.[MOBILE_HOST_KEY]);
  // The command has to name the port Tabtivity will actually listen on, so a user
  // who already changed it in Mobile settings is not told to publish 8742.
  const port = Number.isInteger(stored?.port) && (stored?.port ?? 0) >= 1024 && (stored?.port ?? 0) <= 65535
    ? (stored?.port as number)
    : DEFAULT_PORT;
  const command = tailscaleServeLine(port);

  const modalRef = useModalFocus(onClose);
  const tmuxAvailable = useTmuxAvailable();
  const tailscaleInstalled = useTailscaleInstalled();
  const { confirmAction, dialogs } = useDialogs();

  // Same one-click shape as Mobile settings' own button (and every other
  // install-via-command flow): the command runs in a root terminal the root
  // console floats over — so the guide steps aside for the terminal it opened.
  // The line run names the CLI the backend resolved (2442s).
  const setUpInTerminal = async () => {
    const command = await tailscaleServeCommand(port);
    const ok = await confirmAction({
      title: translateNow("mobile.setUpInTerminal"),
      body: translateNow("mobile.setUpConfirm", { command }),
      confirmLabel: translateNow("mobile.setUpInTerminal"),
    });
    if (!ok) return;
    runInstallInTab(translateNow("mobile.guideSummary"), command, "default");
    onClose();
  };

  const openMobileSettings = () => {
    window.dispatchEvent(new CustomEvent("app:open-settings", {
      detail: { panel: "main", anchor: SETTINGS_ANCHORS.mobile },
    }));
    onClose();
  };

  return (
    <>
      <div className="modal-backdrop how-to-start-backdrop" onMouseDown={onClose}>
        <div
          ref={modalRef}
          tabIndex={-1}
          className="settings-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={t("mobile.setupTitle")}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="settings-title-row">
            <h2>{t("mobile.setupTitle")} <UntestedTag id="mobile.setupTitle" /> <UntestedTag id="headerPins.mobileNudge" /></h2>
            <button
              type="button"
              className="dialog-close-btn"
              aria-label={t("common.close")}
              onClick={onClose}
            ><CloseIcon /></button>
          </div>
          <div className="dialog-scroll">
            <p className="settings-help">{t("mobile.setupIntro")} <UntestedTag id="mobile.setupLinks" /></p>
            <p className="settings-help">{t("mobile.setupAboutTailscale")}</p>
            <ExternalLinks links={[[TAILSCALE_ABOUT_URL, t("mobile.setupLinkAbout")]]} />
            {tmuxAvailable === false && (
              <div className="settings-link-row">
                <span className="settings-help">
                  <strong>{t("mobile.setupNoTmux")}</strong> <UntestedTag id="mobile.setupNoTmux" />
                </span>
                <button
                  type="button"
                  className="settings-btn sm"
                  onClick={() => {
                    runInstallInTab(t("settings.installTmux"), tmuxInstallCmd(), "default");
                    onClose();
                  }}
                >
                  {t("settings.installTmux")}
                </button>
              </div>
            )}

            <ol className="how-to-start-steps">
              <li className="how-to-start-step">
                <span className="how-to-start-num">1</span>
                <div>
                  <div className="how-to-start-step-title">{t("mobile.setupStep1Title")}</div>
                  <div className="settings-help">{t("mobile.setupStep1Body")}</div>
                  {tailscaleInstalled === false && (
                    <div className="settings-link-row">
                      <button
                        type="button"
                        className="settings-btn sm"
                        onClick={() => {
                          const { command, shellKind } = tailscaleInstall();
                          runInstallInTab(t("mobile.installTailscale"), command, shellKind);
                          onClose();
                        }}
                      >
                        {t("mobile.installTailscale")}
                      </button>
                      <UntestedTag id="mobile.installTailscale" />
                      <span className="settings-help">{t(tailscaleInstallNextKey())}</span>
                    </div>
                  )}
                  <ExternalLinks links={[[TAILSCALE_DOWNLOAD_URL, t("mobile.setupLinkDownload")]]} />
                </div>
              </li>
              <li className="how-to-start-step">
                <span className="how-to-start-num">2</span>
                <div>
                  <div className="how-to-start-step-title">{t("mobile.setupStep2Title")}</div>
                  <div className="settings-help">{t("mobile.setupStep2Body")}</div>
                  <ExternalLinks links={[
                    [TAILSCALE_APP_STORE_URL, t("mobile.setupLinkAppStore")],
                    [TAILSCALE_PLAY_URL, t("mobile.setupLinkPlay")],
                  ]} />
                  <div className="settings-help">{t("mobile.setupStep2Check")}</div>
                  <ExternalLinks links={[[TAILSCALE_MACHINES_URL, t("mobile.setupLinkMachines")]]} />
                </div>
              </li>
              <li className="how-to-start-step">
                <span className="how-to-start-num">3</span>
                <div>
                  <div className="how-to-start-step-title">{t("mobile.setupStep3Title")}</div>
                  <div className="settings-help">{t("mobile.setupStep3Body")}</div>
                  <code className="mobile-settings-guide-command">{command}</code>
                  <div className="settings-link-row">
                    <button type="button" className="settings-btn sm" onClick={() => void setUpInTerminal()}>
                      {t("mobile.setUpInTerminal")}
                    </button>
                    <span className="settings-help">{t("mobile.setUpInTerminalHelp")}</span>
                  </div>
                </div>
              </li>
              <li className="how-to-start-step">
                <span className="how-to-start-num">4</span>
                <div>
                  <div className="how-to-start-step-title">{t("mobile.setupStep4Title")}</div>
                  <div className="settings-help">{t("mobile.setupStep4Body")}</div>
                  <div className="settings-link-row">
                    <button type="button" className="settings-btn sm" onClick={openMobileSettings}>
                      {t("mobile.setupOpenSettings")}
                    </button>
                  </div>
                </div>
              </li>
              <li className="how-to-start-step">
                <span className="how-to-start-num">5</span>
                <div>
                  <div className="how-to-start-step-title">{t("mobile.setupStep5Title")}</div>
                  <div className="settings-help">{t("mobile.setupStep5Body")}</div>
                </div>
              </li>
              <li className="how-to-start-step">
                <span className="how-to-start-num">6</span>
                <div>
                  <div className="how-to-start-step-title">{t("mobile.setupStep6Title")}</div>
                  <div className="settings-help">{t("mobile.setupStep6Body")}</div>
                </div>
              </li>
            </ol>

            <p className="settings-help">{t("mobile.guideOutro")}</p>

            <div className="settings-link-row">
              <a href={TAILSCALE_SERVE_DOCS_URL} target="_blank" rel="noreferrer">
                {t("mobile.serveDocs")} ↗
              </a>
              <button type="button" className="how-to-start-got-it" onClick={onClose}>
                {t("common.close")}
              </button>
            </div>
          </div>
        </div>
      </div>
      {dialogs}
    </>
  );
}
