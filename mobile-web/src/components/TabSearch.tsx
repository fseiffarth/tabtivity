import { useEffect, useState } from "react";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { searchTabs, type TabHit } from "../api";

/** How long typing rests before the search goes out. */
const DEBOUNCE_MS = 200;

/** The tabs `query` finds by name or session id, in one project or in all;
 * `null` until the first answer. The last hits stay up while the next search
 * is out. A search that fails (an older desktop has no such route) finds
 * nothing: the files or projects beside it say what is wrong. */
export function useTabSearch(query: string, projectId?: string): TabHit[] | null {
  const [hits, setHits] = useState<TabHit[] | null>(null);
  const words = query.trim();
  useEffect(() => {
    if (!words) { setHits(null); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchTabs(words, projectId, controller.signal).then(
        (next) => { if (!controller.signal.aborted) setHits(next); },
        () => { if (!controller.signal.aborted) setHits([]); },
      );
    }, DEBOUNCE_MS);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [words, projectId]);
  return words ? hits : null;
}

/** The found tabs under their own heading; nothing while there are none. */
export function TabHits({ hits, showProject = false, onOpen }: {
  hits: TabHit[] | null;
  /** Name each tab's project (a search across all of them). */
  showProject?: boolean;
  onOpen: (hit: TabHit) => void;
}) {
  const t = useT();
  if (!hits?.length) return null;
  return <section className="tab-hits" aria-label={t("mobile.search.tabs")}>
    <h3>{t("mobile.search.tabs")}{isUntested("mobile.search.tabs") && <> <span className="untested">{t("mobile.newTab.untested")}</span></>}</h3>
    {hits.map((hit) => {
      const about = [showProject ? hit.project_label : "", hit.agent_label ?? "", hit.matched === "session" ? t("mobile.search.bySession") : ""].filter(Boolean).join(" · ");
      return <button key={hit.id} onClick={() => onOpen(hit)}><strong>{hit.label}</strong>{about && <small>{about}</small>}</button>;
    })}
  </section>;
}

/** One project's found tabs, for a search box that stands elsewhere. */
export function ProjectTabHits({ query, projectId, onOpen }: { query: string; projectId: string; onOpen: (hit: TabHit) => void }) {
  return <TabHits hits={useTabSearch(query, projectId)} onOpen={onOpen} />;
}

/** The project's search while it has no files to look through: a box for its
 * tabs alone. */
export function TabSearchBox({ projectId, onOpen }: { projectId: string; onOpen: (hit: TabHit) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const hits = useTabSearch(query, projectId);
  return <>
    <input className="files-search" type="search" value={query} maxLength={80} enterKeyHint="search" autoFocus
      placeholder={t("mobile.search.tabsPlaceholder")} aria-label={t("mobile.search.tabsPlaceholder")} onChange={(event) => setQuery(event.target.value)} />
    <TabHits hits={hits} onOpen={onOpen} />
    {hits?.length === 0 && <p className="sheet-note">{t("mobile.search.noTabs")}</p>}
  </>;
}
