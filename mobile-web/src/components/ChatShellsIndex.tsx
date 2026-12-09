import { Fragment, useMemo, useState } from "react";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import type { RunningShell } from "../api";
import { CopyCodeButton } from "./CodeCopy";
import { chatMoment, chatTime } from "../terminal/chatTimes";
import { shellGroupsOf, shellRowsOf, type ShellRow } from "../terminal/shellGroups";

/** The conversation's shell history, newest first (`shellsRun` reversed). */
export function shellHistory(ran: readonly RunningShell[] | undefined): RunningShell[] {
  return ran?.length ? [...ran].reverse() : [];
}

/**
 * The chat index's Commands strip: every shell command the conversation ran,
 * running or done — the desktop Reader's Data tab list, on the phone. The
 * commands are the sidecar's masked copies (`services::mobile_control::
 * shell_mask`: project-relative, other host paths cut to their leaf, secrets
 * hidden). Nothing here runs one.
 */
export function ChatShellsIndex({ shells, open, onToggle }: {
  /** Newest first (`shellHistory`). */
  shells: readonly RunningShell[];
  open: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  return <nav className={open ? "open" : undefined} aria-label={t("terminal.readerFiles.shellsList")}>
    <button type="button" className="subagent-index-toggle" aria-expanded={open} aria-controls="mobile-chat-shells" onClick={onToggle}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 7 5 5-5 5M12 17h7" /></svg>
      <span>{t("terminal.readerFiles.shellsHeading", { count: shells.length })}{isUntested("mobile.chat.shellsIndex") && <em> · {t("mobile.focus.untested")}</em>}</span>
      <svg className={open ? "expanded" : ""} viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </button>
    {open && <ChatShellRows id="mobile-chat-shells" shells={shells} />}
  </nav>;
}

/** The commands as rows, grouped by the program they run as the desktop's
 * Data tab groups them: a program run more than once is one folded row that
 * a tap opens. A tap on a command shows it whole. The chat index strip's open
 * list and the landscape iPad's session overview (`ChatOverview`). */
export function ChatShellRows({ id, shells }: {
  id?: string;
  /** Newest first. */
  shells: readonly RunningShell[];
}) {
  const t = useT();
  const groups = useMemo(() => shellGroupsOf(shellRowsOf(shells)), [shells]);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [shown, setShown] = useState<string | null>(null);
  const toggleGroup = (key: string) => setOpenGroups((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const row = ({ shell, key }: ShellRow, member: boolean) => {
    const moment = chatMoment(shell.at);
    const open = shown === key;
    const commandId = `${id ?? "chat-shells"}-${key}`;
    return <li key={key} className={member ? "chat-shell-member" : undefined}>
      <button type="button" aria-expanded={open} aria-controls={open ? commandId : undefined}
        title={t("terminal.readerFiles.shellShow")} onClick={() => setShown(open ? null : key)}>
        <bdi className="chat-shell-line">{!member && <span aria-hidden="true">$ </span>}{shell.command.split("\n", 1)[0]}</bdi>
        {(shell.description || moment || shell.background) && <small>
          {[shell.description, shell.background ? t("terminal.readerFiles.shellBackground") : "", moment ? chatTime(moment) : ""].filter(Boolean).join(" · ")}
        </small>}
      </button>
      {open && <div className="code-copy-block shell-copy-block">
        <pre id={commandId} className="transcript-shell-command chat-shell-command">{shell.command}{shell.cut && `…\n${t("terminal.readerFiles.shellCut")}`}</pre>
        <CopyCodeButton text={() => shell.command} />
      </div>}
    </li>;
  };
  return <ul id={id} className="chat-link-index-list chat-shell-index-list">
    {groups.map((group) => {
      if (group.rows.length === 1) return row(group.rows[0], false);
      const open = openGroups.has(group.key);
      const moment = chatMoment(group.rows[0].shell.at);
      return <Fragment key={group.key}>
        <li className="chat-shell-group">
          <button type="button" aria-expanded={open}
            aria-label={t(open ? "terminal.readerFiles.shellGroupHide" : "terminal.readerFiles.shellGroupShow", { count: group.rows.length, program: group.program })}
            onClick={() => toggleGroup(group.key)}>
            <bdi className="chat-shell-line"><span aria-hidden="true">{open ? "▾ " : "▸ "}$ </span>{group.program}</bdi>
            <small>{moment ? `${group.rows.length} · ${chatTime(moment)}` : group.rows.length}</small>
          </button>
        </li>
        {open && group.rows.map((member) => row(member, true))}
      </Fragment>;
    })}
  </ul>;
}
