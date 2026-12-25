import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import type { TranslationKey, useT } from "../../lib/i18n";
import { useProjectsStore } from "../../stores/projects";
import { isExternalFileDrag, readDroppedFiles } from "../../lib/files/droppedFiles";
import { deliverDrop, insertIntoReader } from "../../lib/terminal/terminalDrop";
import { isServerClient } from "../../lib/transport/linkState";

/** File drops on a terminal pane; answers whether a file is held over it. */
export function useTerminalFileDrop({ id, t, agentPane, containerRef, termRef, readerOnRef }: {
  id: string;
  t: ReturnType<typeof useT>;
  agentPane: boolean;
  containerRef: RefObject<HTMLDivElement>;
  termRef: MutableRefObject<Terminal | null>;
  /** The Reader is shown over the terminal. */
  readerOnRef: MutableRefObject<boolean>;
}) {
  // Files dragged in from the OS file manager (`lib/terminal/terminalDrop`):
  // an agent gets them through its folder's inbox as `@` references, a shell
  // their quoted paths — into the Reader's composer while it is up, else typed
  // into the terminal. Native listeners on the pane, so a drop onto the
  // composer (a portal into it) is caught too; a drag that carries no file path
  // (text dragged into the composer) keeps its default.
  const [dropActive, setDropActive] = useState(false);
  const dropTRef = useRef(t);
  dropTRef.current = t;
  useEffect(() => {
    const pane = containerRef.current;
    if (!pane) return;
    const toast = (key: TranslationKey) => useProjectsStore.setState({ switchToast: dropTRef.current(key) });
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer || !isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDropActive(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (!pane.contains(e.relatedTarget as Node | null)) setDropActive(false);
    };
    const onDrop = (e: DragEvent) => {
      setDropActive(false);
      if (!e.dataTransfer) return;
      const dropped = readDroppedFiles(e.dataTransfer);
      if (!dropped) return;
      e.preventDefault();
      void dropped.then(async (files) => {
        if (files.length === 0) return toast(isServerClient() ? "terminal.drop.browser" : "terminal.drop.noPath");
        const { text, error } = await deliverDrop(id, files, agentPane);
        if (text && !(readerOnRef.current && insertIntoReader(id, text))) {
          termRef.current?.paste(text);
          termRef.current?.focus();
        }
        if (error) toast(error);
      });
    };
    pane.addEventListener("dragover", onDragOver);
    pane.addEventListener("dragleave", onDragLeave);
    pane.addEventListener("drop", onDrop);
    return () => {
      pane.removeEventListener("dragover", onDragOver);
      pane.removeEventListener("dragleave", onDragLeave);
      pane.removeEventListener("drop", onDrop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `containerRef`, `termRef` and `readerOnRef` are refs
  }, [id, agentPane]);
  return dropActive;
}
