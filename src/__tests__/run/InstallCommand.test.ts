import { describe, expect, it } from "vitest";
import {
  containerBuildShell,
  customInstallShell,
  installShellCommand,
  NODE_INSTALL,
  nodeInstall,
  withCommandLineTools,
} from "../../lib/installCommand";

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
