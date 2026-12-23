import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../lib/i18n";
import { agentFamily, agentInputWrites } from "../../../shared/agentComposer";
import { relaunch, runsLocally } from "../../stores/agents/agentClearUndo";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { AGENT_ITEMS, buildSignInTabSpec } from "../../lib/tabs/newTabItems";
import { signInLaunch } from "../../lib/agents/signInLaunch";
import { loadSignInWays } from "../../lib/agents/signInWays";
import { readSignedOut, signInCommand } from "../../../mobile-web/src/terminal/signIn";
import { useProjectsStore } from "../../stores/projects";
import { ASSISTANT_SCOPE } from "../../lib/assistant";
import type { SubagentStep } from "../../../mobile-web/src/terminal/subagents";
import type { TranscriptTurn } from "../../../mobile-web/src/terminal/transcriptTurns";

/** Per pane, the expired-login answer its tab was last restarted on the saved
 * Claude token for (`continueOnToken`): the restart leaves that answer the
 * newest one, and a remounted Reader must not offer it again. */
const continuedOnToken = new Map<string, string>();

/** Sign in, from a chat whose newest answer says the login is over: the CLI's
 * own login command typed into the session, else its sign-in tab. */
export function useReaderSignIn({ scope, tab, localOnly, cwd, typeIntoPane }: {
  scope: string;
  tab: TabEntry | undefined;
  localOnly: boolean;
  cwd: string | undefined;
  typeIntoPane: (keys: string[]) => Promise<void>;
}) {
  const t = useT();
  const signInItem = AGENT_ITEMS.find((item) => item.cmd === tab?.cmd);
  const loginCommand = signInItem ? signInCommand(agentFamily(signInItem.cmd)) : null;
  const canLogIn = scope !== ASSISTANT_SCOPE && !!signInItem && (!!loginCommand || (localOnly && !!cwd));
  const [loggingIn, setLoggingIn] = useState(false);
  const logIn = () => {
    if (loggingIn || !canLogIn || !signInItem) return;
    if (!loginCommand) {
      // The host's version answer picks the launch (Antigravity's `agy login`
      // from 1.5.28), the same one the phone starts.
      if (cwd) void loadSignInWays().then((ways) => useTabsStore.getState().addTabToScope(scope, {
        ...buildSignInTabSpec(signInItem, signInLaunch(signInItem.cmd, false, ways), cwd, t),
        location: "local",
      }));
      return;
    }
    setLoggingIn(true);
    void typeIntoPane(agentInputWrites(loginCommand))
      .catch(() => useProjectsStore.setState({ switchToast: t("terminal.reader.answerFailed") }))
      .finally(() => setLoggingIn(false));
  };
  return { canLogIn, loggingIn, logIn };
}

/** Going on on the saved Claude token once the chat's newest answer says the
 * login is over. */
export function useContinueOnToken({ ptyId, scope, tab, turns, browsed, openStep }: {
  ptyId: string;
  scope: string;
  tab: TabEntry | undefined;
  turns: readonly TranscriptTurn[];
  /** An earlier chat is shown in place of the session's. */
  browsed: boolean;
  openStep: SubagentStep | undefined;
}) {
  const t = useT();
  // The newest answer is the CLI saying its login is over: Sign in is offered
  // on it, and for a local Claude tab with a saved long-lived token
  // (`services::claude_token`) going on on that token. Claude reads the token
  // at its start, so the tab is relaunched on its resume args; the backend
  // hands the token to that spawn. Asked only once the chat says so.
  const lastTurn = turns[turns.length - 1];
  const loginOver = !browsed && !openStep && lastTurn?.kind === "answer"
    && readSignedOut(lastTurn.text.split(/\r?\n/u).map((text) => ({ text })));
  const loginOverAt = loginOver && lastTurn ? `${ptyId}:${lastTurn.key}:${lastTurn.stamp ?? ""}` : null;
  const tokenTab = !!loginOverAt && scope !== ASSISTANT_SCOPE && tab?.kind === "agent" && tab.cmd === "claude" && runsLocally(scope, tab);
  const [tokenReady, setTokenReady] = useState(false);
  useEffect(() => {
    if (!tokenTab) {
      setTokenReady(false);
      return;
    }
    let current = true;
    invoke<{ inUse?: boolean } | null>("claude_token_status").then(
      (status) => {
        if (current) setTokenReady(!!status?.inUse);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [tokenTab]);
  const [continuing, setContinuing] = useState(false);
  const [continuedAt, setContinuedAt] = useState(() => continuedOnToken.get(ptyId) ?? null);
  const continueOnToken = () => {
    if (continuing || !tab || !loginOverAt) return;
    setContinuing(true);
    void relaunch(scope, tab)
      .then((result) => {
        if (result !== "undone") {
          useProjectsStore.setState({ switchToast: t("terminal.reader.continueOnTokenFailed") });
          return;
        }
        // The relaunch adds nothing to the conversation: the same answer
        // stays the newest one, and must not offer the restart again.
        continuedOnToken.set(ptyId, loginOverAt);
        setContinuedAt(loginOverAt);
        useProjectsStore.setState({ switchToast: t("terminal.reader.continueOnTokenDone") });
      })
      .finally(() => setContinuing(false));
  };
  const offerToken = tokenReady && !!loginOverAt && continuedAt !== loginOverAt;
  return { loginOver, offerToken, continuing, continueOnToken };
}
