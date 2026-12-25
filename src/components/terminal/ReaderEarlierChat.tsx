import { useState, type MutableRefObject } from "react";
import { useT } from "../../lib/i18n";
import type { ReaderLive } from "../../lib/agents/readerLive";
import type { TabEntry } from "../../stores/tabs";
import { chatWhen, resumeChatWithToast } from "./TerminalReaderChats";
import { chatPosition, stepChat, useReaderChatsStore, type BrowsedChat } from "../../lib/agents/agentChats";
import { UntestedTag } from "../common/UntestedTag";

/** The earlier chat shown in place of the session's (`lib/agents/agentChats`):
 * its place in the menu's list, the way back and the resume. */
export function useReaderEarlierChat({ ptyId, scope, tab, cwd, browsed, live, restoreScroll }: {
  ptyId: string;
  scope: string;
  tab: TabEntry | undefined;
  cwd: string | undefined;
  browsed: BrowsedChat | undefined;
  live: ReaderLive;
  restoreScroll: MutableRefObject<number | null>;
}) {
  const t = useT();
  /** Where the earlier chat shown stands among the menu's, and the ways
   * along them, back to the session and onto it in the tab. */
  const chatAt = browsed ? chatPosition(browsed) : { index: -1, count: 0 };
  const chatBack = () => useReaderChatsStore.getState().back(ptyId);
  const chatStep = (delta: number) => {
    const next = browsed && stepChat(browsed, delta);
    if (!browsed || !next) return;
    restoreScroll.current = null;
    useReaderChatsStore.getState().browse(ptyId, next, browsed.list);
  };
  const [resumingChat, setResumingChat] = useState(false);
  const resumeChat = () => {
    if (!browsed || !tab || resumingChat || live.working) return;
    setResumingChat(true);
    void resumeChatWithToast(scope, tab, cwd, browsed.chat, t).finally(() => setResumingChat(false));
  };
  const resumeLabel = t(live.working ? "terminal.chats.resumeBusy" : "terminal.chats.resumeHint");
  return { chatAt, chatBack, chatStep, resumingChat, resumeChat, resumeLabel };
}

type EarlierChat = ReturnType<typeof useReaderEarlierChat>;

/** The bar over it: when it was, the chats beside it, Back and Resume. */
export function ReaderEarlierChatBar({ browsed, chat, live, use24h }: {
  browsed: BrowsedChat;
  chat: EarlierChat;
  live: ReaderLive;
  use24h: boolean;
}) {
  const t = useT();
  const { chatAt, chatBack, chatStep, resumingChat, resumeChat, resumeLabel } = chat;
  return (
    <nav className="terminal-reader-subagent-bar terminal-reader-chat-bar" aria-label={t("terminal.chats.earlier")}>
      <button type="button" className="terminal-reader-subagent-nav" onClick={chatBack} aria-label={t("terminal.chats.back")} title={`${t("terminal.chats.back")} (Esc)`}>‹</button>
      <div className="terminal-reader-subagent-title">
        <small>
          {t("terminal.chats.earlierWhen", { when: chatWhen(browsed.chat.updated, use24h, t("mobile.transcript.yesterday")) })}
          {" "}<UntestedTag id="terminal.reader.chats" />
        </small>
        <strong title={browsed.chat.title}>{browsed.chat.title}</strong>
      </div>
      {chatAt.count > 1 && chatAt.index >= 0 && (
        <div className="terminal-reader-subagent-steps">
          <button type="button" className="terminal-reader-subagent-nav" disabled={chatAt.index <= 0} onClick={() => chatStep(-1)} aria-label={t("terminal.chats.newer")} title={t("terminal.chats.newer")}>‹</button>
          <span>{t("mobile.subagent.position", { index: chatAt.index + 1, count: chatAt.count })}</span>
          <button type="button" className="terminal-reader-subagent-nav" disabled={chatAt.index >= chatAt.count - 1} onClick={() => chatStep(1)} aria-label={t("terminal.chats.older")} title={t("terminal.chats.older")}>›</button>
        </div>
      )}
      <button type="button" className="terminal-reader-chat-resume" disabled={!!live.working || resumingChat} onClick={resumeChat} title={resumeLabel}>
        {t("terminal.chats.resume")}
      </button>
    </nav>
  );
}

/** Where the composer stands: the chat is read-only here. */
export function ReaderEarlierChatFoot({ chat, live }: { chat: EarlierChat; live: ReaderLive }) {
  const t = useT();
  const { chatBack, resumingChat, resumeChat, resumeLabel } = chat;
  return (
    <div className="terminal-reader-chat-foot" role="note">
      <span>{t("terminal.chats.readOnly")}</span>
      <button type="button" className="terminal-reader-earlier" onClick={chatBack}>{t("terminal.chats.back")}</button>
      <button type="button" className="terminal-reader-chat-resume" disabled={!!live.working || resumingChat} onClick={resumeChat} title={resumeLabel}>
        {t("terminal.chats.resumeHere")}
      </button>
    </div>
  );
}
