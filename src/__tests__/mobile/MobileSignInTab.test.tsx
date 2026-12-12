/**
 * Signing an agent in from the phone alone: the ＋ sheet's "Sign in to an
 * agent" list, the readers that notice a session asking for a login and one
 * saying it went through, and the step sheet's sign-in-tab states.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSignInTab, noteSignInWays, overviewSaysSignedIn, readPagedSignIn, readSignedOut, readSignIn, readSignInPage, signInAlternate, signInDone, signInPageKeys } from "../../../mobile-web/src/terminal/signIn";
import { readSelectPrompt } from "../../../mobile-web/src/terminal/selectPrompt";
import { readableScreen } from "../../../mobile-web/src/terminal/readableScreen";
import { SignInSheet } from "../../../mobile-web/src/screens/SignInSheet";
import { NewTabSheet } from "../../../mobile-web/src/screens/NewTabSheet";

const rows = (...texts: string[]) => texts.map((text) => ({ text }));
const DEVICE = { url: "https://github.com/login/device", site: "github.com", flow: "device" as const, userCode: "ABCD-1234" };
const CODE = { url: "https://claude.ai/oauth/authorize?client_id=x&response_type=code", site: "claude.ai", flow: "code" as const };
/** Antigravity 1.2.9 signed out, as a 42-column pane shows it: it opens on a
 * login-method menu, and prints its link only once one is chosen. */
const AGY_MENU = rows(
  "     ▄▀▀▄", "", " Welcome to the Antigravity CLI. You are c", "",
  " Select login method:", " > 1. Google OAuth", "   2. Use a Google Cloud project", "",
  "   ↑/↓ Navigate · enter Select",
);
const AGY_LINK = rows(
  "     ▄▀▀▄", "", " Your browser should open automatically. I", "",
  " https://accounts.google.com/o/oauth2/aut",
  " h?access_type=offline&client_id=10710060",
  " 60591-x.apps.googleusercontent.com&code_",
  " challenge=abc&code_challenge_method=S256",
  " &prompt=consent&redirect_uri=https%3A%2F",
  " %2Fantigravity.google%2Foauth-callback&r",
  " esponse_type=code&state=s1",
  "", " If you aren't automatically redirected, p", "", " authorization code...", "", "", "  shift+up/down Navigate",
);

describe("reading a session's login state", () => {
  it("sees a session asking for a sign-in", () => {
    expect(readSignedOut(rows("> fix the build", "Not logged in · Please run /login"))).toBe(true);
    expect(readSignedOut(rows("API Error: 401 · Invalid API key · Please run /login"))).toBe(true);
    expect(readSignedOut(rows(" Select login method:", " ❯ 1. Claude account with subscription"))).toBe(true);
    expect(readSignedOut(rows("How would you like to authenticate for this project?"))).toBe(true);
    // Antigravity 1.3.3's expired or revoked login, read out of its binary.
    expect(readSignedOut(rows("> fix the build", "Authentication expired. Please log back in."))).toBe(true);
    // Claude 2.1.32x's other "<reason> · Please run /login" messages, read out of its binary.
    expect(readSignedOut(rows("● Login reached its time limit · Please run /login"))).toBe(true);
    expect(readSignedOut(rows("OAuth token revoked · Please run /login"))).toBe(true);
    // A reason Claude has not used yet still counts through the shared tail.
    expect(readSignedOut(rows("Subscription paused · Please run /login"))).toBe(true);
  });

  it("lets go once the sign-in went through, and ignores what scrolled away", () => {
    expect(readSignedOut(rows("Not logged in · Please run /login", "Login successful. Press Enter to continue"))).toBe(false);
    expect(readSignedOut(rows("Not logged in", ...Array.from({ length: 20 }, (_, i) => `line ${i}`)))).toBe(false);
    expect(readSignedOut(rows("Login expired · Please run /login"))).toBe(true);
    expect(readSignedOut(rows("Session has expired. Sign in again."))).toBe(true);
    expect(readSignedOut(rows("OAuth token has expired"))).toBe(true);
    expect(readSignedOut(rows("All tests pass."))).toBe(false);
  });

  it("ignores the same words inside an agent's answer", () => {
    expect(readSignedOut(rows(
      "Cost",
      "One more first-run step, and a new user who skips it lands in tabs that are not signed in. Ticked-by-default",
      "rows keep that close to one click.",
    ))).toBe(false);
    expect(readSignedOut(rows("● If the token expired, you need to sign in again from Settings."))).toBe(false);
    expect(readSignedOut(rows("  the tab is not logged in until the copy finishes"))).toBe(false);
    // An answer quoting the message, and a diff of a test that spells it.
    expect(readSignedOut(rows("  including Claude's \"Not logged in · Please run /login\", the login-method"))).toBe(false);
    expect(readSignedOut(rows("      38 +    expect(readSignedOut(rows(\"Not logged in · Please run /login\"))).toBe(true);"))).toBe(false);
    expect(readSignedOut(rows("  menu, and Antigravity's \"Authentication expired\"."))).toBe(false);
    // The CLI's own messages still count behind its glyphs and labels.
    expect(readSignedOut(rows("  ⎿  Not logged in · Please run /login"))).toBe(true);
    expect(readSignedOut(rows("● Error: not logged in"))).toBe(true);
  });

  it("reads a success, never a 'not logged in'", () => {
    expect(signInDone(rows("Login successful."))).toBe(true);
    expect(signInDone(rows("Successfully logged in"))).toBe(true);
    expect(signInDone(rows("✓ Logged in as octocat"))).toBe(true);
    expect(signInDone(rows("Not logged in · Please run /login"))).toBe(false);
    expect(signInDone(rows("You aren't signed in yet"))).toBe(false);
  });

  it("reads Antigravity's login-method menu, and the link it prints once one is chosen", () => {
    expect(readSignedOut(AGY_MENU)).toBe(true);
    const menu = readSelectPrompt(AGY_MENU, "Google Antigravity");
    expect(menu?.title).toBe("Select login method:");
    expect(menu?.options.map((option) => option.label)).toEqual(["Google OAuth", "Use a Google Cloud project"]);
    expect(menu?.current).toBe(0);
    const link = readSignIn(AGY_LINK);
    expect(link?.flow).toBe("code");
    expect(link?.site).toBe("accounts.google.com");
    expect(link?.url).toContain("state=s1");
  });

  it("knows which CLIs have a sign-in tab and another way in", () => {
    expect(hasSignInTab("claude")).toBe(true);
    expect(hasSignInTab("cursor")).toBe(true);
    expect(hasSignInTab("antigravity")).toBe(false);
    expect(hasSignInTab("gemini")).toBe(false);
    expect(signInAlternate("claude")).toBe("console");
    expect(signInAlternate("codex")).toBe("browser");
    expect(signInAlternate("copilot")).toBeUndefined();
  });
});

/** Antigravity 1.4.5's link page at 42×24 (1.3.0 drew it the same): too long
 * for the pane, so the CLI pages it in its own window, one line per Shift+↓ —
 * the first frame, and the last after paging to the end. */
const AGY_PAGE_TOP = rows(
  "",
  "     ▄▀▀▄",
  "    ▀▀▀▀▀▀",
  "   ▀▀▀▀▀▀▀▀",
  "  ▄▀▀    ▀▀▄",
  " ▄▀▀      ▀▀▄",
  "",
  " Your browser should open automatically.",
  " If not:",
  "",
  " https://accounts.google.com/o/oauth2/aut",
  " h?access_type=offline&client_id=10710060",
  " 60591-tmhssin2h21lcre235vtolojh4g403ep.a",
  " pps.googleusercontent.com&code_challenge",
  " =T4ClIoR27NKPzV8eP-db9aJ_U3_4cQQ18FWkWwP",
  " xHOw&code_challenge_method=S256&prompt=c",
  " onsent&redirect_uri=https%3A%2F%2Fantigr",
  " avity.google%2Foauth-callback&response_t",
  " ype=code&scope=https%3A%2F%2Fwww.googlea",
  " pis.com%2Fauth%2Fcloud-platform+https%3A",
  "  (1–20 of 34 lines)",
  "",
  "  shift+up/down Navigate",
);
const AGY_PAGE_END = rows(
  " =T4ClIoR27NKPzV8eP-db9aJ_U3_4cQQ18FWkWwP",
  " xHOw&code_challenge_method=S256&prompt=c",
  " onsent&redirect_uri=https%3A%2F%2Fantigr",
  " avity.google%2Foauth-callback&response_t",
  " ype=code&scope=https%3A%2F%2Fwww.googlea",
  " pis.com%2Fauth%2Fcloud-platform+https%3A",
  " %2F%2Fwww.googleapis.com%2Fauth%2Fuserin",
  " fo.email+https%3A%2F%2Fwww.googleapis.co",
  " m%2Fauth%2Fuserinfo.profile+https%3A%2F%",
  " 2Fwww.googleapis.com%2Fauth%2Fcclog+http",
  " s%3A%2F%2Fwww.googleapis.com%2Fauth%2Fex",
  " perimentsandconfigs+https%3A%2F%2Fwww.go",
  " ogleapis.com%2Fauth%2Faicode+openid&stat",
  " e=JTdeFjiXvAzIOIbmlQzbIA",
  "",
  " If you aren't automatically redirected,",
  " paste the authorization code below:",
  "",
  " authorization code...",
  "",
  "  (15–34 of 34 lines)",
  "",
  "  shift+up/down Navigate",
);
const SHIFT_DOWN = "\u001b[1;2B";
const SHIFT_UP = "\u001b[1;2A";

describe("a sign-in page the CLI pages in its own window", () => {
  it("offers no link the window cuts off", () => {
    expect(readSignIn(AGY_PAGE_TOP)).toBeNull();
  });

  it("pages down to the end, then reads the whole link and the paste prompt under it", () => {
    const top = readSignInPage(AGY_PAGE_TOP, null)!;
    expect(top.lines.filter((line) => line !== undefined)).toHaveLength(20);
    expect(readPagedSignIn(top)).toBeNull();
    // At most a window's height, so the next window still meets this one.
    expect(signInPageKeys(top)).toEqual(Array(14).fill(SHIFT_DOWN));

    const whole = readSignInPage(AGY_PAGE_END, top)!;
    expect(signInPageKeys(whole)).toEqual([]);
    const signIn = readPagedSignIn(whole)!;
    expect(signIn.url.startsWith("https://accounts.google.com/o/oauth2/auth?access_type=offline")).toBe(true);
    expect(new URL(signIn.url).searchParams.get("state")).toBe("JTdeFjiXvAzIOIbmlQzbIA");
    expect(new URL(signIn.url).searchParams.get("scope")).toContain("openid");
    expect(signIn.flow).toBe("code");
    // A frame that shows nothing new hands the same page back.
    expect(readSignInPage(AGY_PAGE_END, whole)).toBe(whole);
  });

  it("pages up to lines it has not seen above the window", () => {
    const end = { lines: [...Array(14).fill(undefined), ...Array(20).fill("x")], first: 15, last: 34 };
    expect(signInPageKeys(end)).toEqual(Array(14).fill(SHIFT_UP));
  });

  it("starts over on a page whose lines differ, and starts none without a cut sign-in link", () => {
    // A retry's link: lines 1–20 again, but a new challenge on line 15. Its
    // end is not the old page's end.
    const whole = readSignInPage(AGY_PAGE_END, readSignInPage(AGY_PAGE_TOP, null))!;
    expect(signInPageKeys(whole)).toEqual([]);
    const retry = rows(...AGY_PAGE_TOP.map((row) => row.text.replace("T4ClIoR27NKPzV8eP", "U5DmJpS38OLQaW9fQ")));
    const restarted = readSignInPage(retry, whole)!;
    expect(restarted.lines.filter((line) => line !== undefined)).toHaveLength(20);
    expect(restarted.lines[14]).toContain("U5DmJpS38OLQaW9fQ");
    expect(readSignInPage(rows("some output", "  (1–2 of 9 lines)"), null)).toBeNull();
    expect(readSignInPage(AGY_PAGE_END, null)).toBeNull();
  });
});

/** The same page off Antigravity 1.4.11 at 42×24 (1.4.5 draws it the same) and
 * as the phone holds it: `readableScreen` has dropped the logo, the page's rules
 * and every blank run, so the rows over the note are no longer its lines. */
const readable = (...frame: string[]) => readableScreen({
  length: frame.length,
  getLine: (row) => (frame[row] === undefined ? undefined : { translateToString: () => frame[row] }),
}).lines;
const AGY_READABLE_TOP = readable(
  "",
  "     ▄▀▀▄",
  "    ▀▀▀▀▀▀",
  "   ▀▀▀▀▀▀▀▀",
  "  ▄▀▀    ▀▀▄",
  " ▄▀▀      ▀▀▄",
  "",
  " Your browser should open automatically.",
  " If not:",
  "",
  " https://accounts.google.com/o/oauth2/aut",
  " h?access_type=offline&client_id=10710060",
  " 60591-tmhssin2h21lcre235vtolojh4g403ep.a",
  " pps.googleusercontent.com&code_challenge",
  " =nn6DAZSg-fG1Y8AoQMsTjdzi9wVnKFi-kLjsd75",
  " y_zA&code_challenge_method=S256&prompt=c",
  " onsent&redirect_uri=https%3A%2F%2Fantigr",
  " avity.google%2Foauth-callback&response_t",
  " ype=code&scope=https%3A%2F%2Fwww.googlea",
  " pis.com%2Fauth%2Fcloud-platform+https%3A",
  "  (1–20 of 40 lines)",
  "",
  "  shift+up/down Navigate",
);
const AGY_READABLE_MIDDLE = readable(
  " onsent&redirect_uri=https%3A%2F%2Fantigr",
  " avity.google%2Foauth-callback&response_t",
  " ype=code&scope=https%3A%2F%2Fwww.googlea",
  " pis.com%2Fauth%2Fcloud-platform+https%3A",
  " %2F%2Fwww.googleapis.com%2Fauth%2Fuserin",
  " fo.email+https%3A%2F%2Fwww.googleapis.co",
  " m%2Fauth%2Fuserinfo.profile+https%3A%2F%",
  " 2Fwww.googleapis.com%2Fauth%2Fcclog+http",
  " s%3A%2F%2Fwww.googleapis.com%2Fauth%2Fex",
  " perimentsandconfigs+https%3A%2F%2Fwww.go",
  " ogleapis.com%2Fauth%2Faicode+openid&stat",
  " e=VqAg5KI_R-EElU7gri1IQg",
  "",
  " Copy and paste the URL or click on the",
  " link below:",
  " ────────────────────────────────────────",
  " → Click here to authenticate",
  " ────────────────────────────────────────",
  "",
  " If you aren't automatically redirected,",
  "  (17–36 of 40 lines)",
  "",
  "  shift+up/down Navigate",
);
const AGY_READABLE_END = readable(
  " %2F%2Fwww.googleapis.com%2Fauth%2Fuserin",
  " fo.email+https%3A%2F%2Fwww.googleapis.co",
  " m%2Fauth%2Fuserinfo.profile+https%3A%2F%",
  " 2Fwww.googleapis.com%2Fauth%2Fcclog+http",
  " s%3A%2F%2Fwww.googleapis.com%2Fauth%2Fex",
  " perimentsandconfigs+https%3A%2F%2Fwww.go",
  " ogleapis.com%2Fauth%2Faicode+openid&stat",
  " e=VqAg5KI_R-EElU7gri1IQg",
  "",
  " Copy and paste the URL or click on the",
  " link below:",
  " ────────────────────────────────────────",
  " → Click here to authenticate",
  " ────────────────────────────────────────",
  "",
  " If you aren't automatically redirected,",
  " paste the authorization code below:",
  "",
  " authorization code...",
  "",
  "  (21–40 of 40 lines)",
  "",
  "  shift+up/down Navigate",
);

describe("a paged sign-in page on the phone's reading view", () => {
  it("places each kept row on its page line, and reads the whole link", () => {
    const top = readSignInPage(AGY_READABLE_TOP, null)!;
    expect(top.first).toBe(1);
    expect(readPagedSignIn(top)).toBeNull();
    expect(signInPageKeys(top)).toEqual(Array(20).fill(SHIFT_DOWN));

    const middle = readSignInPage(AGY_READABLE_MIDDLE, top)!;
    expect(middle.first).toBe(17);
    expect(signInPageKeys(middle)).toEqual(Array(4).fill(SHIFT_DOWN));

    const whole = readSignInPage(AGY_READABLE_END, middle)!;
    expect(signInPageKeys(whole)).toEqual([]);
    const signIn = readPagedSignIn(whole)!;
    expect(new URL(signIn.url).searchParams.get("state")).toBe("VqAg5KI_R-EElU7gri1IQg");
    expect(new URL(signIn.url).searchParams.get("scope")).toContain("openid");
    expect(signIn.flow).toBe("code");
  });

  it("starts no page on the first-run terms, whose note is the same shape", () => {
    expect(readSignInPage(readable(
  "Terms of Service & Data Use",
  "",
  "AI coding agents are known to have certain",
  "security risks, including autonomous code",
  "execution, data exfiltration, prompt",
  "injection and supply chain risks. Ensure",
  "that you monitor and verify all actions",
  "taken by the agent.",
  "",
  "------------------------------------------",
  "",
  "  > [x] Yes, I agree to help improve",
  "      Antigravity CLI by allowing Google",
  "      to collect and use my Interactions",
  "      data, subject to the Google",
  "      Antigravity CLI Terms of Service",
  "      and Google Privacy Policy. I",
  "  (1–17 of 26 lines)",
  "",
  "    [Previous]      [Done]",
  "",
  "  ↑/↓ Navigate · enter Toggle",
  "  shift+↑/↓ Scroll",
  "                      Gemini 3.1 Pro · low",
    ), null)).toBeNull();
  });
});

/** `agy login --no-browser` (1.5.28+) as its pty prints it: an intro line, the
 * Google link on one line, then the paste prompt. Every value in the link is
 * made up. A pane wraps a long line at its width, hard. */
const LOGIN_URL = "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=0000000000-madeup0client0id.apps.googleusercontent.com&code_challenge=MadeUp0Challenge0123456789abcdefghijklmnopqrstuv&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email+openid&state=MadeUp0State0123456789";
const hardWrap = (text: string, cols: number) => text.match(new RegExp(`.{1,${cols}}`, "gu")) ?? [""];
const agyLoginFrame = (cols: number) => [
  ...hardWrap("Open this URL in a browser to sign in with Google:", cols),
  "",
  ...hardWrap(`  ${LOGIN_URL}`, cols),
  "",
  ...hardWrap("Paste the authorization code (or full callback URL) and press Enter:", cols),
];

describe("Antigravity's login command (agy login --no-browser)", () => {
  afterEach(() => noteSignInWays(undefined));

  it.each([42, 80])("is read as a paste-the-code sign-in at %i columns, plain rows and the reading view alike", (cols) => {
    const frame = agyLoginFrame(cols);
    expect(frame.length).toBeGreaterThan(cols === 42 ? 12 : 5);
    for (const lines of [rows(...frame), readable(...frame)]) {
      const link = readSignIn(lines);
      expect(link?.flow).toBe("code");
      expect(link?.site).toBe("accounts.google.com");
      expect(link?.url).toBe(new URL(LOGIN_URL).toString());
      expect(new URL(link!.url).searchParams.get("state")).toBe("MadeUp0State0123456789");
    }
  });

  it("is not a link while the CLI has only printed its intro, and ends reading once the CLI answers", () => {
    expect(readSignIn(rows(...hardWrap("Open this URL in a browser to sign in with Google:", 42)))).toBeNull();
    // An empty answer: the CLI ends with its own error; the link is still on screen and the sheet's `ended` takes over.
    const cancelled = rows(...agyLoginFrame(80), "Error: login cancelled: no authorization code was entered");
    expect(readSignIn(cancelled)?.flow).toBe("code");
    expect(signInDone(cancelled)).toBe(false);
    expect(readSignedOut(cancelled)).toBe(false);
  });

  it("is a sign-in tab only where the desktop says its agy has the command", () => {
    expect(hasSignInTab("antigravity")).toBe(false);
    noteSignInWays({ antigravity_login: true });
    expect(hasSignInTab("antigravity")).toBe(true);
    expect(signInAlternate("antigravity")).toBeUndefined();
    // Other CLIs read as before.
    expect(hasSignInTab("gemini")).toBe(false);
    expect(hasSignInTab("claude")).toBe(true);
    // A host that stops saying it, or says something else, is today's launch.
    noteSignInWays({ antigravity_login: false });
    expect(hasSignInTab("antigravity")).toBe(false);
    noteSignInWays({ antigravity_login: true });
    noteSignInWays("yes");
    expect(hasSignInTab("antigravity")).toBe(false);
    noteSignInWays({ antigravity_login: true });
    noteSignInWays(undefined);
    expect(hasSignInTab("antigravity")).toBe(false);
  });

  it("reads the line a good code ends it on (1.5.29, a stubbed account)", () => {
    const done = rows(...agyLoginFrame(42), "Signed in as someone@example.org.");
    expect(signInDone(done)).toBe(true);
    expect(readSignIn(done)).toBeNull();
  });

  it("learns a finished login from the CLIs overview too", () => {
    expect(overviewSaysSignedIn([{ id: "claude", signedIn: true }, { id: "antigravity", signedIn: true }], "antigravity")).toBe(true);
    expect(overviewSaysSignedIn([{ id: "antigravity", signedIn: false }], "antigravity")).toBe(false);
    expect(overviewSaysSignedIn([{ id: "claude", signedIn: true }], "antigravity")).toBe(false);
    expect(overviewSaysSignedIn([{ id: "antigravity" }], "antigravity")).toBe(false);
  });
});

describe("SignInSheet in a sign-in tab", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("waits for the link, then shows the steps with one tap to copy the code and open the page", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { rerender } = render(<SignInSheet tabId="t1" agent="Copilot" signIn={null} signInTab connected onType={() => true} onClose={() => undefined} />);
    expect(screen.getByRole("status").textContent).toContain("Starting Copilot's sign-in");
    rerender(<SignInSheet tabId="t1" agent="Copilot" signIn={DEVICE} signInTab connected onType={() => true} onClose={() => undefined} />);
    const open = screen.getByRole("link", { name: /Copy the code and open the page/ });
    expect(open.getAttribute("href")).toBe(DEVICE.url);
    fireEvent.click(open);
    expect(writeText).toHaveBeenCalledWith("ABCD-1234");
    await screen.findByRole("button", { name: "Copied" });
    expect(screen.getByText(/Paste the code on the page and approve/)).toBeTruthy();
  });

  it("pastes the page's code from the clipboard in one tap", async () => {
    vi.stubGlobal("navigator", { clipboard: { readText: () => Promise.resolve("  code#state \n"), writeText: () => Promise.resolve() } });
    const onType = vi.fn(() => true);
    render(<SignInSheet tabId="t1" agent="Claude" signIn={CODE} signInTab connected onType={onType} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Paste the code" }));
    await waitFor(() => expect(onType).toHaveBeenCalledWith("code#state"));
    expect(screen.getByRole("status").textContent).toContain("Claude is checking the code");
  });

  it("says when it went through, and Done finishes the tab", () => {
    const onFinish = vi.fn();
    render(<SignInSheet tabId="t1" agent="Claude" signIn={null} done signInTab connected onType={() => true} onFinish={onFinish} onClose={() => undefined} />);
    expect(screen.getByText("Signed in to Claude")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onFinish).toHaveBeenCalled();
  });

  it("types an Antigravity code, or the whole callback address, into the session as it is", async () => {
    const link = readSignIn(rows(...agyLoginFrame(80)))!;
    const onType = vi.fn(() => true);
    render(<SignInSheet tabId="t1" agent="Google Antigravity" signIn={link} signInTab connected onType={onType} onClose={() => undefined} />);
    expect(screen.getByText(/Approve on the page/)).toBeTruthy();
    const field = screen.getByLabelText("Code from the page") as HTMLInputElement;
    // The callback address is an https page of Google's, not the CLI's own listener: it is typed, not relayed.
    const callback = "https://antigravity.google/oauth-callback?code=made-up-code&state=MadeUp0State0123456789";
    fireEvent.change(field, { target: { value: callback } });
    fireEvent.click(screen.getByRole("button", { name: "Send to Google Antigravity" }));
    await waitFor(() => expect(onType).toHaveBeenCalledWith(callback));
    fireEvent.change(field, { target: { value: "made-up-code" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to Google Antigravity" }));
    await waitFor(() => expect(onType).toHaveBeenLastCalledWith("made-up-code"));
  });

  it("answers a choice the CLI asks before its link, once, while it waits", () => {
    const choice = readSelectPrompt(AGY_MENU, "Google Antigravity");
    const onChoose = vi.fn(() => true);
    const { rerender } = render(<SignInSheet tabId="t1" agent="Google Antigravity" signIn={null} signInTab choice={choice} connected onType={() => true} onChoose={onChoose} onClose={() => undefined} />);
    expect(screen.getByRole("status").textContent).toContain("Google Antigravity asks this first");
    fireEvent.click(screen.getByRole("button", { name: /Google OAuth/u }));
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ index: 0, label: "Google OAuth" }));
    expect(screen.getByRole("button", { name: /Use a Google Cloud project/u })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: /Google OAuth/u }));
    expect(onChoose).toHaveBeenCalledTimes(1);
    rerender(<SignInSheet tabId="t1" agent="Google Antigravity" signIn={readSignIn(AGY_LINK)} signInTab connected onType={() => true} onChoose={onChoose} onClose={() => undefined} />);
    expect(screen.getByRole("link").textContent).toContain("accounts.google.com");
  });

  it("offers to start again, or the other way in, once the sign-in ended without success", () => {
    const onRetry = vi.fn();
    render(<SignInSheet tabId="t1" agent="Codex" signIn={null} ended signInTab alternate="browser" connected onType={() => true} onRetry={onRetry} onClose={() => undefined} />);
    expect(screen.getByRole("alert").textContent).toContain("ended without signing in");
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(onRetry).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Sign in through the browser instead" }));
    expect(onRetry).toHaveBeenLastCalledWith(true);
  });
});

describe("NewTabSheet → Sign in to an agent", () => {
  const fetchMock = vi.fn();
  beforeEach(() => { vi.stubGlobal("fetch", fetchMock); });
  afterEach(() => {
    cleanup();
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it("lists each agent's login and opens a sign-in tab for the one picked", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        worktrees: [],
        cloud: [],
        sign_in: [
          { agent_id: "a1", signed_in: true, account: "me@example.com", alternate: "console" },
          { agent_id: "a2", signed_in: false, alternate: "browser" },
          { agent_id: "a3" },
        ],
      }),
    } as Response);
    const onPick = vi.fn();
    const agents = [
      { id: "a1", label: "Claude", modes: [] },
      { id: "a2", label: "Codex", modes: [] },
      { id: "a3", label: "Copilot", modes: [] },
    ];
    render(<NewTabSheet projectId="p1" agents={agents} shells={false} busy={false} onPick={onPick} onSendFile={() => undefined} onClose={() => undefined} />);
    const entry = await screen.findByRole("button", { name: /Sign in to an agent/ });
    expect(entry.textContent).toContain("1 not signed in");
    fireEvent.click(entry);
    expect(screen.getByText("Signed in as me@example.com")).toBeTruthy();
    expect(screen.getByText("Not signed in")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Sign in" })[0]);
    expect(onPick).toHaveBeenLastCalledWith("agent", agents[1], undefined, { sign_in: "default" });
    fireEvent.click(screen.getByRole("button", { name: "Use an Anthropic Console account instead" }));
    expect(onPick).toHaveBeenLastCalledWith("agent", agents[0], undefined, { sign_in: "alternate" });
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(onPick).toHaveBeenLastCalledWith("agent", agents[0], undefined, { sign_in: "default" });
  });

  it("says a CLI runs on the desktop's API key, which no login is missing", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        worktrees: [],
        cloud: [],
        sign_in: [
          { agent_id: "a1", signed_in: true, api_key: true },
          { agent_id: "a2", signed_in: true, account: "me@example.com" },
        ],
      }),
    } as Response);
    const agents = [
      { id: "a1", label: "Claude", modes: [] },
      { id: "a2", label: "Codex", modes: [] },
    ];
    render(<NewTabSheet projectId="p1" agents={agents} shells={false} busy={false} onPick={vi.fn()} onSendFile={() => undefined} onClose={() => undefined} />);
    const entry = await screen.findByRole("button", { name: /Sign in to an agent/ });
    expect(entry.textContent).not.toContain("not signed in");
    fireEvent.click(entry);
    expect(screen.getByText("Uses an API key")).toBeTruthy();
    expect(screen.getByText("Signed in as me@example.com")).toBeTruthy();
    // Signing in is still offered: the CLI's own login stays the user's.
    expect(screen.getAllByRole("button", { name: "Sign in again" })).toHaveLength(2);
  });

  it("says when the desktop's API key is out of budget", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        worktrees: [],
        cloud: [],
        sign_in: [{ agent_id: "a1", signed_in: true, api_key: true, api_budget_reached: true }],
      }),
    } as Response);
    const agents = [{ id: "a1", label: "Claude", modes: [] }];
    render(<NewTabSheet projectId="p1" agents={agents} shells={false} busy={false} onPick={vi.fn()} onSendFile={() => undefined} onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: /Sign in to an agent/ }));
    expect(screen.getByText("API budget reached")).toBeTruthy();
    expect(screen.queryByText("Uses an API key")).toBeNull();
  });
});
