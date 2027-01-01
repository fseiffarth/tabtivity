// The file viewers over (or beside) the phone's chat: the gallery and a file
// the agent sent, one the reader sent, the file a markup is on, and the
// project's library.
import { OutboxGallery } from "../../components/OutboxGallery";
import { OutboxViewer } from "../../components/OutboxViewer";
import { ProjectFiles } from "../../components/ProjectFiles";
import { MarkupsSheet } from "../../components/MarkupsSheet";
import { needsYouCount } from "../../markup/markupRows";
import { type Dispatch, type SetStateAction } from "react";
import { type OutboxFile, type TabRow } from "../../api";
import { BackNest } from "../../backStack";
import { useOutboxViewers } from "./useOutbox";
import { useProjectPane } from "./useProjectPane";
import { useAskedMarkup, useChatMarkup, useMarkupFor } from "./useChatMarkup";

/** The files of the chat itself. */
export function ChatViewers({
  tab, gallery, setGallery, outboxOpen, setOutboxOpen, inboxOpen, setInboxOpen, outboxScope, tabOutbox,
  outboxPictures, viewers, filePaned, filePaneable, asked, markup, markupFor,
}: {
  tab: TabRow;
  gallery: boolean;
  setGallery: Dispatch<SetStateAction<boolean>>;
  outboxOpen: OutboxFile | null;
  setOutboxOpen: Dispatch<SetStateAction<OutboxFile | null>>;
  inboxOpen: OutboxFile | null;
  setInboxOpen: Dispatch<SetStateAction<OutboxFile | null>>;
  outboxScope: { tab: string };
  tabOutbox: OutboxFile[];
  outboxPictures: OutboxFile[];
  viewers: ReturnType<typeof useOutboxViewers>;
  filePaned: boolean;
  /** A file has the pane to stand in, at full screen too. */
  filePaneable: boolean;
  asked: ReturnType<typeof useAskedMarkup>;
  markup: ReturnType<typeof useChatMarkup>;
  markupFor: ReturnType<typeof useMarkupFor>;
}) {
  const { openOutbox, inboxScope, removeOutbox, removeAllOutbox } = viewers;
  const { askedFile, setAskedFile, markupAway } = asked;
  const { markupNewTab, askedScope, openMarkup, refreshAskedFile } = markup;
  return <>
    {/* The viewer covers the phone; the gallery stays chosen behind it, so
        closing the file lands back on the grid. */}
    {gallery && (!outboxOpen || markupAway !== null) && <OutboxGallery scope={outboxScope} files={tabOutbox} tabOnly onOpen={openOutbox} onDetails={setOutboxOpen} onDelete={removeOutbox} onDeleteAll={removeAllOutbox} onClose={() => setGallery(false)} />}
    {/* A markup view's Chat tucks its viewer away (`markupAway`) without
        unmounting it; the host is always there, so the switch never remounts. */}
    {/* In a landscape agent chat these viewers stand in the pane (`paned`,
        `pane-file`: the stylesheet places them in its column). */}
    {outboxOpen && <div className={markupAway === null ? "markup-host pane-file" : "markup-host away pane-file"}><BackNest off={markupAway !== null}>
      <OutboxViewer key={`${tab.id}/${outboxOpen.name}`} scope={outboxScope} file={outboxOpen} pictures={outboxPictures} onStep={setOutboxOpen} onClose={() => setOutboxOpen(null)} markup={markupFor}
        newTab={markupNewTab} paned={filePaned} paneable={filePaneable} />
    </BackNest></div>}
    {/* What the reader sent is only looked at: no Mark up, no stepping. */}
    {inboxOpen && (!outboxOpen || markupAway !== null) && <div className="pane-file"><OutboxViewer key={`${tab.id}/inbox/${inboxOpen.name}`} scope={inboxScope} file={inboxOpen} onClose={() => setInboxOpen(null)} paned={filePaned} paneable={filePaneable} /></div>}
    {askedFile && (askedFile.scope ?? askedScope) && <div className={markupAway === null ? "markup-host pane-file" : "markup-host away pane-file"}><BackNest off={markupAway !== null}>
      <OutboxViewer key={`asked/${askedFile.file.ref ?? askedFile.file.name}`} scope={(askedFile.scope ?? askedScope)!} file={askedFile.file} onClose={() => setAskedFile(null)} startMarking={askedFile.marking} paned={filePaned} paneable={filePaneable}
        onSwitch={openMarkup}
        markup={markupFor && { ...markupFor, place: askedFile.place, folder: askedFile.folder, refresh: refreshAskedFile }} />
    </BackNest></div>}
  </>;
}

/** The project's files, and the list of its markups. */
export function ProjectFilesLayer({ tab, project, pane, asked, markup, markupFor }: {
  tab: TabRow;
  project: string | undefined;
  pane: ReturnType<typeof useProjectPane>;
  asked: ReturnType<typeof useAskedMarkup>;
  markup: ReturnType<typeof useChatMarkup>;
  markupFor: ReturnType<typeof useMarkupFor>;
}) {
  const { splitTier, filesOpen, filesLabel, filesSides, closeFiles } = pane;
  const { markupAway } = asked;
  const { markupNewTab, drawerMarkups, markupsSheet, setMarkupsSheet, openMarkup } = markup;
  return <>
    {filesOpen && project && filesLabel !== null && <div className={markupAway === null ? "markup-host" : "markup-host away"}><BackNest off={markupAway !== null}>
      <ProjectFiles key={project} projectId={project} label={filesLabel} onClose={closeFiles} docked={splitTier} here={filesSides.here} host={filesSides.host} hostLabel={filesSides.hostLabel}
        markup={markupFor && { tabId: markupFor.tabId, onSend: markupFor.onSend, agent: markupFor.agent, model: markupFor.model, pickModel: markupFor.pickModel, toChat: markupFor.toChat, dialog: markupFor.dialog }} showTab={markupNewTab?.show}
        markups={drawerMarkups.markups?.length ? { count: drawerMarkups.markups.length, waiting: needsYouCount(drawerMarkups.markups), open: () => { closeFiles(); setMarkupsSheet("all"); } } : undefined} />
    </BackNest></div>}
    {markupsSheet && project && <MarkupsSheet projectId={project} tabId={markupsSheet === "tab" ? tab.id : undefined} onClose={() => setMarkupsSheet(null)}
      actions={{ onOpen: openMarkup }} />}
  </>;
}
