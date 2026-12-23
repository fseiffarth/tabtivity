/** The phone composer's "From the desktop": the images offered, and one copied
 * into the inbox. */
import { invoke } from "@tauri-apps/api/core";
import { useProjectsStore } from "../../../stores/projects";
import { BOX_SCOPE_PREFIX, boxMembersOfScope, useBoxesStore } from "../../../stores/boxes";
import { ASSISTANT_SCOPE } from "../../../lib/assistant";
import type { DesktopResponse, DesktopImage, InboxAttachment } from "./protocol";
import { mobileScope } from "./scope";

// ── Composer + → From the desktop ────────────────────────────────────────────
// The phone lists what this desktop would copy into the project inbox and
// names one entry by its opaque id. Both calls need the project to be one the
// phone may reach at all; the backend command does the folder scan, the
// clipboard read and the inbox write, and answers a refusal with a wire code
// the phone maps to a sentence.

export async function desktopImagesFor(projectId: string): Promise<DesktopResponse> {
  if (!mobileScope(projectId)) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  return { status: "desktop_images", images: await invoke<DesktopImage[]>("mobile_desktop_images") };
}

export async function attachDesktopImage(projectId: string, imageId: string, chat?: string, member?: string): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  // A Tabby chat's image lands in the chat's own folder, named by its uid (the
  // sidecar's `drop_box`). Any other scope with no folder on this machine (a
  // VM project without a mirror) has no inbox: an empty path would be written
  // relative to the app's own working directory.
  const chatUid = scope.id === ASSISTANT_SCOPE ? chat : undefined;
  if (!scope.cwd && !chatUid) return { status: "error", code: "project_ineligible", message: "Project folder is unavailable" };
  // A box tab the desktop started in a member's root has its drop box there
  // (the sidecar's `drop_box`): the member is named by its project id and
  // resolved here from the live stores, so a root that is no member of this
  // box is refused rather than written to.
  let projectDir = scope.cwd;
  if (member !== undefined) {
    const place = scope.id.startsWith(BOX_SCOPE_PREFIX)
      ? boxMembersOfScope(scope.id, useBoxesStore.getState().boxes, useProjectsStore.getState().projects).find((entry) => entry.id === member)
      : undefined;
    if (!place) return { status: "error", code: "project_ineligible", message: "Project folder is unavailable" };
    projectDir = place.dir;
  }
  try {
    const attachment = await invoke<InboxAttachment>("mobile_attach_desktop_image", {
      projectDir,
      chatUid,
      imageId,
    });
    return { status: "attached", attachment };
  } catch (error) {
    const code = typeof error === "string" && /^[a-z_]+$/.test(error) ? error : "write_failed";
    return { status: "error", code, message: "The image could not be copied into the project inbox" };
  }
}
