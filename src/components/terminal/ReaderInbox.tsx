import { invoke } from "@tauri-apps/api/core";
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { OutboxFile } from "../../../mobile-web/src/api";
import { InboxAlbum, type InboxSource } from "../../../mobile-web/src/components/InboxPreview";
import { inboxInPlace, inboxLeaves, inboxSegments, useInboxFiles, withoutInboxReferences } from "../../../mobile-web/src/terminal/inboxRefs";
import { NAMES } from "../../lib/brand";
import { resolvePath } from "../../lib/paths";
import { internalViewerFor, type FileEntry, type InternalViewer } from "../../lib/viewers/fileUtils";
import { UntestedTag } from "../common/UntestedTag";
import { readFileBytes } from "../../lib/files/fileAccess";

/**
 * The Chat's mirror of the phone's inbox previews (`InboxAlbum`): a prompt
 * that carries files the phone sent into the project inbox
 * (`@.tabtivity/inbox/<leaf>`) shows them inside its bubble as pictures and
 * file cards instead of as those references. The references are read by the
 * phone's own parser (`inboxRefs`); what the inbox holds is asked of the
 * backend once per leaf (`project_inbox_describe`, the answer the phone's
 * route gives), and a picture's bytes are read from the project's folder like
 * any viewer's. A tap opens the file in its viewer tab.
 *
 * Only a local project has an inbox here: a remote project's, the root
 * console's and a popout's prompts keep the plain references.
 */

/** What the Chat's prompt bubbles draw their albums from. */
export interface ReaderInbox {
  source: InboxSource;
  files: ReadonlyMap<string, OutboxFile | null>;
  open: (file: OutboxFile) => void;
  settle: () => void;
}

export const ReaderInboxContext = createContext<ReaderInbox | null>(null);

/** The inbox file as the viewers know it: the project's own path to it. */
export function inboxEntry(projectDir: string, file: OutboxFile): FileEntry {
  return {
    name: file.name,
    path: resolvePath(projectDir, `${NAMES.inboxDir}/${file.name}`),
    is_dir: false,
    size: file.size,
    extension: /\.[^./\\]+$/u.exec(file.name)?.[0].toLowerCase() ?? null,
    mime: file.kind,
  };
}

/** A picture to show: where its bytes are read and what they are. */
export interface PictureRef {
  path: string;
  kind: string;
}

/**
 * Object URLs of the pictures `wanted` names, by key: one read per key from
 * the folder like any viewer's, a key whose bytes cannot be read in `failed`.
 * `landed` counts the pictures in, for a source to be rebuilt on. All are
 * revoked when `reset` changes or the Chat goes (and the epoch drops reads
 * that were still on their way).
 */
export function usePictureUrls(wanted: ReadonlyMap<string, PictureRef>, projectId: string | null, reset: string) {
  const urls = useRef(new Map<string, string>());
  const asked = useRef(new Set<string>());
  const epoch = useRef(0);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [landed, bump] = useState(0);
  useEffect(() => {
    const own = urls.current;
    const seen = asked.current;
    return () => {
      epoch.current += 1;
      for (const url of own.values()) URL.revokeObjectURL(url);
      own.clear();
      seen.clear();
    };
  }, [reset]);
  useEffect(() => {
    const mine = epoch.current;
    for (const [key, picture] of wanted) {
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      void readFileBytes(picture.path, projectId)
        .then((bytes) => {
          if (epoch.current !== mine) return;
          urls.current.set(key, URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: picture.kind })));
          bump((n) => n + 1);
        })
        .catch(() => {
          if (epoch.current === mine) setFailed((current) => new Set(current).add(key));
        });
    }
  }, [wanted, projectId]);
  const url = useCallback((key: string) => urls.current.get(key) ?? null, []);
  return { url, failed, landed };
}

/**
 * The previews of every prompt in `texts`, or `null` when this Chat has none
 * to draw (no local project folder, or hidden). `openEntry` opens a file's
 * viewer tab; `settle` keeps a Chat that follows its end at the end once a
 * picture has its size.
 */
export function useReaderInbox({ projectId, projectDir, disabled, texts, enabled, openEntry, settle }: {
  projectId: string | null;
  projectDir: string;
  disabled?: ReadonlySet<InternalViewer>;
  texts: readonly string[];
  enabled: boolean;
  openEntry: (entry: FileEntry) => void;
  settle: () => void;
}): ReaderInbox | null {
  const active = enabled && !!projectId && !!projectDir;
  const leaves = useMemo(
    () => (active ? [...new Set(texts.flatMap((text) => inboxLeaves(text)))] : []),
    [active, texts],
  );
  const describe = useCallback(
    (names: string[]) => invoke<OutboxFile[]>("project_inbox_describe", { projectId, names }),
    [projectId],
  );
  const described = useInboxFiles(`project:${projectId ?? ""}`, leaves, describe);

  const wanted = useMemo(() => {
    const out = new Map<string, PictureRef>();
    if (!active) return out;
    for (const [leaf, file] of described) {
      if (file?.kind.startsWith("image/")) out.set(leaf, { path: inboxEntry(projectDir, file).path, kind: file.kind });
    }
    return out;
  }, [active, described, projectDir]);
  const { url, failed, landed } = usePictureUrls(wanted, projectId, `${projectId ?? ""}\0${projectDir}`);

  const files = useMemo(() => {
    if (failed.size === 0) return described;
    const shown = new Map(described);
    for (const leaf of failed) if (shown.has(leaf)) shown.set(leaf, null);
    return shown;
  }, [described, failed]);
  // A new source each time a picture lands: the bubbles read `picture` again.
  const source = useMemo<InboxSource>(() => ({
    picture: (file) => (landed >= 0 ? url(file.name) : null),
    openable: (file) => internalViewerFor(inboxEntry(projectDir, file), disabled) !== null,
  }), [projectDir, disabled, landed, url]);
  const open = useCallback((file: OutboxFile) => {
    const entry = inboxEntry(projectDir, file);
    if (internalViewerFor(entry, disabled) !== null) openEntry(entry);
  }, [projectDir, disabled, openEntry]);
  return useMemo(() => (active ? { source, files, open, settle } : null), [active, source, files, open, settle]);
}

/** Whether `text` names inbox files this Chat draws as pictures. */
export function useDrawsInbox(text: string): boolean {
  const inbox = useContext(ReaderInboxContext);
  return useMemo(() => !!inbox && inboxLeaves(text).length > 0, [inbox, text]);
}

/**
 * A prompt's words with its inbox files drawn above them as an album — or,
 * when the words caption pictures in several places (a markup prompt), each
 * drawn where it stands (`inboxSegments`). Without previews (or without
 * references) it is just `children(text)`.
 */
export function ReaderPromptBody({ text, children }: { text: string; children: (words: string) => ReactNode }) {
  const inbox = useContext(ReaderInboxContext);
  const leaves = useMemo(() => (inbox ? inboxLeaves(text) : []), [inbox, text]);
  const segments = useMemo(() => (leaves.length > 0 ? inboxSegments(text) : []), [leaves, text]);
  if (!inbox || leaves.length === 0) return <>{children(text)}</>;
  // Each album in a full-width row of its own: the album itself stays a
  // picture's width, so the words never wrap in beside it.
  const album = (key: number, shown: readonly string[], tagged: boolean) => (
    <div key={key} className="terminal-reader-album-row">
      <InboxAlbum
        source={inbox.source}
        leaves={shown}
        files={inbox.files}
        onOpen={inbox.open}
        onSettle={inbox.settle}
        tag={tagged ? <UntestedTag id="terminal.reader.inboxPreviews" /> : null}
      />
    </div>
  );
  if (inboxInPlace(segments)) {
    // The untested pill once, on the first album.
    const first = segments.findIndex((segment) => segment.kind === "files");
    return (
      <>
        {segments.map((segment, i) =>
          segment.kind === "words" ? <Fragment key={i}>{children(segment.text)}</Fragment> : album(i, segment.leaves, i === first),
        )}
      </>
    );
  }
  const words = withoutInboxReferences(text);
  return (
    <>
      {album(0, leaves, true)}
      {words && children(words)}
    </>
  );
}
