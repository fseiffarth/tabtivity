// Signing an agent in from the phone: what its CLI prints about it, the notice
// over the composer, the sheet that finishes it, and a cloud tab's own page.
import { CloseIcon } from "../../glyphs";
import { useT } from "../../../../src/lib/i18n";
import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { closeTab, getCliOverview, openSignInTab, openTeleportTab, type TabRow } from "../../api";
import { describeFailure } from "../../connection";
import { type ReadableLine } from "../../terminal/readableScreen";
import { readSelectPrompt, selectKeys } from "../../terminal/selectPrompt";
import { SignInSheet } from "../SignInSheet";
import {
  hasSignInTab, overviewSaysSignedIn, readCloudLink, readCloudSession, readHiddenSignIn,
  readPagedSignIn, readSignedOut, readSignIn, readSignInPage, signInAlternate, signInCommand,
  signInDone, type SignIn, type SignInPage,
} from "../../terminal/signIn";
import { isUntested } from "../../../../src/lib/untested";
import { LINK_WAIT_MS } from "./terminalShared";
import { type ComposerSend } from "./composerTypes";

/** `hiddenSignIn`'s value once the reader hid the hidden-link notice. */
const HIDDEN_LINK = "\u0000hidden-link";

/** What the session says about signing in, read off its screen, and how far
 * the phone has got with it. */
export function useSignInState({ tab, signInTab, cloudTab, liveScreen, slashCliKey, stoppedReason }: {
  tab: TabRow;
  /** The tab exists only to sign its CLI in. */
  signInTab: boolean;
  cloudTab: boolean;
  liveScreen: ReadableLine[];
  slashCliKey: string;
  stoppedReason: string;
}) {
  /** The browser sign-in an agent is waiting on (`signIn.ts`): a notice over
   * the composer, and the sheet that finishes it from the phone. A notice the
   * reader hid stays hidden for that link only — a retry prints a new one. */
  /** A sign-in page the CLI scrolls in its own window because the pane is too
   * short for its link (`readSignInPage`): every line any frame has shown,
   * which the walk below pages through until the link is whole. */
  const [signInPage, setSignInPage] = useState<SignInPage | null>(null);
  useEffect(() => {
    setSignInPage((known) => (tab.kind === "agent" ? readSignInPage(liveScreen, known) : null));
  }, [tab.kind, liveScreen]);
  const screenSignIn = useMemo(
    () => (tab.kind === "agent" ? readSignIn(liveScreen) ?? (signInPage ? readPagedSignIn(signInPage) : null) : null),
    [tab.kind, liveScreen, signInPage],
  );
  /** The cloud session's page, as the cloud tab's CLI printed it. */
  const cloudLink = useMemo(() => (cloudTab ? readCloudLink(liveScreen) : null), [cloudTab, liveScreen]);
  /** The session id it printed for taking the session over (`--teleport`). */
  const cloudSession = useMemo(() => (cloudTab ? readCloudSession(liveScreen) : null), [cloudTab, liveScreen]);
  const [signInSheet, setSignInSheet] = useState(signInTab);
  const [hiddenSignIn, setHiddenSignIn] = useState("");
  /** A sign-in whose page went to the desktop's browser with no link on
   * screen (`readHiddenSignIn`): the link the CLI copied when the phone asked
   * for it, and when it asked — an OSC 52 copy counts only as that answer. */
  const [copiedLink, setCopiedLink] = useState<SignIn | null>(null);
  const linkAsked = useRef(0);
  const linkTimer = useRef(0);
  const [linkAsking, setLinkAsking] = useState(false);
  const [linkMissing, setLinkMissing] = useState(false);
  const hiddenLink = useMemo(
    () => (tab.kind === "agent" && !screenSignIn ? readHiddenSignIn(liveScreen, slashCliKey) : null),
    [tab.kind, screenSignIn, liveScreen, slashCliKey],
  );
  // The copied link lives as long as the page the CLI copied it from.
  const signIn = screenSignIn ?? (hiddenLink ? copiedLink : null);
  /** The session saying its sign-in went through, and a session asking for
   * one — a failed turn's "Not logged in", a start screen's login choice —
   * which the notice over the composer then offers to sign in for. */
  const signedIn = useMemo(() => (tab.kind === "agent" ? signInDone(liveScreen) : false), [tab.kind, liveScreen]);
  const signedOut = useMemo(
    () => (tab.kind === "agent" && !signInTab && !signIn && !hiddenLink ? readSignedOut(liveScreen) : false),
    [tab.kind, signInTab, signIn, hiddenLink, liveScreen],
  );
  const [signedOutHidden, setSignedOutHidden] = useState(false);
  const [openingSignIn, setOpeningSignIn] = useState(false);
  const [signInError, setSignInError] = useState("");
  const signInKeys = useRef<Record<string, string>>({});
  const [teleporting, setTeleporting] = useState(false);
  const [teleportError, setTeleportError] = useState("");
  /** One key per session, kept until the desktop answers: a retry after a
   * lost answer finds the tab (and worktree) the first try made. */
  const teleportKeys = useRef<Record<string, string>>({});
  // A sign-in tab whose sheet the reader closed brings it back with the news.
  useEffect(() => { if (signInTab && signedIn) setSignInSheet(true); }, [signInTab, signedIn]);
  // `agy login` ends its session right after its success line, which the phone
  // may miss, so its end is read from the desktop too: once the login command's session is over, the CLIs
  // overview says whether Antigravity now counts as signed in (the CLI's own
  // `login --status` behind it), asked a few times while the new login lands.
  const [signedInByStatus, setSignedInByStatus] = useState(false);
  const loginEnded = signInTab && stoppedReason !== "" && slashCliKey === "antigravity" && hasSignInTab(slashCliKey);
  useEffect(() => {
    if (!loginEnded || signedInByStatus) return;
    let live = true;
    let tries = 0;
    let timer = 0;
    const ask = () => {
      void getCliOverview().then(({ clis }) => {
        if (!live) return;
        if (overviewSaysSignedIn(clis, "antigravity")) { setSignedInByStatus(true); setSignInSheet(true); return; }
        tries += 1;
        if (tries < 4) timer = window.setTimeout(ask, 3000);
      }).catch(() => undefined);
    };
    timer = window.setTimeout(ask, 1000);
    return () => { live = false; window.clearTimeout(timer); };
  }, [loginEnded, signedInByStatus]);
  return {
    signInPage, cloudLink, cloudSession, signInSheet, setSignInSheet, hiddenSignIn, setHiddenSignIn,
    setCopiedLink, linkAsked, linkTimer, linkAsking, setLinkAsking, linkMissing, setLinkMissing,
    hiddenLink, signIn, signedIn, signedOut, signedOutHidden, setSignedOutHidden, openingSignIn,
    setOpeningSignIn, signInError, setSignInError, signInKeys, teleporting, setTeleporting,
    teleportError, setTeleportError, teleportKeys, signedInByStatus,
  };
}

/** What the reader can do about it from here. */
export function useSignInActions({
  tab, t, back, openTab, connected, agentLabel, slashCliKey, signInTab, liveScreen, state, type,
  clearPending, sendAgentText, setStatusSheet,
}: {
  tab: TabRow;
  t: ReturnType<typeof useT>;
  back: () => void;
  openTab?: (tab: TabRow, opts?: { signIn?: boolean }) => void;
  connected: boolean;
  agentLabel: string;
  slashCliKey: string;
  signInTab: boolean;
  liveScreen: ReadableLine[];
  state: ReturnType<typeof useSignInState>;
  type: ComposerSend["type"];
  clearPending: ComposerSend["clearPending"];
  sendAgentText: ComposerSend["sendAgentText"];
  setStatusSheet: Dispatch<SetStateAction<boolean>>;
}) {
  const {
    cloudLink, cloudSession, signInSheet, setSignInSheet, setHiddenSignIn, linkAsked, linkTimer,
    setLinkAsking, setLinkMissing, hiddenLink, signIn, openingSignIn, setOpeningSignIn,
    setSignInError, signInKeys, teleporting, setTeleporting, teleportError, setTeleportError,
    teleportKeys,
  } = state;
  /** A choice a sign-in tab's CLI asks before it prints its link —
   * Antigravity opens on "Select login method" — which the sign-in sheet,
   * drawn over the session, answers while it waits. */
  const signInChoice = useMemo(
    () => (signInTab && signInSheet && !signIn && tab.kind === "agent" ? readSelectPrompt(liveScreen, agentLabel) : null),
    [signInTab, signInSheet, signIn, tab.kind, liveScreen, agentLabel],
  );
  /** The hidden-link notice's button: the key the CLI hands its link over
   * on, answered by a clipboard copy the terminal above catches. */
  const askForLink = () => {
    if (!hiddenLink) return;
    clearPending();
    if (!type(hiddenLink.key)) return;
    linkAsked.current = Date.now();
    setLinkAsking(true);
    setLinkMissing(false);
    window.clearTimeout(linkTimer.current);
    linkTimer.current = window.setTimeout(() => {
      if (linkAsked.current === 0) return;
      linkAsked.current = 0;
      setLinkAsking(false);
      setLinkMissing(true);
    }, LINK_WAIT_MS);
  };
  /** The CLI's own sign-in command, typed into the session like any slash
   * command, for a CLI the desktop has no sign-in tab for. What it prints
   * next — a method list the reading view answers, then the link — reaches
   * the notice above the composer; nothing here waits on it. */
  const startSignIn = (command: string) => {
    if (!sendAgentText(command)) return;
    setStatusSheet(false);
    setHiddenSignIn("");
  };
  /** A sign-in tab for this tab's CLI, beside it (`openSignInTab`), shown in
   * place of this one. From a sign-in tab it is a retry, and replaces it. */
  const openSignIn = async (alternate: boolean) => {
    if (openingSignIn || !openTab) return;
    const way = alternate ? "alternate" : "default";
    const key = signInKeys.current[way] ?? crypto.randomUUID();
    signInKeys.current[way] = key;
    setOpeningSignIn(true);
    setSignInError("");
    try {
      const body = await openSignInTab(tab.id, alternate, key);
      delete signInKeys.current[way];
      setStatusSheet(false);
      if (signInTab) void closeTab(tab.id).catch(() => undefined);
      openTab(body.tab, { signIn: true });
    } catch (cause) {
      setSignInError(describeFailure(cause));
    } finally {
      setOpeningSignIn(false);
    }
  };
  /** The cloud session pulled onto the desktop as a new agent tab in a
   * worktree of its own (`openTeleportTab`), shown in place of this one. */
  const teleport = async () => {
    if (teleporting || !openTab || !cloudSession) return;
    const key = teleportKeys.current[cloudSession] ?? crypto.randomUUID();
    teleportKeys.current[cloudSession] = key;
    setTeleporting(true);
    setTeleportError("");
    try {
      const body = await openTeleportTab(tab.id, cloudSession, key);
      delete teleportKeys.current[cloudSession];
      openTab(body.tab);
    } catch (cause) {
      setTeleportError(describeFailure(cause));
    } finally {
      setTeleporting(false);
    }
  };
  /** How this CLI signs in from here: a sign-in tab where the desktop has a
   * login command for it, else its slash command in this session. */
  const typedSignIn = signInCommand(slashCliKey);
  // Not on a tab on the remote host: a sign-in tab would start a local CLI,
  // and its callback would reach a port on this machine, not the host's.
  const signInWay = !connected || tab.kind !== "agent" || tab.on_host ? null
    : hasSignInTab(slashCliKey) && openTab
      ? { hint: t("mobile.signIn.tabHint", { agent: agentLabel }), start: () => void openSignIn(false) }
      : typedSignIn
        ? { hint: t("mobile.signIn.startHint", { command: typedSignIn }), start: () => startSignIn(typedSignIn) }
        : null;
  /** Done in a sign-in tab: a login command's tab has served its purpose and
   * closes; a CLI that signed in as it started stays, as the session it is. */
  const finishSignIn = () => {
    setSignInSheet(false);
    if (!hasSignInTab(slashCliKey)) return;
    void closeTab(tab.id).catch(() => undefined);
    back();
  };
  /** A cloud tab's page and Teleport, as its CLI printed them: the
   * conversation runs on the vendor's site, and the tab records no session
   * the chat could read. */
  const cloudChat = cloudLink && <>
    <div className="sign-in-open readable-cloud-link">
      <a className="button primary" href={cloudLink.url} target="_blank" rel="noopener noreferrer">
        <strong>{t("mobile.focus.cloudOpen")}{isUntested("mobile.focus.cloudLink") && <em> · {t("mobile.focus.untested")}</em>}</strong>
        <small>{cloudLink.site}</small>
      </a>
      {cloudSession && openTab && <button disabled={teleporting || !connected} onClick={() => void teleport()}>{t("mobile.focus.cloudTeleport")}{isUntested("mobile.focus.cloudTeleport") && <em> · {t("mobile.focus.untested")}</em>}</button>}
    </div>
    {cloudSession && openTab && <div className="readable-notice">{teleportError || t("mobile.focus.cloudTeleportNote")}</div>}
  </>;
  return { signInChoice, askForLink, openSignIn, signInWay, finishSignIn, cloudChat };
}

/** The sign-in notices over the composer: a link on screen, one the CLI opened
 * on the desktop, and a session that is signed out. */
export function SignInNotices({ agentLabel, connected, state, actions }: {
  agentLabel: string;
  connected: boolean;
  state: ReturnType<typeof useSignInState>;
  actions: ReturnType<typeof useSignInActions>;
}) {
  const t = useT();
  const {
    signInSheet, setSignInSheet, hiddenSignIn, setHiddenSignIn, linkAsking, linkMissing, hiddenLink,
    signIn, signedOut, signedOutHidden, setSignedOutHidden, openingSignIn,
  } = state;
  const { askForLink, signInWay } = actions;
  return <>
        {signIn && !signInSheet && signIn.url !== hiddenSignIn && <div className="sign-in-notice" role="status">
          <span>{t("mobile.signIn.banner", { agent: agentLabel })}</span>
          <button className="primary" onClick={() => setSignInSheet(true)} aria-haspopup="dialog">{t("mobile.signIn.open")}</button>
          <button className="sign-in-hide" onClick={() => setHiddenSignIn(signIn.url)} aria-label={t("mobile.signIn.hide")} title={t("mobile.signIn.hide")}><CloseIcon size="1em" /></button>
        </div>}
        {hiddenLink && !signIn && !signInSheet && hiddenSignIn !== HIDDEN_LINK && <div className="sign-in-notice" role="status">
          <span>
            {linkMissing ? t("mobile.signIn.noLink", { agent: agentLabel }) : t("mobile.signIn.onDesktop", { agent: agentLabel })}
            {isUntested("mobile.signIn.hiddenLink") && <> · <em>{t("mobile.focus.untested")}</em></>}
          </span>
          <button className="primary" onClick={askForLink} disabled={!connected || linkAsking}>{linkAsking ? t("mobile.signIn.gettingLink") : t("mobile.signIn.getLink")}</button>
          <button className="sign-in-hide" onClick={() => setHiddenSignIn(HIDDEN_LINK)} aria-label={t("mobile.signIn.hide")} title={t("mobile.signIn.hide")}><CloseIcon size="1em" /></button>
        </div>}
        {signedOut && signInWay && !signInSheet && !signedOutHidden && <div className="sign-in-notice" role="status">
          <span>
            {t("mobile.signIn.signedOutBanner", { agent: agentLabel })}
            {isUntested("mobile.signIn.tab") && <> · <em>{t("mobile.focus.untested")}</em></>}
          </span>
          <button className="primary" onClick={signInWay.start} disabled={openingSignIn}>{openingSignIn ? t("mobile.signIn.opening") : t("mobile.signIn.open")}</button>
          <button className="sign-in-hide" onClick={() => setSignedOutHidden(true)} aria-label={t("mobile.signIn.hide")} title={t("mobile.signIn.hide")}><CloseIcon size="1em" /></button>
        </div>}
  </>;
}

/** Why a sign-in tab could not be opened. */
export function SignInFailure({ state: { signInError, setSignInError, signInSheet } }: {
  state: ReturnType<typeof useSignInState>;
}) {
  const t = useT();
  return signInError && !signInSheet && <div className="inbox-upload error" role="alert"><strong>{t("mobile.signIn.open")}</strong><span>{signInError}</span><button onClick={() => setSignInError("")} aria-label={t("mobile.signIn.hide")}><CloseIcon size="1em" /></button></div>;
}

/** The sheet that finishes the sign-in from the phone. */
export function SignInPanel({
  tab, agentLabel, slashCliKey, signInTab, openTab, connected, stoppedReason, state, actions,
  clearPending, deliver,
}: {
  tab: TabRow;
  agentLabel: string;
  slashCliKey: string;
  signInTab: boolean;
  openTab?: (tab: TabRow, opts?: { signIn?: boolean }) => void;
  connected: boolean;
  stoppedReason: string;
  state: ReturnType<typeof useSignInState>;
  actions: ReturnType<typeof useSignInActions>;
  clearPending: ComposerSend["clearPending"];
  deliver: ComposerSend["deliver"];
}) {
  const { setSignInSheet, signIn, signedIn, signedInByStatus, signInError } = state;
  const { signInChoice, openSignIn, finishSignIn } = actions;
  return <SignInSheet
      tabId={tab.id}
      agent={agentLabel}
      signIn={signIn}
      done={(signedIn && (signInTab || !signIn)) || signedInByStatus}
      ended={stoppedReason !== ""}
      signInTab={signInTab}
      alternate={signInTab ? signInAlternate(slashCliKey) : undefined}
      untested={signInTab && slashCliKey === "antigravity" && hasSignInTab(slashCliKey) ? "agents.antigravityLogin" : undefined}
      error={signInError}
      choice={signInChoice}
      onChoose={(option) => {
        if (!signInChoice) return false;
        clearPending();
        return deliver(selectKeys(signInChoice.current, option.index));
      }}
      onRetry={signInTab && openTab ? (alternate) => void openSignIn(alternate) : undefined}
      onFinish={finishSignIn}
      connected={connected}
      onType={(text) => {
        clearPending();
        return deliver([text, "\r"]);
      }}
      onClose={() => setSignInSheet(false)}
    />;
}
