import { describe, expect, it, vi } from "vitest";
// @ts-expect-error node:child_process has no type declarations in this project (no @types/node)
import { spawnSync } from "node:child_process";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error node:os has no type declarations in this project (no @types/node)
import { tmpdir } from "node:os";
// @ts-expect-error node:path has no type declarations in this project (no @types/node)
import { join } from "node:path";
import {
  containerBuildShell,
  customInstallShell,
  installShellCommand,
  intelMacNote,
  NODE_INSTALL,
  nodeInstall,
  tailscaleInstall,
  withCommandLineTools,
  withHomebrew,
} from "../../lib/installCommand";

const host = vi.hoisted(() => ({ mac: false, windows: false }));
vi.mock("../../lib/platform", async (orig) => ({
  ...(await orig<typeof import("../../lib/platform")>()),
  get IS_HOST_MAC() {
    return host.mac;
  },
  get IS_HOST_WINDOWS() {
    return host.windows;
  },
}));

// Node's own `process`, undeclared here as the imports above are.
const onWindows = (globalThis as unknown as { process: { platform: string } }).process.platform === "win32";

describe("containerBuildShell", () => {
  it("builds the container image through PowerShell on Windows, never cmd.exe", () => {
    expect(containerBuildShell(true)).toBe("powershell");
    expect(installShellCommand(containerBuildShell(true))).toBe("powershell.exe");
  });

  it("keeps bash elsewhere", () => {
    expect(containerBuildShell(false)).toBe("bash");
  });
});

describe("installShellCommand", () => {
  it("selects Bash explicitly for Bash installers", () => {
    expect(installShellCommand("bash")).toBe("/bin/bash");
  });

  it("selects PowerShell explicitly for PowerShell installers", () => {
    expect(installShellCommand("powershell")).toBe("powershell.exe");
  });

  it("leaves shell-neutral commands on the default shell", () => {
    expect(installShellCommand("default")).toBe("");
  });
});

describe("customInstallShell", () => {
  it("sends PowerShell syntax to PowerShell on Windows", () => {
    expect(customInstallShell("irm https://example.test/install.ps1 | iex", true)).toBe("powershell");
    expect(customInstallShell("$env:PATH += ';x'", true)).toBe("powershell");
  });

  it("keeps npm, pip and friends on the default shell", () => {
    expect(customInstallShell("npm install -g some-cli", true)).toBe("default");
  });

  it("never picks PowerShell off Windows", () => {
    expect(customInstallShell("irm https://example.test/install.ps1 | iex", false)).toBe("default");
  });
});

describe("nodeInstall", () => {
  const t = (key: string) => key;

  it("gets Apple's Command Line Tools first on a Mac, and only there", () => {
    const mac = nodeInstall("macos", t);
    expect(mac.shellKind).toBe("bash");
    expect(mac.command.endsWith(`} && ${NODE_INSTALL.macos.command}`)).toBe(true);
    expect(mac.command).toContain("xcode-select --install; echo 'install.macToolsWait'; until clt");
    expect(nodeInstall("linux", t)).toBe(NODE_INSTALL.linux);
    expect(nodeInstall("windows", t)).toBe(NODE_INSTALL.windows);
  });

  it("is one typed line that no history expansion or quote in the note can break", () => {
    const line = withCommandLineTools("next", "c'est l'outil");
    expect(line).toContain(`echo 'c'\\''est l'\\''outil'`);
    expect(line).not.toMatch(/[!\n]/);
  });
});

describe("withHomebrew", () => {
  it("never runs Homebrew's installer on an Intel Mac: it says why and stops", () => {
    const line = withHomebrew("brew install x", "Intel: l'outil");
    expect(line).toContain('if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then arch -arm64 /bin/bash -c ');
    expect(line).toContain("else echo 'Intel: l'\\''outil'; false; fi; }; } && {");
    expect(line).toContain(" brew install x; }");
    expect(line).not.toMatch(/[!\n]/);
  });

  it("carries the note in words by default", () => {
    expect(withHomebrew("brew install x")).toContain("echo 'Homebrew");
  });

  it("names the tool's own official route on an Intel Mac", () => {
    for (const tool of ["tmux", "gh", "glab", "mactex", "openvpn"] as const) {
      expect(intelMacNote(tool), tool).toMatch(/^Homebrew .*https:\/\//);
    }
  });

  // The typed line itself, in a real shell with stand-ins for the Mac's tools.
  it.skipIf(onWindows)("asks the processor, not the shell, and runs brew as arm64 under Rosetta", () => {
    const run = (tools: Record<string, string>) => {
      const dir = mkdtempSync(join(tmpdir(), "brew-"));
      for (const [name, body] of Object.entries(tools)) {
        writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      }
      // No stdin and an empty home: with a socket there, as Node gives it, bash
      // takes itself for a remote login and reads ~/.bashrc, which on CI's Macs
      // puts the real brew on PATH.
      const { stdout, status, signal, error, stderr } = spawnSync("/bin/bash", ["-c", withHomebrew("brew install x", "no route")], {
        env: { PATH: dir, HOME: dir },
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
      });
      rmSync(dir, { recursive: true, force: true });
      // `why` is what a failure on a machine out of reach has to say.
      return { stdout, status, why: JSON.stringify({ stdout, stderr, status, signal, error: error && String(error) }) };
    };
    // Intel without brew: the note, and nothing is run.
    const intel = run({ sysctl: "exit 1" });
    expect(intel.stdout, intel.why).toBe("no route\n");
    expect(intel.status, intel.why).not.toBe(0);
    // Intel with brew: the command as usual.
    const intelBrew = run({ sysctl: "exit 1", brew: 'echo "brew $*"' });
    expect(intelBrew.stdout, intelBrew.why).toBe("brew install x\n");
    // Apple silicon under Rosetta with brew elsewhere on PATH: left alone.
    const rosetta = run({ sysctl: "echo 1", brew: 'echo "brew $*"' });
    expect(rosetta.stdout, rosetta.why).toBe("brew install x\n");
  });
});

describe("the Node install line", () => {
  it("makes the version it installs nvm's default, on Linux and macOS", () => {
    for (const os of ["linux", "macos"] as const) {
      expect(NODE_INSTALL[os].command).toMatch(/nvm install --lts && nvm alias default "\$\(nvm current\)"$/);
    }
  });
});

describe("tailscaleInstall", () => {
  const on = (mac: boolean, windows: boolean) => {
    host.mac = mac;
    host.windows = windows;
    const line = tailscaleInstall();
    host.mac = false;
    host.windows = false;
    return line;
  };

  it("runs Tailscale's script on Linux, stopping on a failed download", () => {
    expect(on(false, false)).toEqual({
      command: 's=$(if command -v curl >/dev/null; then curl -fsSL https://tailscale.com/install.sh; else wget -qO- https://tailscale.com/install.sh; fi) && sh -c "$s" && sudo tailscale up --operator="$(id -un)"',
      shellKind: "bash",
    });
  });

  it("installs Tailscale's own package on a Mac and opens the app", () => {
    expect(on(true, false)).toEqual({
      command: 'd=$(mktemp -d) && curl -fL -o "$d/Tailscale.pkg" https://pkgs.tailscale.com/stable/Tailscale-latest-macos.pkg && sudo installer -pkg "$d/Tailscale.pkg" -target / && open /Applications/Tailscale.app',
      shellKind: "bash",
    });
  });

  it("uses winget on Windows", () => {
    expect(on(false, true)).toEqual({
      command: "winget install --id Tailscale.Tailscale -e --source winget",
      shellKind: "default",
    });
  });
});
