import { Fragment, useMemo, useRef, useState } from "react";
import { CloseIcon } from "../glyphs";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { finishMarkup, type MobileMarkupSummary, type TabRow } from "../api";
import { useBackLayer } from "../backStack";
import { useModalFocus } from "../modalFocus";
import { markupAttention } from "../markup/object";
import { markupFacts, markupSections, markupsOfTab, roundTab, tabStateOf, type MarkupFact, type MarkupSection } from "../markup/markupRows";
import { markupOpenOf, type MarkupOpen } from "../markup/openTarget";
import { refreshProjectMarkups, useProjectMarkups } from "../markup/projectMarkups";
import { ageLabel } from "../terminal/fileLabels";
import { AgentStatusMark } from "./AgentStatusPill";
import { ConfirmSheet, type Confirm } from "./ConfirmSheet";
import { OptionSheet } from "./OptionSheet";
import { FileGlyph } from "./ProjectFiles";

type Translate = ReturnType<typeof useT>;

const SECTION_KEYS: Record<MarkupSection, TranslationKey> = {
  needs: "mobile.markups.section.needs",
  agent: "mobile.markups.section.agent",
  drafts: "mobile.markups.section.drafts",
  sent: "mobile.markups.section.sent",
};

/** One fact of a row's status line, in words. */
export function factText(fact: MarkupFact, t: Translate): string {
  switch (fact.key) {
    case "questions": return t(fact.count === 1 ? "mobile.markups.fact.questionsOne" : "mobile.markups.fact.questions", { count: fact.count });
    case "done": return t("mobile.markups.fact.done", { count: fact.count });
    case "working": return fact.agent ? t("mobile.markups.fact.working", { agent: fact.agent }) : t("mobile.markups.fact.workingAnon");
    case "marks": return t(fact.count === 1 ? "mobile.markups.fact.marksOne" : "mobile.markups.fact.marks", { count: fact.count });
    case "unsent": return t("mobile.markups.fact.unsent", { count: fact.count });
    case "sent": return t("mobile.markups.fact.sent", { count: fact.count });
    case "ago": {
      const at = Date.parse(fact.updated);
      return Number.isFinite(at) ? ageLabel((Date.now() - at) / 1000, t) : "";
    }
    case "missing": return t("mobile.markups.fact.missing");
  }
}

/** A row's status line: at most two facts (`markupFacts`). */
function factsLine(summary: MobileMarkupSummary, tabs: readonly TabRow[], t: Translate): string {
  const state = tabStateOf(tabs);
  return markupFacts(summary, markupAttention(summary, state), tabs).map((fact) => factText(fact, t)).filter(Boolean).join(" · ");
}

/** What a markup row offers, and where its file opens on this phone. */
export type MarkupRowActions = {
  /** Opens the markup's file in Mark up. */
  onOpen: (open: MarkupOpen, summary: MobileMarkupSummary) => void;
  /** Goes to the chat of the tab its newest round went to. */
  onChat?: (tab: TabRow) => void;
};

/**
 * A markup as a card among the project screen's tabs (the **Markups** strip,
 * `docs/markup_objects_plan.md` §6.1): its file, what it needs in at most two
 * facts, the working tab's state on the tile's corner, ⋯ for its actions.
 * The card shape is `FileTabCard`'s.
 */
export function MarkupCard({ projectId, summary, tabs, onActions, onOpen }: {
  projectId: string;
  summary: MobileMarkupSummary;
  tabs: readonly TabRow[];
  onActions: () => void;
  onOpen: (open: MarkupOpen) => void;
}) {
  const t = useT();
  const open = markupOpenOf(projectId, summary);
  const tab = roundTab(summary, tabs);
  const name = summary.file?.name ?? summary.fileName;
  return <div className={`tab-card file-tab-card markup-card${open ? "" : " is-desktop-only"}`}>
    <div className="tab-card-head">
      <span className="tab-card-tile file" aria-hidden="true"><FileGlyph kind={summary.file?.kind ?? (summary.kind === "image" ? "image/png" : summary.kind === "model" ? "application/octet-stream" : summary.kind === "text" ? "text/plain" : "application/pdf")} /></span>
      <div className="card tab-card-main">
        <span>
          <span className="tab-card-title"><strong>{name}</strong>{isUntested("mobile.markup.objects") && <span className="untested">{t("mobile.newTab.untested")}</span>}</span>
          <small className="file-tab-place">{factsLine(summary, tabs, t)}</small>
        </span>
      </div>
      <button className="tab-card-icon" onClick={onActions} aria-label={t("mobile.markups.more", { name })} title={t("mobile.markups.more", { name })}><span aria-hidden="true">⋯</span></button>
    </div>
    <button className="tab-card-open" onClick={() => (open ? onOpen(open) : onActions())} aria-label={t("mobile.markups.open", { name })} />
    {tab?.agent_status && <AgentStatusMark status={tab.agent_status} />}
  </div>;
}

/**
 * A markup's actions (⋯ or a hold on its row): Open · Go to the tab's chat ·
 * Finish…, with a confirm. A markup whose file this phone may not open says
 * "Open it on the desktop" instead of Open.
 */
export function MarkupActionsSheet({ projectId, summary, tabs, actions, onClose }: {
  projectId: string;
  summary: MobileMarkupSummary;
  tabs: readonly TabRow[];
  actions: MarkupRowActions;
  onClose: () => void;
}) {
  const t = useT();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const open = markupOpenOf(projectId, summary);
  const tab = roundTab(summary, tabs);
  const name = summary.file?.name ?? summary.fileName;
  const marks = summary.unsent + summary.sent;
  if (confirm) return <ConfirmSheet confirm={confirm} busy={busy} onClose={() => setConfirm(null)} />;
  const options = [
    open
      ? { key: "open", label: t("mobile.markups.actionOpen"), current: false }
      : { key: "desktop", label: t("mobile.markups.desktopOnly"), description: t("mobile.markups.desktopOnlyNote"), current: false, disabled: true },
    ...(tab && actions.onChat ? [{ key: "chat", label: t("mobile.markups.actionChat", { tab: tab.label }), current: false }] : []),
    { key: "finish", label: t("markupObjects.finish"), description: t("markupObjects.finishHint"), current: false, danger: true, section: "end" },
  ];
  return <OptionSheet
    title={name}
    note={note ? { text: note, error: true } : undefined}
    options={options}
    waiting=""
    busy={busy}
    onPick={(key) => {
      if (key === "open" && open) { onClose(); actions.onOpen(open, summary); }
      else if (key === "chat" && tab) { onClose(); actions.onChat?.(tab); }
      else if (key === "finish") {
        setConfirm({
          title: t("markupObjects.finishTitle"),
          note: t("markupObjects.finishBody", { count: marks }),
          label: t("markupObjects.finish"),
          run: async () => {
            setBusy(true);
            try {
              await finishMarkup(projectId, summary.id);
              refreshProjectMarkups(projectId);
              onClose();
            } catch (error) {
              setNote(t("markupObjects.finishFailed", { reason: error instanceof Error ? error.message : String(error) }));
            } finally {
              setBusy(false);
            }
          },
        });
      }
    }}
    onClose={onClose}
  />;
}

/**
 * The project's open markups in one list (`docs/markup_objects_plan.md`
 * §6.1): four sections — Needs you, With an agent, Drafts, Sent — each row
 * its file and what it needs in at most two facts; a tap opens it, ⋯ its
 * actions. Read with the project's shared poll (`projectMarkups.ts`) while up.
 * The rows are `MarksSheet`'s.
 */
export function MarkupsSheet({ projectId, current, tabId, actions, onClose }: {
  projectId: string;
  /** Only the markups this agent tab works on or asks about (its chat's bar). */
  tabId?: string;
  /** The markup open now (the view's switcher): its row is checked. */
  current?: string;
  actions: MarkupRowActions;
  onClose: () => void;
}) {
  const t = useT();
  useBackLayer(onClose);
  const dialog = useRef<HTMLElement>(null);
  useModalFocus(dialog);
  const { markups, tabs, unreachable } = useProjectMarkups(projectId, true);
  const [acting, setActing] = useState<MobileMarkupSummary | null>(null);
  const sections = useMemo(() => markupSections(tabId ? markupsOfTab(markups ?? [], tabId) : markups ?? [], tabStateOf(tabs)), [markups, tabs, tabId]);
  const title = t("mobile.markups.title");
  return <><div className="sheet-backdrop" role="presentation" onClick={onClose}>
    <section ref={dialog} className="option-sheet markup-marks-sheet markups-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grip" aria-hidden="true" />
      <header>
        <button className="sheet-close" onClick={onClose} aria-label={t("common.close")}><CloseIcon size="1em" /></button>
        <h2>{title}{isUntested("mobile.markup.nav") && <span className="untested">{t("mobile.outbox.untested")}</span>}</h2>
        <span className="sheet-close" aria-hidden="true" />
      </header>
      {unreachable && <p className="sheet-note" role="status">{t("mobile.markups.unreachable")}</p>}
      {markups === null
        ? <p className="sheet-note">{unreachable ? "" : t("mobile.markups.loading")}</p>
        : sections.length === 0
          ? <p className="sheet-note">{t("mobile.markups.empty")}</p>
          : <ul className="option-list markup-marks">
            {sections.map(({ section, rows }) => <Fragment key={section}>
              <li className="option-list-group">{t(SECTION_KEYS[section])}</li>
              {rows.map((summary) => {
                const open = markupOpenOf(projectId, summary);
                const name = summary.file?.name ?? summary.fileName;
                return <li key={summary.id}>
                  <div className="markup-mark-row">
                    <button className={`markup-mark-main${open ? "" : " is-sent"}`} aria-current={summary.id === current ? "true" : undefined}
                      onClick={() => { if (summary.id === current) onClose(); else if (open) { onClose(); actions.onOpen(open, summary); } else setActing(summary); }}
                      onContextMenu={(event) => { event.preventDefault(); setActing(summary); }}>
                      <span><strong>{summary.id === current && <span aria-hidden="true">✓ </span>}{name}</strong><small>{factsLine(summary, tabs, t)}</small></span>
                    </button>
                    <button className="markup-mark-x" onClick={() => setActing(summary)}
                      aria-label={t("mobile.markups.more", { name })} title={t("mobile.markups.more", { name })}><span aria-hidden="true">⋯</span></button>
                  </div>
                </li>;
              })}
            </Fragment>)}
          </ul>}
    </section>
  </div>
    {acting && <MarkupActionsSheet projectId={projectId} summary={acting} tabs={tabs}
      actions={{ onOpen: (open, summary) => { onClose(); actions.onOpen(open, summary); }, onChat: actions.onChat && ((tab) => { onClose(); actions.onChat?.(tab); }) }}
      onClose={() => setActing(null)} />}
  </>;
}
