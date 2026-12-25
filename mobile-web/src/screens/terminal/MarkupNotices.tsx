// The markup bars over the phone's composer: the agent's question, the view
// tucked away behind the chat, and the markups this tab works on.
import { useT } from "../../../../src/lib/i18n";
import { factText } from "../../components/MarkupsSheet";
import { markupAttention } from "../../markup/object";
import { markupFacts, tabStateOf } from "../../markup/markupRows";
import { markupOpenOf } from "../../markup/openTarget";
import { type Dispatch, type SetStateAction } from "react";
import { type OutboxFile } from "../../api";
import { type TerminalViewChoice } from "../../prefs";
import { isUntested } from "../../../../src/lib/untested";
import { useAskedMarkup, useChatMarkup } from "./useChatMarkup";

export function MarkupNotices({ view, project, asked, markup, setOutboxOpen }: {
  view: TerminalViewChoice;
  project: string | undefined;
  asked: ReturnType<typeof useAskedMarkup>;
  markup: ReturnType<typeof useChatMarkup>;
  setOutboxOpen: Dispatch<SetStateAction<OutboxFile | null>>;
}) {
  const t = useT();
  const { markupAway, setMarkupAway } = asked;
  const {
    markupAsk, markupAskFile, markupAskRow, markupAskOpen, openAskedRow, openMarkup, tabMarkups,
    drawerMarkups, setMarkupsSheet,
  } = markup;
  return <>
        {view === "focus" && markupAsk && <div className="sign-in-notice markup-ask-notice" role="status">
          <span>
            {!markupAsk.file_name ? t("mobile.markup.questions.bannerAny")
              : markupAskFile || markupAskRow || markupAskOpen ? t("mobile.markup.questions.banner", { file: markupAsk.file_name })
                : t("mobile.markup.questions.bannerElsewhere", { file: markupAsk.file_name })}
            {isUntested("mobile.markup.questions") && <> · <em>{t("mobile.focus.untested")}</em></>}
          </span>
          {markupAskFile && <button className="primary" onClick={() => setOutboxOpen(markupAskFile)}>{t("mobile.markup.questions.bannerOpen")}</button>}
          {markupAskRow && <button className="primary" onClick={() => openAskedRow(markupAskRow)}>{t("mobile.markup.questions.bannerOpen")}</button>}
          {!markupAskFile && !markupAskRow && markupAskOpen && <button className="primary" onClick={() => openMarkup(markupAskOpen)}>{t("mobile.markup.questions.bannerOpen")}</button>}
        </div>}
        {markupAway !== null && <div className="sign-in-notice markup-away-notice" role="status">
          <span>
            {t("mobile.markup.awayBanner", { file: markupAway })}
            {isUntested("mobile.markup.chatLink") && <> · <em>{t("mobile.focus.untested")}</em></>}
          </span>
          <button className="primary" onClick={() => setMarkupAway(null)}>{t("mobile.markup.awayBack")}</button>
        </div>}
        {/* The same bar, no viewer tucked away: the markups this tab works on
            or asks about — one opens straight, several in their list. */}
        {markupAway === null && view === "focus" && !markupAsk && project && tabMarkups.length > 0 && (() => {
          const one = tabMarkups.length === 1 ? tabMarkups[0] : null;
          const open = one ? markupOpenOf(project, one) : null;
          const fact = one ? markupFacts(one, markupAttention(one, tabStateOf(drawerMarkups.tabs)), drawerMarkups.tabs)[0] : undefined;
          return <div className="sign-in-notice markup-away-notice markup-tab-bar" role="status">
            <span>
              {one
                ? `✎ ${one.file?.name ?? one.fileName}${fact ? ` · ${factText(fact, t)}` : ""}`
                : t("mobile.markups.tabBar", { count: tabMarkups.length })}
              {isUntested("mobile.markup.nav") && <> · <em>{t("mobile.focus.untested")}</em></>}
            </span>
            <button className="primary" onClick={() => (open ? openMarkup(open) : setMarkupsSheet("tab"))}>{t(open ? "mobile.markups.actionOpen" : "mobile.markups.tabBarShow")}</button>
          </div>;
        })()}
  </>;
}
