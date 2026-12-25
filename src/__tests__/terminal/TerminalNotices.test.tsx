/**
 * What the terminal writes into its own pane — the program ended, the launch
 * failed, a launch declined on a machine tagged as a cluster login node — in
 * the user's language, the English word for word as it always read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { installXtermLayout } from "../helpers/realXterm";

const { invoke, writes, bus } = vi.hoisted(() => ({
  invoke: vi.fn((..._a: unknown[]): Promise<unknown> => Promise.resolve(undefined)),
  writes: [] as string[],
  bus: { exit: null as (() => void) | null },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("../../lib/terminal/terminalBus", () => ({
  onTerminalOutput: () => () => {},
  onTerminalReplay: () => () => {},
  onTerminalReady: () => () => {},
  onTerminalExit: (_id: string, h: () => void) => {
    bus.exit = h;
    return () => {};
  },
}));
vi.mock("@xterm/xterm", async (original) => {
  const { Terminal } = await original<typeof import("@xterm/xterm")>();
  return {
    Terminal: class extends Terminal {
      write(data: string | Uint8Array, done?: () => void) {
        writes.push(String(data));
        super.write(data, done);
      }
    },
  };
});
vi.mock("../../stores/settings", () => {
  const state = { settings: { color_scheme: "dark" } };
  return {
    useSettingsStore: Object.assign((sel: (s: object) => unknown) => sel(state), { getState: () => state }),
    resolveTheme: (s: string) => s,
  };
});

import "../../lib/i18n/all";
import { useI18nStore, type Language } from "../../lib/i18n";
import { TerminalView } from "../../components/terminal/TerminalView";
import { HPC_GUARD } from "../../lib/remote/hpc/hpcGuard";
import { useHpcGuardStore } from "../../stores/remote/hpc/hpcGuardPrompt";

const written = () => writes.join("");

async function mount() {
  await act(async () => {
    render(<TerminalView id="p:notice" cmd="bash" cwd="/p" visible focused={false} />);
  });
}

/** Mount against a backend whose `pty_spawn` refuses with `error`. */
async function mountRefused(error: unknown) {
  invoke.mockImplementation((cmd: unknown) => (cmd === "pty_spawn" ? Promise.reject(error) : Promise.resolve(undefined)));
  await mount();
}

/** Each notice as the pane shows it, by language. */
const EXPECTED: Record<Language, { exited: string; spawn: string; hpc: string }> = {
  en: {
    exited: "\r\n\x1b[33m[process exited]\x1b[0m\r\n",
    spawn: "\r\n\x1b[31m[spawn error: Error: boom]\x1b[0m\r\n",
    hpc: "\r\n\x1b[33m[alice@login.example.org:22 is tagged as a cluster login node, so this tab did not connect.\r\n"
      + "Connect the project from its pill to open tabs on it.]\x1b[0m\r\n",
  },
  de: {
    exited: "[Prozess beendet]",
    spawn: "[Startfehler: Error: boom]",
    hpc: "[alice@login.example.org:22 ist als Cluster-Login-Knoten markiert, daher hat sich dieser Tab nicht verbunden.\r\nVerbinde das Projekt über seine Pille,",
  },
  es: {
    exited: "[proceso finalizado]",
    spawn: "[error al iniciar: Error: boom]",
    hpc: "[alice@login.example.org:22 está marcada como nodo de acceso de un clúster, así que esta pestaña no se ha conectado.\r\nConecta el proyecto desde su píldora",
  },
  fr: {
    exited: "[processus terminé]",
    spawn: "[erreur de lancement : Error: boom]",
    hpc: "[alice@login.example.org:22 est étiquetée comme nœud de connexion d'un cluster, cet onglet ne s'est donc pas connecté.\r\nConnectez le projet depuis sa pastille",
  },
  it: {
    exited: "[processo terminato]",
    spawn: "[errore di avvio: Error: boom]",
    hpc: "[alice@login.example.org:22 è etichettata come nodo di accesso di un cluster, quindi questa scheda non si è connessa.\r\nConnetti il progetto dalla sua pillola",
  },
};

describe("the terminal's own notices", () => {
  let restoreLayout: () => void;
  beforeEach(() => {
    restoreLayout = installXtermLayout({ pane: { width: 800, height: 600 } });
    writes.length = 0;
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
    useI18nStore.getState().setLangLocal("en");
    restoreLayout();
  });

  it.each(Object.keys(EXPECTED) as Language[])("speaks %s", async (lang) => {
    useI18nStore.getState().setLangLocal(lang);
    const expected = EXPECTED[lang];

    await mount();
    act(() => bus.exit!());
    expect(written()).toContain(expected.exited);
    cleanup();

    await mountRefused(new Error("boom"));
    expect(written()).toContain(expected.spawn);
    cleanup();

    const drop = useHpcGuardStore.getState().registerHost();
    await mountRefused(new Error(`${HPC_GUARD} connect alice@login.example.org:22`));
    await vi.waitFor(() => expect(useHpcGuardStore.getState().pending).not.toBeNull());
    await act(async () => useHpcGuardStore.getState().cancel());
    drop();
    expect(written()).toContain(expected.hpc);
  });

  it("speaks a language switched to while the program runs, without relaunching it", async () => {
    await mount();
    act(() => useI18nStore.getState().setLangLocal("de"));
    act(() => bus.exit!());
    expect(written()).toContain("[Prozess beendet]");
    // The switch re-rendered the pane, it did not relaunch its program.
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "pty_spawn")).toHaveLength(1);
  });
});
