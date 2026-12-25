import { useRef, type MutableRefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../lib/i18n";
import { useProjectsStore } from "../../stores/projects";
import { openShownUrl } from "../../lib/externalLinks";
import { writePtyInput } from "../../lib/terminal/terminalInput";
import { routeLink, type TabLocality } from "../../lib/terminal/linkRoute";
import type { SignInRequest } from "../../lib/terminal/terminalUrls";
import { TerminalSignInCard } from "./TerminalSignInCard";

/** The sign-in card of a terminal pane: `TerminalSignInCard` with what its
 *  buttons do in this pane. */
export function TerminalViewSignInCard({ id, host, signIn, termRef, localityRef, openLinkRef, dismissSignIn }: {
  id: string;
  host: HTMLElement;
  signIn: SignInRequest;
  termRef: MutableRefObject<Terminal | null>;
  localityRef: MutableRefObject<TabLocality>;
  openLinkRef: MutableRefObject<(url: string) => Promise<void>>;
  dismissSignIn: (url: string) => void;
}) {
  const t = useT();
  const signInCopiedRef = useRef(t("terminal.signIn.copied"));
  signInCopiedRef.current = t("terminal.signIn.copied");
  return (
    <TerminalSignInCard
      host={host}
      request={signIn}
      onOpen={() => {
        // A sign-in link on the tab's own loopback (a dev server's login) is
        // routed like any link: a remote tab's is forwarded, never this machine's port.
        if (routeLink(signIn.url, localityRef.current) !== "external") {
          void openLinkRef.current(signIn.url).catch(() => {});
        } else {
          // The card shows this exact address; its Open button is the ask.
          void openShownUrl(signIn.url).catch(() => {});
        }
      }}
      onCopy={() => {
        invoke("copy_text_to_clipboard", { text: signIn.url })
          .then(() => useProjectsStore.setState({ switchToast: signInCopiedRef.current }))
          .catch(() => {});
      }}
      onSendCode={(code) => {
        const term = termRef.current;
        if (!term) return;
        // Pasted, not typed: a bracketed paste reaches the prompt as one
        // piece. Enter follows once the program has taken it, as with the
        // initial input.
        term.paste(code);
        setTimeout(() => void writePtyInput(id, new Uint8Array([0x0d])).catch(console.error), 200);
        dismissSignIn(signIn.url);
        term.focus();
      }}
      onDismiss={() => dismissSignIn(signIn.url)}
    />
  );
}
