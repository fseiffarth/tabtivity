import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { changesOffered, readerAgent, readerOffered, readerRequest, type SessionTranscript } from "../../lib/agents/agentReader";
import { watchedReads } from "../../lib/agents/transcriptWatch";
import { changedFiles, lastCommand, waitingCall, type ChangedFile } from "../../lib/cockpit/context";
import type { RosterRow } from "../../lib/cockpit/roster";
import { useT } from "../../lib/i18n";
import { relativePathWithin } from "../../lib/paths";
import { splitPtyId } from "../../stores/activity";
import { BOX_SCOPE_PREFIX, boxFolderOfScope, useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import type { TabEntry } from "../../stores/tabs";
import { hostTabId } from "../../stores/tabs/tabLocation";
import { resolveProjectDirectory } from "../../types";
import { UntestedTag } from "../common/UntestedTag";
import { useDocumentVisible } from "../lantern/useDocumentVisible";

/** Turns asked for: enough to hold the newest shell step. */
const ENTRIES = 8;
/** Changed files listed before "+N more". */
const FILES_SHOWN = 8;

interface Changes {
  available: boolean;
  version?: string;
  unchanged?: boolean;
  watched?: boolean;
  changes: { path: string; added: number; removed: number }[];
}

/** One watched read of `command` for the tab, while mounted. */
function useWatched<T extends { unchanged?: boolean; version?: string; watched?: boolean; available: boolean }>(
  command: "agent_tab_transcript" | "agent_tab_changes",
  enabled: boolean,
  scope: string,
  tab: TabEntry,
  dir: string | undefined,
): T | null {
  const [read, setRead] = useState<T | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let version: string | undefined;
    const transcript = command === "agent_tab_transcript";
    const stop = watchedReads(async (watch) => {
      const args = readerRequest(scope, tabRef.current, dir, version, transcript ? ENTRIES : 0);
      if (!args) return false;
      const next = await invoke<T>(command, transcript ? { ...args, watch, thinking: true } : { ...args, limit: null, watch }).catch(() => null);
      if (cancelled || !next) return next?.watched === true;
      if (!next.unchanged) {
        version = next.version;
        setRead(next);
      }
      return next.watched === true;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [command, enabled, scope, dir, tab.sessionId]);
  return enabled ? read : null;
}

/**
 * The Inbox's context column beside the selected agent: the call it waits on,
 * the files its conversation changed and its last command. Reads only while
 * mounted and the window is visible, and only for a conversation the Chat can
 * read on this machine (a tab on a remote host is left out: the changes are
 * not copied here). With nothing on record it draws nothing.
 */
export function CockpitContext({ row }: { row: RosterRow }) {
  const t = useT();
  const { scope } = splitPtyId(row.ptyId) ?? { scope: row.scope.id };
  const project = useProjectsStore((s) => s.projects.find((p) => p.id === scope));
  const boxDir = useBoxesStore((s) => boxFolderOfScope(scope, s.boxes));
  const visible = useDocumentVisible();
  const tab = row.tab;
  const dir = scope.startsWith(BOX_SCOPE_PREFIX) ? boxDir : resolveProjectDirectory(project);
  const readable = visible && readerOffered(tab) && !hostTabId(tab, project);
  const transcript = useWatched<SessionTranscript>("agent_tab_transcript", readable, scope, tab, dir || undefined);
  const changes = useWatched<Changes>("agent_tab_changes", readable && changesOffered(readerAgent(tab)), scope, tab, dir || undefined);

  const waiting = row.state === "question" && !row.facts.helperWaits ? waitingCall(transcript) : null;
  const last = lastCommand(transcript, waiting);
  const files: ChangedFile[] = changes?.available ? changedFiles(changes.changes) : [];
  if (!waiting && !last && files.length === 0) return null;

  const base = tab.cwd || dir || "";
  const shown = (path: string) => (base && relativePathWithin(base, path)) || path;
  return (
    <aside className="cockpit-context" aria-label={t("cockpit.context.title")}>
      <UntestedTag id="lantern.inbox.context" />
      {waiting && (
        <section>
          <h3 className="tab-new-menu-group-label">{t("cockpit.context.waiting")}</h3>
          {waiting.kind === "command" ? (
            <>
              <pre className="cockpit-context-code">
                {waiting.command}
                {waiting.cut ? "…" : ""}
              </pre>
              {waiting.description && <p className="cockpit-meta">{waiting.description}</p>}
            </>
          ) : (
            <pre className="cockpit-context-code">{`${waiting.name}\n${shown(waiting.subject)}`}</pre>
          )}
        </section>
      )}
      {files.length > 0 && (
        <section>
          <h3 className="tab-new-menu-group-label">{t("cockpit.context.changed")}</h3>
          <ul className="cockpit-context-files">
            {files.slice(0, FILES_SHOWN).map((file) => (
              <li key={file.path} title={file.path}>
                <span className="cockpit-context-path">{shown(file.path)}</span>
                <span className="cockpit-meta">
                  +{file.added} −{file.removed}
                </span>
              </li>
            ))}
          </ul>
          {files.length > FILES_SHOWN && <p className="cockpit-meta">{t("cockpit.context.more", { count: files.length - FILES_SHOWN })}</p>}
        </section>
      )}
      {last && (
        <section>
          <h3 className="tab-new-menu-group-label">{t("cockpit.context.lastCommand")}</h3>
          <pre className="cockpit-context-code">{last.command}</pre>
          {last.exit !== undefined && last.exit !== 0 && <p className="cockpit-meta">{t("cockpit.context.exit", { code: last.exit })}</p>}
        </section>
      )}
    </aside>
  );
}
