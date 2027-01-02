import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { chatMoment, chatTime } from "../../../mobile-web/src/terminal/chatTimes";
import { useT, type TranslationKey } from "../../lib/i18n";
import { relativePathWithin } from "../../lib/paths";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { UntestedTag } from "../common/UntestedTag";
import { ArrowRightIcon } from "../common/icons/Icon";
import { readerEvents, type EventKind, type EventSource, type ReaderEvent } from "./readerEvents";

const labels: Record<EventKind, TranslationKey> = {
  prompt: "terminal.reader.events.prompt",
  created: "terminal.reader.overviewCreated",
  changed: "terminal.reader.overviewChanged",
  read: "terminal.reader.overviewRead",
  mentioned: "terminal.reader.overviewMentioned",
  attached: "terminal.reader.events.attached",
  sent: "terminal.reader.events.sent",
  link: "terminal.reader.events.link",
};

type Anchor = { element: HTMLElement; events: ReaderEvent[] };
interface Marker {
  y: number;
  anchors: Anchor[];
}

// Reserve a whole hit area for a single tick. Nearby messages share a
// button, keeping every event reachable even with hundreds of turns.
const HIT = 18;

// A prompt can be pages long; a tick's tooltip only has to tell it apart.
const TITLE_CHARS = 120;

function measureMarkers(list: HTMLElement, events: Map<string, ReaderEvent[]>): Marker[] {
  const height = list.clientHeight;
  if (!height || !list.scrollHeight) return [];
  const top = list.getBoundingClientRect().top - list.scrollTop;
  const scale = height / list.scrollHeight;
  const markers: Marker[] = [];
  for (const element of list.querySelectorAll<HTMLElement>("[data-event-turn], [data-work-block]")) {
    const rows = events.get(element.dataset.eventTurn ?? element.dataset.workBlock ?? "");
    if (!rows) continue;
    const rect = element.getBoundingClientRect();
    const position = (rect.top - top + Math.min(rect.height / 2, 20)) * scale;
    const y = Math.max(HIT / 2, Math.min(height - HIT / 2, position));
    const previous = markers[markers.length - 1];
    const anchor = { element, events: rows };
    if (previous && y - previous.y < HIT) previous.anchors.push(anchor);
    else markers.push({ y, anchors: [anchor] });
  }
  return markers;
}

interface Props extends EventSource {
  listRef: RefObject<HTMLElement | null>;
  use24h: boolean;
  onFile: (file: FileEntry) => void;
  onDiff?: (path: string) => void;
  onLink?: (url: string) => void;
}

export function ReaderEventRail({ listRef, turns, blocks, links, inbox, projectDir, tabDir, use24h, onFile, onDiff, onLink }: Props) {
  const t = useT();
  const events = useMemo(() => readerEvents({ turns, blocks, links, inbox, projectDir, tabDir }),
    [turns, blocks, links, inbox, projectDir, tabDir]);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [picked, setPicked] = useState<{ button: HTMLButtonElement; anchor: HTMLElement; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !events.size) {
      setMarkers([]);
      setPicked(null);
      return;
    }
    const measure = () => setMarkers(measureMarkers(list, events));
    measure();
    // A work card can fold or a picture arrive even in a chat that still
    // fits the pane. Observe the content as well as the viewport.
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    if (list.firstElementChild) observer.observe(list.firstElementChild);
    for (const card of list.querySelectorAll("[data-work-block]")) observer.observe(card);
    return () => observer.disconnect();
  }, [listRef, events]);
  if (!events.size) return null;

  const name = (row: ReaderEvent) => row.kind === "prompt" ? row.label
    : row.url ?? (relativePathWithin(tabDir, row.label) || row.label);
  const brief = (text: string) => text.length > TITLE_CHARS ? text.slice(0, TITLE_CHARS).trimEnd() + "…" : text;
  const active = picked && markers.find((marker) => marker.anchors.some(({ element }) => element === picked.anchor));
  const close = () => {
    setPicked(null);
    picked?.button.focus({ preventScroll: true });
  };
  return <>
    <div className="reader-event-rail" role="group" aria-label={t("terminal.reader.events.title")}>
      {markers.map((marker) => {
        const rows = marker.anchors.flatMap(({ events }) => events);
        const kinds = [...new Set(rows.map(({ kind }) => kind))];
        const title = rows.slice(0, 5).map((row) => t(labels[row.kind]) + " · " + brief(name(row))).join("\n") + (rows.length > 5 ? "\n…" : "");
        const first = marker.anchors[0].element;
        return <button type="button" key={first.dataset.eventTurn ?? first.dataset.workBlock} style={{ top: marker.y, height: HIT }}
          title={title} aria-label={title} aria-expanded={active === marker}
          onClick={({ currentTarget: button }) => {
            const rect = button.getBoundingClientRect();
            setPicked({ button, anchor: first, x: Math.max(8, rect.left - 368), y: rect.top - 10 });
          }}>
          {kinds.map((kind) => <i key={kind} data-event-kind={kind} />)}
        </button>;
      })}
    </div>
    {picked && active && <ContextMenuPortal x={picked.x} y={picked.y} onClose={close} className="context-menu reader-event-menu">
      <div className="tab-new-menu-group-label">{t("terminal.reader.events.title")} <UntestedTag id="terminal.reader.events" /></div>
      <div className="menu-scroll-region">
        {active.anchors.map(({ element, events: rows }, index) => {
          const jump = () => {
            close();
            element.scrollIntoView({ block: element.offsetHeight > (listRef.current?.clientHeight ?? 0) ? "start" : "center" });
          };
          return <div key={index} className="reader-event-section">
            {rows.map((row, at) => {
              const { kind, file, url, diff, stamp } = row;
              const moment = chatMoment(stamp);
              const label = name(row);
              const open = file ? () => onFile(file) : url && onLink ? () => onLink(url) : undefined;
              return <div key={at} className="reader-event-row">
                <button type="button" autoFocus={!index && !at} onClick={jump} title={t("terminal.reader.events.jump")}>
                  <small><i data-event-kind={kind} />{t(labels[kind])}{moment && <time>{chatTime(moment, use24h)}</time>}</small>
                  <span title={row.label}>{label}</span>
                </button>
                {diff && onDiff && <button type="button" onClick={() => { close(); onDiff(diff); }}>{t("terminal.reader.work.diff")}</button>}
                {open && <button type="button" aria-label={t("terminal.reader.events.open", { name: label })} title={t("terminal.reader.events.open", { name: label })}
                  onClick={() => { close(); open(); }}><ArrowRightIcon size={15} /></button>}
              </div>;
            })}
          </div>;
        })}
      </div>
    </ContextMenuPortal>}
  </>;
}
