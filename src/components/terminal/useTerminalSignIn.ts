import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Terminal } from "@xterm/xterm";
import { findSignInDone, findSignInRequest, type SignInRequest } from "../../lib/terminal/terminalUrls";
import type { TerminalDisposables } from "./terminalViewLife";

/** Rows above the live screen still searched for a sign-in link: a flow that
 *  printed a few lines after the link must not lose its card. */
const SIGN_IN_SCROLLBACK_ROWS = 20;

/** The sign-in a program in the pane is waiting on, and the one it said went
 *  through. `createSignInScan` fills them from the spawn effect. */
export function useTerminalSignIn() {
  // The sign-in link the program on screen is waiting on (see
  // `TerminalSignInCard`), and the links the user already closed the card for.
  const [signIn, setSignIn] = useState<SignInRequest | null>(null);
  // The program said that sign-in went through (`TerminalSignInDoneCard`);
  // looked for only once a sign-in link was up in this pane.
  const [signInDone, setSignInDone] = useState<{ pressEnter: boolean } | null>(null);
  const signInWatched = useRef(false);
  const dismissedSignIns = useRef(new Set<string>());
  const dismissSignIn = (url: string) => {
    dismissedSignIns.current.add(url);
    setSignIn(null);
  };
  return { signIn, setSignIn, signInDone, setSignInDone, signInWatched, dismissedSignIns, dismissSignIn };
}

/** Watch the screen for a sign-in link (`findSignInRequest`) and show the
 *  card while one is up. Only parsed output triggers a look — a hidden pane
 *  parses nothing (see `writeTerm`) and catches up when shown — and the look
 *  is coalesced so a streaming agent costs one scan per 300 ms at most. The
 *  card goes away with the link: a login that succeeded redraws the screen,
 *  and the program's "signed in" brings the success card in its place. */
export function createSignInScan({ setSignIn, setSignInDone, signInWatched, dismissedSignIns }: {
  setSignIn: Dispatch<SetStateAction<SignInRequest | null>>;
  setSignInDone: Dispatch<SetStateAction<{ pressEnter: boolean } | null>>;
  signInWatched: MutableRefObject<boolean>;
  dismissedSignIns: MutableRefObject<Set<string>>;
}) {
  setSignIn(null);
  setSignInDone(null);
  signInWatched.current = false;
  let signInScanTimer: ReturnType<typeof setTimeout> | null = null;
  return {
    /** Watch a terminal, once it is built. */
    watch: (term: Terminal, termDisposables: TerminalDisposables) => {
      const scanForSignIn = () => {
        signInScanTimer = null;
        const buf = term.buffer.active;
        const found = findSignInRequest(
          (n) => buf.getLine(n),
          term.cols,
          buf.baseY - SIGN_IN_SCROLLBACK_ROWS,
          buf.baseY + term.rows - 1,
        );
        const next = found && !dismissedSignIns.current.has(found.url) ? found : null;
        setSignIn((prev) =>
          prev?.url === next?.url && prev?.wantsCode === next?.wantsCode ? prev : next,
        );
        // A link counts even once its card was closed: sending the code closes it.
        if (found) {
          signInWatched.current = true;
          setSignInDone(null);
          return;
        }
        const done = findSignInDone((n) => buf.getLine(n), buf.baseY, buf.baseY + term.rows - 1);
        if (done && signInWatched.current) {
          signInWatched.current = false;
          setSignInDone(done);
        } else if (!done) {
          // Enter was pressed in the terminal and the program moved on.
          setSignInDone((prev) => (prev?.pressEnter ? null : prev));
        }
      };
      termDisposables.push(term.onWriteParsed(() => {
        signInScanTimer ??= setTimeout(scanForSignIn, 300);
      }));
    },
    /** Teardown: drop a look still queued. */
    stop: () => {
      if (signInScanTimer) clearTimeout(signInScanTimer);
    },
  };
}
