import { useEffect, useState } from "react";
import { LANGUAGES, useI18nStore, useT, type Language } from "../../../lib/i18n";
import { useSettingsStore } from "../../../stores/settings";
import { THEMES } from "../../../types";
import { ErrorNote } from "../../common/ErrorNote";
import { CheckIcon } from "../../common/icons/Icon";
import { UntestedTag } from "../../common/UntestedTag";
import { pickLanguage, preselectLanguage } from "./introLanguage";

/**
 * Intro page 1: the language (one card each, in its own tongue) and the theme.
 * Both are the Settings dialog's own settings and apply at once, so the app
 * behind the wizard is the preview. A fresh install starts on the computer's
 * language (`preselectLanguage`).
 */
export function LanguagePage({ firstRun }: { firstRun: boolean }) {
  const t = useT();
  const lang = useI18nStore((s) => s.lang);
  const loaded = useSettingsStore((s) => s.loaded);
  const theme = useSettingsStore((s) => s.settings?.color_scheme) ?? "light_lavender";
  const setTheme = useSettingsStore((s) => s.setTheme);
  /** The language taken from the computer, until the user picks one. */
  const [detected, setDetected] = useState<Language | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!firstRun || !loaded) return;
    let live = true;
    preselectLanguage()
      .then((found) => {
        if (live) setDetected(found);
      })
      .catch((err: unknown) => {
        if (live) setError(String(err));
      });
    return () => {
      live = false;
    };
  }, [firstRun, loaded]);

  const save = (write: Promise<void>) => {
    setError(null);
    write.catch((err: unknown) => setError(String(err)));
  };

  return (
    <>
      <p className="settings-help">
        {t("intro.language.lead")} <UntestedTag id="desktop.intro.language" />
      </p>
      {error && <ErrorNote className="project-dialog-error" error={error} role="alert" />}
      <h3 className="project-form-heading">{t("settings.language")}</h3>
      <div className="intro-goal-grid" role="group" aria-label={t("settings.language")}>
        {LANGUAGES.map((l) => (
          <button
            key={l.value}
            type="button"
            className="settings-card intro-goal-card"
            aria-pressed={l.value === lang}
            onClick={() => {
              setDetected(null);
              save(pickLanguage(l.value));
            }}
          >
            <span className="intro-goal-text">
              <span className="how-to-start-step-title" lang={l.value}>{l.label}</span>
            </span>
            <span className="intro-goal-check" aria-hidden="true">
              {l.value === lang ? <CheckIcon /> : ""}
            </span>
          </button>
        ))}
      </div>
      {detected === lang && <p className="settings-help">{t("intro.language.detected")}</p>}
      <h3 className="project-form-heading">{t("settings.theme")}</h3>
      <div className="intro-choice-row" role="group" aria-label={t("settings.theme")}>
        {THEMES.map((th) => (
          <button
            key={th.value}
            type="button"
            className="settings-btn"
            aria-pressed={th.value === theme}
            onClick={() => save(setTheme(th.value))}
          >
            {t(th.labelKey)}
          </button>
        ))}
      </div>
      <p className="settings-help">{t("intro.language.more", { layout: t("settings.layout") })}</p>
    </>
  );
}
