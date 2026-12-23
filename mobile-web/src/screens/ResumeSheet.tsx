import { useEffect, useMemo, useRef, useState } from "react";
import { OptionSheet, type SheetOption } from "../components/OptionSheet";
import { ApiError, getTabChats, resumeTabChat, type EarlierChat, type TabRow } from "../api";
import { chatDayLabel, chatTime } from "../terminal/chatTimes";
import { resumeRefusal, type ResumeRefusal } from "../terminal/resumeChats";
import { chatHasWords } from "../../../shared/resumeCommand";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";

/** What the sheet says for each refusal (`resumeRefusal`). */
const REFUSED: Record<ResumeRefusal, TranslationKey> = {
  offline: "mobile.resume.offline",
  remote: "terminal.chats.resumeRemote",
  unsupported: "mobile.resume.unsupported",
  busy: "terminal.chats.resumeBusy",
  gone: "terminal.chats.resumeGone",
  current: "terminal.chats.slashCurrent",
  notReady: "terminal.chats.resumeNotReady",
  notShared: "mobile.failure.projectNotShared",
  failed: "mobile.resume.failed",
};

/** Refusals that leave no list to pick from: the sheet offers the CLI's own
 * command instead. */
const NO_LIST: ReadonlySet<ResumeRefusal> = new Set(["offline", "remote", "unsupported"]);

const codeOf = (error: unknown) => error instanceof ApiError ? error.code : "";

/**
 * The phone Chat's `/resume`: the earlier conversations the tab's CLI keeps
 * for its folder, newest first, as the desktop Reader's Resume menu lists
 * them (`getTabChats`, opaque ids only) — each by its first prompt, with its
 * last and when under it. The filter narrows the rows read so far; older
 * chats come a page at a time. A tap resumes that chat in the tab
 * (`resumeTabChat`): Claude gets it typed, the others are relaunched onto it.
 * Disabled while the agent works, as on the desktop.
 *
 * A `/resume <words>` asks the desktop to resolve the words first: one chat
 * resumes at once; several, or none, open the list filtered by them.
 */
export function ResumeSheet({ tab, agentLabel, query, line, busy, onResumed, onSendToCli, onClose }: {
  tab: TabRow;
  agentLabel: string;
  /** The words after the command; empty for a bare `/resume`. */
  query: string;
  /** The command as typed, for the "send it to the CLI" row. */
  line: string;
  /** The agent is at work or asking (the Chat's own reading). */
  busy: boolean;
  /** The tab went onto another chat: the Chat reads it afresh. */
  onResumed: () => void;
  /** Hand the typed command to the CLI after all; false when it did not go. */
  onSendToCli: (line: string) => boolean;
  onClose: () => void;
}) {
  const t = useT();
  const [chats, setChats] = useState<EarlierChat[] | null>(null);
  const [next, setNext] = useState<number | undefined>();
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState(query);
  const [refused, setRefused] = useState<ResumeRefusal | null>(null);
  /** The words named no chat read: said over the list. */
  const [noMatch, setNoMatch] = useState(false);
  const [resuming, setResuming] = useState("");
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const load = (offset: number) => {
    setLoading(true);
    getTabChats(tab.id, offset).then((page) => {
      if (!live.current) return;
      setLoading(false);
      if (!page.supported) {
        setRefused("unsupported");
        setChats([]);
        return;
      }
      setNext(page.next);
      setChats((shown) => offset === 0 ? page.chats : [...(shown ?? []), ...page.chats]);
    }, (error) => {
      if (!live.current) return;
      setLoading(false);
      setRefused(resumeRefusal(codeOf(error)));
      setChats((shown) => shown ?? []);
    });
  };

  const resumed = () => {
    onResumed();
    onClose();
  };

  // Words first go to the desktop to resolve (ids and prefixes are only
  // known there); a bare command, or words that name no single chat, list.
  useEffect(() => {
    if (!query || busy) {
      load(0);
      return;
    }
    setResuming("query");
    resumeTabChat(tab.id, { query }).then(() => {
      if (live.current) resumed();
    }, (error) => {
      if (!live.current) return;
      setResuming("");
      const code = codeOf(error);
      if (code === "chat_not_found") setNoMatch(true);
      else if (code !== "chat_ambiguous") setRefused(resumeRefusal(code));
      if (!NO_LIST.has(resumeRefusal(code))) load(0);
      else setChats([]);
    });
    // The sheet opens once per command: what it was opened with is what it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (id: string) => {
    const chat = chats?.find((row) => row.id === id);
    if (!chat || chat.current || busy || resuming) return;
    setRefused(null);
    setNoMatch(false);
    setResuming(id);
    resumeTabChat(tab.id, { chat: id }).then(() => {
      if (live.current) resumed();
    }, (error) => {
      if (!live.current) return;
      setResuming("");
      setRefused(resumeRefusal(codeOf(error)));
    });
  };

  const shown = useMemo(() => {
    const words = filter.trim().toLowerCase().split(/\s+/u).filter(Boolean);
    return words.length === 0 ? chats ?? [] : (chats ?? []).filter((chat) => chatHasWords(chat, words));
  }, [chats, filter]);

  const now = new Date();
  const dayLabels = { today: t("mobile.transcript.today"), yesterday: t("mobile.transcript.yesterday") };
  const when = (chat: EarlierChat) => {
    const moment = new Date(chat.updated);
    return chat.updated > 0 && !Number.isNaN(moment.getTime()) ? `${chatDayLabel(moment, now, dayLabels)} ${chatTime(moment)}` : "";
  };
  const options: SheetOption[] = shown.map((chat) => ({
    key: chat.id,
    label: chat.title,
    description: [chat.last, when(chat)].filter(Boolean).join(" · ") || undefined,
    current: chat.current,
    pending: resuming === chat.id,
    disabled: chat.current || busy,
  }));

  const note = refused
    ? { text: t(REFUSED[refused]), error: true }
    : busy
      ? { text: t("terminal.chats.resumeBusy") }
      : noMatch
        ? { text: t("terminal.chats.slashNoMatch", { words: query }) }
        : undefined;
  const waiting = resuming === "query"
    ? t("mobile.resume.finding", { words: query })
    : chats === null || loading
      ? t("terminal.chats.loading")
      : refused && NO_LIST.has(refused)
        ? ""
        : chats.length === 0
          ? t("terminal.chats.empty")
          : t("terminal.chats.noMatch");
  const untested = isUntested("mobile.resume.title");

  return <OptionSheet
    title={t("mobile.resume.title")}
    subtitle={<>{agentLabel}{untested && <> · {t("mobile.focus.untested")}</>}</>}
    note={note}
    options={options}
    waiting={waiting}
    busy={resuming !== ""}
    onPick={pick}
    onClose={() => { if (!resuming) onClose(); }}
    footer={<>
      {next !== undefined && !(refused && NO_LIST.has(refused)) && <button type="button" className="todo-filter-reset" disabled={loading} onClick={() => load(next)}>{t("terminal.chats.more")}</button>}
      {refused && NO_LIST.has(refused) && <button type="button" className="todo-filter-reset" onClick={() => { if (onSendToCli(line)) onClose(); }}>{t("mobile.resume.sendToCli", { command: line, agent: agentLabel })}</button>}
    </>}
  >
    {!(refused && NO_LIST.has(refused)) && resuming !== "query" && <input
      className="files-search"
      type="search"
      value={filter}
      enterKeyHint="search"
      placeholder={t("terminal.chats.filter")}
      aria-label={t("terminal.chats.filter")}
      onChange={(event) => setFilter(event.target.value)}
    />}
  </OptionSheet>;
}
