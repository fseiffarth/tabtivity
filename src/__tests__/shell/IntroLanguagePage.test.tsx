/**
 * The intro's Language & look page: a fresh install starts on the computer's
 * language, once and never over a language that is set or picked; language and
 * theme are saved through the settings store and apply at once.
 */
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn(async () => {}) }));

import { LanguagePage } from "../../components/layout/intro/LanguagePage";
import { detectLanguage, resetLanguagePreselection } from "../../components/layout/intro/introLanguage";
import { applyLanguage, LANGUAGES, loadDict, useI18nStore } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings";
import { THEMES, type Settings } from "../../types";

let disk: Partial<Settings>;
let patches: Partial<Settings>[];
/** Answers `patch_settings` like the backend: merge, return the whole. */
function savePatch(cmd: string, args?: { patch: Partial<Settings> }) {
  if (cmd !== "patch_settings" || !args) throw new Error(`unmocked ${cmd}`);
  patches.push(args.patch);
  disk = { ...disk, ...args.patch };
  return disk;
}
const speak = (...tags: string[]) => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(tags);
  vi.spyOn(navigator, "language", "get").mockReturnValue(tags[0]);
};
const start = (settings: Partial<Settings>) => {
  disk = settings;
  useSettingsStore.setState({ settings: settings as Settings, loaded: true });
};
const pressed = (group: number) =>
  Array.from(screen.getAllByRole("group")[group].querySelectorAll('[aria-pressed="true"]')).map((b) => b.textContent);
const pick = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const settle = () => act(async () => {});
const NOTE = /language of your computer/;

describe("detectLanguage", () => {
  it("takes the first supported entry by its base language", () => {
    expect(detectLanguage(["de-AT", "en"])).toBe("de");
    expect(detectLanguage(["ja-JP", "FR-ca", "de"])).toBe("fr");
    expect(detectLanguage(["it_IT.UTF-8"])).toBe("it");
  });
  it("answers null when nothing matches", () => {
    expect(detectLanguage(["ja", "C", "", undefined])).toBeNull();
    expect(detectLanguage([])).toBeNull();
    expect(detectLanguage(["den"])).toBeNull();
  });
});

describe("LanguagePage", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetLanguagePreselection();
    applyLanguage("en");
    patches = [];
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string, args?: { patch: Partial<Settings> }) => savePatch(cmd, args));
    speak("en-US");
    start({});
    await loadDict("de");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    applyLanguage("en");
  });

  it("offers every language in its own tongue and every theme, with the live ones picked", async () => {
    render(<LanguagePage firstRun={false} />);
    await settle();
    const [languages, themes] = screen.getAllByRole("group");
    expect(Array.from(languages.querySelectorAll("button")).map((b) => b.textContent)).toEqual(LANGUAGES.map((l) => l.label));
    expect(themes.querySelectorAll("button")).toHaveLength(THEMES.length);
    expect(pressed(0)).toEqual(["English"]);
    expect(pressed(1)).toEqual(["Light Lavender"]);
    expect(patches).toEqual([]);
  });

  it("applies the computer's language once on a fresh install, and says so", async () => {
    speak("de-AT", "en");
    const { unmount } = render(
      <StrictMode>
        <LanguagePage firstRun />
      </StrictMode>,
    );
    await waitFor(() => expect(pressed(0)).toEqual(["Deutsch"]));
    expect(await screen.findByText(/Sprache deines Computers/)).toBeTruthy();
    expect(patches).toEqual([{ language: "de" }]);

    // Paging away and back keeps the note and writes nothing more.
    unmount();
    render(<LanguagePage firstRun />);
    await settle();
    expect(await screen.findByText(/Sprache deines Computers/)).toBeTruthy();
    expect(patches).toHaveLength(1);
  });

  it("never re-applies it after the user picked another", async () => {
    speak("de-AT");
    const { unmount } = render(<LanguagePage firstRun />);
    await waitFor(() => expect(pressed(0)).toEqual(["Deutsch"]));
    pick("English");
    await waitFor(() => expect(pressed(0)).toEqual(["English"]));
    expect(screen.queryByText(NOTE)).toBeNull();
    unmount();
    render(<LanguagePage firstRun />);
    await settle();
    expect(pressed(0)).toEqual(["English"]);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(patches).toEqual([{ language: "de" }, { language: "en" }]);
  });

  it("lets a pick made while the preselection is still being written win", async () => {
    speak("de-AT");
    let release = () => {};
    invoke.mockImplementationOnce(async (cmd: string, args?: { patch: Partial<Settings> }) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return savePatch(cmd, args);
    });
    render(<LanguagePage firstRun />);
    pick("Italiano");
    await settle();
    await act(async () => release());
    await waitFor(() => expect(pressed(0)).toEqual(["Italiano"]));
    expect(patches).toEqual([{ language: "de" }, { language: "it" }]);
  });

  it("leaves a set language, a reopened wizard and an unsupported computer alone", async () => {
    speak("de-AT");
    start({ language: "fr" });
    const set = render(<LanguagePage firstRun />);
    await settle();
    set.unmount();

    resetLanguagePreselection();
    start({});
    const reopened = render(<LanguagePage firstRun={false} />);
    await settle();
    reopened.unmount();

    speak("ja-JP");
    render(<LanguagePage firstRun />);
    await settle();
    expect(patches).toEqual([]);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("waits for the settings before it preselects", async () => {
    speak("de");
    useSettingsStore.setState({ settings: null, loaded: false });
    render(<LanguagePage firstRun />);
    await settle();
    expect(patches).toEqual([]);
    act(() => start({}));
    await waitFor(() => expect(patches).toEqual([{ language: "de" }]));
  });

  it("saves the picked theme and applies it to the app", async () => {
    render(<LanguagePage firstRun={false} />);
    pick("Soft Dark");
    await waitFor(() => expect(pressed(1)).toEqual(["Soft Dark"]));
    expect(patches).toEqual([{ color_scheme: "soft_dark" }]);
    expect(document.documentElement.getAttribute("data-theme")).toBe("soft_dark");
  });

  it("shows a failed write and keeps the old language", async () => {
    invoke.mockRejectedValue("settings.json is read-only");
    render(<LanguagePage firstRun={false} />);
    pick("Deutsch");
    expect((await screen.findByRole("alert")).textContent).toContain("read-only");
    expect(useI18nStore.getState().lang).toBe("en");
    expect(pressed(0)).toEqual(["English"]);
  });
});
