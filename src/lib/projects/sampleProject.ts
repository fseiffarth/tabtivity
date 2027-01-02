/**
 * **Try it on a practice page** (How to start → What next): makes the sample
 * project (`create_sample_project`, or finds the one made before), brings it
 * to the front, opens a tab of the user's default agent in it when there is
 * none yet, and opens its start page in Mark up.
 *
 * Without a default agent no tab is opened: the Mark up bar says an agent tab
 * is missing, which is clearer than a tab of a CLI that is not installed.
 */
import { invoke } from "@tauri-apps/api/core";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { hydrateScopeFromDisk, useTabsStore } from "../../stores/tabs";
import { resolveProjectDirectory, type ProjectEntry } from "../../types";
import { agentBinForId } from "../agents/agentClis";
import { newAgentTabForDraft } from "../agents/prompt/newTab";
import type { TranslationKey } from "../i18n";
import { openMarkup } from "../viewers/markups";

interface SampleProject {
  project: ProjectEntry;
  existing: boolean;
  file: string;
}

export async function openSampleProject(t: (key: TranslationKey) => string): Promise<void> {
  const { project, file } = await invoke<SampleProject>("create_sample_project");
  const projects = useProjectsStore.getState();
  if (projects.projects.some((entry) => entry.id === project.id)) await projects.setActive(project.id);
  else await projects.addProject(project);

  // Its saved tabs first: a tab added before they are back would stand for the
  // whole scope, and they would never come.
  await hydrateScopeFromDisk(project.id, resolveProjectDirectory(project));
  const settings = useSettingsStore.getState().settings;
  const agent = settings?.default_agent_cmd?.trim();
  const tabs = useTabsStore.getState();
  if (agent && !(tabs.tabsByScope[project.id] ?? []).some((tab) => tab.kind === "agent")) {
    const { tab } = newAgentTabForDraft({
      agent: agentBinForId(agent),
      customAgents: settings?.custom_agents ?? [],
      cwd: resolveProjectDirectory(project),
      t,
    });
    tabs.addTabToScope(project.id, tab);
  }
  openMarkup(project.id, file);
}
