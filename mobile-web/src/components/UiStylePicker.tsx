// The phone's interface (Classic / Lantern) and Lantern's Calm motion, from
// the start page's "This device" sheet, beside the theme: following the
// desktop is where an untouched phone starts.

import { useState } from "react";
import type { TranslationKey } from "../../../src/lib/i18n";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { PHONE_UI_STYLES, readDesktopUiStyle, readLanternCalm, setLanternCalm, setPhoneUiStyle, type DesktopUiStyle, type PhoneUiStyle } from "../uiStyle";
import { OptionSheet, type SheetOption } from "./OptionSheet";

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

const STYLE_NAME: Record<DesktopUiStyle, TranslationKey> = {
  classic: "settings.uiStyle.classic",
  lantern: "settings.uiStyle.lantern",
};

/** What the row says it is set to. Following the desktop names the interface
 * that turned out to be, as the theme row does. */
export function uiStyleSummary(choice: PhoneUiStyle, calm: boolean, t: Translate): string {
  const style = choice === "desktop" ? `${t("mobile.theme.desktop")} · ${t(STYLE_NAME[readDesktopUiStyle()])}` : t(STYLE_NAME[choice]);
  return calm ? `${style} · ${t("mobile.uiStyle.motionCalm")}` : style;
}

export function UiStyleRow({ choice, calm, open, expanded }: { choice: PhoneUiStyle; calm: boolean; open: () => void; expanded: boolean }) {
  const t = useT();
  return <li><button aria-haspopup="dialog" aria-expanded={expanded} onClick={open}>
    <span><strong>{t("mobile.uiStyle.title")}{isUntested("lantern.phone.interface") && <span className="untested">{t("mobile.newTab.untested")}</span>}</strong><small>{uiStyleSummary(choice, calm, t)}</small></span>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
  </button></li>;
}

/** Two groups picked one after the other, so the sheet stays open (the
 * read-aloud sheet's shape). */
export function UiStyleSheet({ chosen, onChange, onClose }: {
  chosen: PhoneUiStyle;
  onChange: (choice: PhoneUiStyle, calm: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [choice, setChoice] = useState(chosen);
  const [calm, setCalm] = useState(readLanternCalm);
  const styles = t("mobile.uiStyle.group");
  const motion = t("mobile.uiStyle.motionGroup");
  const options: SheetOption[] = [
    ...PHONE_UI_STYLES.map((style) => ({
      key: `style:${style}`,
      label: style === "desktop" ? t("mobile.theme.desktop") : t(STYLE_NAME[style]),
      description: style === "desktop" ? t(STYLE_NAME[readDesktopUiStyle()]) : undefined,
      group: styles,
      current: style === choice,
    })),
    { key: "calm:off", label: t("mobile.uiStyle.motionFull"), group: motion, current: !calm },
    { key: "calm:on", label: t("mobile.uiStyle.motionCalm"), description: t("mobile.uiStyle.motionCalmHint"), group: motion, current: calm },
  ];
  return <OptionSheet
    title={t("mobile.uiStyle.title")}
    note={{ text: t("mobile.uiStyle.hint") }}
    options={options}
    waiting=""
    busy={false}
    onPick={(key) => {
      const [kind, value] = key.split(":");
      let nextChoice = choice;
      let nextCalm = calm;
      if (kind === "style") {
        nextChoice = value as PhoneUiStyle;
        setPhoneUiStyle(nextChoice);
        setChoice(nextChoice);
      } else {
        nextCalm = value === "on";
        setLanternCalm(nextCalm);
        setCalm(nextCalm);
      }
      onChange(nextChoice, nextCalm);
    }}
    onClose={onClose}
  />;
}
