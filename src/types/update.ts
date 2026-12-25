/**
 * The wire contract for "check for a new Tabtivity" (`commands::app_update`).
 *
 * Nothing here is persisted — every field is re-read from GitHub on each check.
 * Note what is *absent*: the frontend never sends a URL or a path back. It
 * asks to download, and asks to install what was downloaded; the backend keeps
 * both, so a compromised renderer cannot nominate a file to fetch or run.
 */

/** How the *running* build can apply an update — not which artifact exists. */
export type InstallKind =
  /** Linux AppImage: the running file is swapped, then the user restarts. */
  | "appimage"
  /** Windows: the NSIS installer runs and offers to close Tabtivity first. */
  | "nsis"
  /** macOS: the disk image opens for a drag into Applications. */
  | "dmg"
  /** Linux `.deb` install: `apt` installs the download in a terminal tab. */
  | "deb"
  /** Downloadable, but the last step is the user's (a build of one's own). */
  | "manual"
  /** A server: the administrator updates its package; nothing is downloaded. */
  | "server";

export interface UpdateAsset {
  name: string;
  url: string;
  size: number;
}

export interface UpdateCheck {
  /** The running version. */
  current: string;
  /** The latest published version, tag normalized (`v0.1.53` → `0.1.53`). */
  latest: string | null;
  tag: string | null;
  /** The release's title, when it has one beyond the tag. */
  name: string | null;
  /** The release body as markdown, rendered here as plain text. */
  notes: string | null;
  publishedAt: string | null;
  /** Always a `github.com` release page — never a URL taken from the JSON. */
  htmlUrl: string;
  updateAvailable: boolean;
  /** The short commit the running build was compiled from; null outside git. */
  buildCommit: string | null;
  /** The commit the latest release was built from (read off its notes). */
  releaseCommit: string | null;
  /**
   * Same version number as the latest release but compiled from other code (a
   * local or dev package: the number only moves when a push lands). Then
   * `updateAvailable` is true too — installing the release replaces it.
   */
  otherBuild: boolean;
  /** Only set when something newer exists *and* this platform got an artifact. */
  asset: UpdateAsset | null;
  installKind: InstallKind;
}

/** What a finished download left staged, by name — never by path. */
export interface StagedUpdate {
  name: string;
  version: string;
  installKind: InstallKind;
  bytes: number;
}

export interface InstallOutcome {
  /** The user must restart Tabtivity for the update to take effect. */
  restartRequired: boolean;
  /** An external installer was launched and now owns the rest. */
  installerLaunched: boolean;
  /** Where the artifact sits, for the manual case's "downloaded to …" line. */
  path: string;
  /** A line to run in a visible terminal tab that finishes the install. */
  command?: string | null;
}

/** Payload of the `app-update-progress` event. */
export interface UpdateProgress {
  received: number;
  total: number | null;
}
