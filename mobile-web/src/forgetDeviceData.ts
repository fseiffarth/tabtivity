/**
 * Everything this phone keeps of the desktop it was paired with, forgotten at
 * once — the one thing to call when the host definitely no longer knows this
 * device (`resumeAuth`'s `unpaired`, a rejected renewal, or no device key left
 * to sign with). A lost, revoked phone otherwise keeps its covers (pictures and
 * PDF first pages), its markup layers (marks, with the PDF's words they were
 * anchored to), unsent drafts, held prompts and what the files library
 * remembers (favorites, recents, folder colours, file cards and the folders it
 * stood in, all by file and folder name), and the slash commands typed into the
 * composer (with their arguments), the Projects list's group names, in
 * IndexedDB and localStorage — and the
 * desktop switcher's list of linked desktops and their names (`shell/`), and
 * the sealed offline files with their key pair (`offline/store.ts`).
 *
 * Never for an offline or timed-out phone: that one is still paired, and only
 * a rejection of the device's own identity is an answer. Each store is emptied
 * on its own, and one that cannot be reached does not keep the others.
 */
import { forgetDrafts } from "./drafts";
import { forgetFiles } from "./filesPlace";
import { forgetLastPlace } from "./lastPlace";
import { forgetMarkupPages } from "./markup/lastPage";
import { forgetLayers } from "./markup/store";
import { forgetNewTabPlaces } from "./newTabDefault";
import { forgetSlashCommands } from "./slashCommands";
import { forgetHeld } from "./terminal/heldPrompts";
import { forgetCovers } from "./thumbs";
import { forgetOffline } from "./offline/store";
import { forgetLinkedDesktops } from "./shell/linkedDesktops";
import { forgetProjectSorting } from "./projectGroups";
import { forgetRecentProjects } from "./wheel/recentProjects";
import { forgetWheelData } from "./wheel/wheelCache";
import { forgetScreenCache } from "./screenCache";

export async function forgetDeviceData(): Promise<void> {
  forgetLastPlace();
  forgetDrafts();
  forgetHeld();
  forgetFiles();
  forgetSlashCommands();
  forgetLinkedDesktops();
  forgetProjectSorting();
  forgetNewTabPlaces();
  forgetRecentProjects();
  forgetWheelData();
  forgetScreenCache();
  forgetMarkupPages();
  await Promise.allSettled([forgetCovers(), forgetLayers(), forgetOffline()]);
}
