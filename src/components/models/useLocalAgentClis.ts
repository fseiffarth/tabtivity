import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AGENT_REGISTRY_CHANGED_EVENT } from "../../lib/agents/agentRegistry";
import { listLocalDrivers } from "../../lib/agents/localDrivers";
import type { InstallShellKind } from "../../lib/installCommand";
import { useT } from "../../lib/i18n";
import { useAgentInstaller, type AgentInstaller } from "../../hooks/useAgentInstaller";

/** One agent CLI that can drive a local Ollama model. */
export interface LocalAgentCli {
  /** The registry id (`find_spec`), the Manage CLIs installer's key. */
  id: string;
  label: string;
  installed: boolean;
  shellKind: InstallShellKind;
}

export interface LocalAgentClis {
  /** Null until the first read answers. */
  rows: LocalAgentCli[] | null;
  installer: AgentInstaller;
  /** Install one through Manage CLIs' fenced installer; re-reads on success. */
  install: (id: string) => Promise<boolean>;
}

/** The slice of the backend `AgentInfo` (`list_agents`) this reads. */
interface RegistryRow {
  id: string;
  installed: boolean;
  shell_kind: InstallShellKind;
}

/**
 * The local-model CLIs: every `list_local_drivers` row (OpenCode, Pi, Claude
 * Code, Codex, Droid, OpenClaw, Cline — read with no model, so none is
 * filtered out) plus Mistral Vibe, which keeps its own launch path and so is
 * not a driver (`docs/install_fence_plan.md` decision 4), each with whether
 * the registry finds it installed (Tabtivity's own install, or the user's own
 * copy such as `~/.local/bin/vibe`). Every driver id is a registry id, so
 * Install is the Manage CLIs installer, `install_agent(id)`. Follows installs
 * made anywhere (`AGENT_REGISTRY_CHANGED_EVENT`).
 */
export function useLocalAgentClis(): LocalAgentClis {
  const t = useT();
  const installer = useAgentInstaller();
  const [rows, setRows] = useState<LocalAgentCli[] | null>(null);

  const read = useCallback(
    (live: { current: boolean }) => {
      void Promise.all([
        listLocalDrivers(null).catch(() => []),
        invoke<RegistryRow[]>("list_agents").catch(() => [] as RegistryRow[]),
      ]).then(([driverRows, agentRows]) => {
        if (!live.current) return;
        // An older or stubbed backend may answer with nothing: an empty list.
        const drivers = Array.isArray(driverRows) ? driverRows : [];
        const agents = Array.isArray(agentRows) ? agentRows : [];
        const known = new Map(agents.map((a) => [a.id, a]));
        const entries = [...drivers.map((d) => ({ id: d.id, label: d.label })), { id: "vibe", label: t("localClis.vibeLabel") }];
        setRows(
          entries.flatMap(({ id, label }) => {
            const spec = known.get(id);
            // A CLI the registry does not know has no installer to offer.
            return spec ? [{ id, label, installed: spec.installed, shellKind: spec.shell_kind }] : [];
          }),
        );
      });
    },
    [t],
  );

  useEffect(() => {
    const live = { current: true };
    const onRegistry = () => read(live);
    onRegistry();
    window.addEventListener(AGENT_REGISTRY_CHANGED_EVENT, onRegistry);
    return () => {
      live.current = false;
      window.removeEventListener(AGENT_REGISTRY_CHANGED_EVENT, onRegistry);
    };
  }, [read]);

  const install = installer.install;
  return { rows, installer, install };
}
