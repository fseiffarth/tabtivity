/**
 * Tabtivity's shared line-icon set — the replacement for colour emoji in the
 * chrome. Same rounded `currentColor` outline as {@link SaveIcon} /
 * {@link PrinterIcon} / the edge-rail icons (24-grid, 1.4 stroke), so every
 * icon follows the theme, dims with its row, and reads as one family.
 *
 * Sized in `em` by default, so an icon drops into the spot a glyph held and
 * scales with that spot's `font-size` the way the glyph did. Each is
 * `aria-hidden`: the control around it carries the accessible name.
 */
import type { ReactNode, SVGProps } from "react";

export interface IconProps {
  className?: string;
  /** Width and height; any CSS length. Defaults to a glyph-sized 1.2em. */
  size?: number | string;
}

function Frame({ className, size = "1.2em", children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      className={className ? `app-icon ${className}` : "app-icon"}
      style={{ verticalAlign: "-0.2em", flexShrink: 0 }}
      aria-hidden="true"
      focusable="false"
    >
      <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </g>
    </svg>
  );
}

/** A page with a folded corner — the base every file icon draws on. */
const PAGE = (
  <>
    <path d="M6 3.5h8l4.5 4.5v12.5H6z" />
    <path d="M14 3.5V8h4.5" />
  </>
);

export function FolderIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M3.5 6.5a1.5 1.5 0 011.5-1.5h4l2 2h8a1.5 1.5 0 011.5 1.5v9.5a1.5 1.5 0 01-1.5 1.5H5a1.5 1.5 0 01-1.5-1.5z" />
    </Frame>
  );
}

export function PageIcon(p: IconProps) {
  return <Frame {...p}>{PAGE}</Frame>;
}

/** Source code: a page with angle brackets. */
export function FileCodeIcon(p: IconProps) {
  return (
    <Frame {...p}>
      {PAGE}
      <path d="M10 12.5l-2 2 2 2" />
      <path d="M14 12.5l2 2-2 2" />
    </Frame>
  );
}

/** Prose / markup: a page with text lines. */
export function FileTextIcon(p: IconProps) {
  return (
    <Frame {...p}>
      {PAGE}
      <path d="M9 12h6" />
      <path d="M9 15h6" />
      <path d="M9 18h3.5" />
    </Frame>
  );
}

/** Structured data (JSON): a page with braces. */
export function FileDataIcon(p: IconProps) {
  return (
    <Frame {...p}>
      {PAGE}
      <path d="M10.5 11.5c-.9 0-1.4 .5-1.4 1.3v.9c0 .5-.4 .9-.9 .9 .5 0 .9 .4 .9 .9v.9c0 .8 .5 1.3 1.4 1.3" />
      <path d="M13.5 11.5c.9 0 1.4 .5 1.4 1.3v.9c0 .5 .4 .9 .9 .9-.5 0-.9 .4-.9 .9v.9c0 .8-.5 1.3-1.4 1.3" />
    </Frame>
  );
}

/** Image: a page with a sun and a hill. */
export function FileImageIcon(p: IconProps) {
  return (
    <Frame {...p}>
      {PAGE}
      <circle cx="10" cy="12" r="1.2" />
      <path d="M8 18.5l3-3 2 2 1.5-1.5 2 2" />
    </Frame>
  );
}

/** Shell script: a page with a prompt. */
export function FileTerminalIcon(p: IconProps) {
  return (
    <Frame {...p}>
      {PAGE}
      <path d="M8.5 13l2.5 2-2.5 2" />
      <path d="M12.5 17.5h3" />
    </Frame>
  );
}

/** Presentation (a deck): a projection screen on its stand, a play mark on it. */
export function FileDeckIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3" y="3.5" width="18" height="12.5" rx="1.5" />
      <path d="M10.3 7.3v5.4l4.4-2.7z" />
      <path d="M12 16v3" />
      <path d="M8.5 21l3.5-2 3.5 2" />
    </Frame>
  );
}

/** Bibliography / references: a closed book. */
export function BookIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M5 5.5a2 2 0 012-2h12v14H7a2 2 0 00-2 2z" />
      <path d="M5 19.5a2 2 0 002 2h12v-4" />
      <path d="M9 7.5h6" />
    </Frame>
  );
}

export function SearchIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5" />
    </Frame>
  );
}

/** A speech bubble — comments, notes, chat. */
export function CommentIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4.5 6A1.5 1.5 0 016 4.5h12A1.5 1.5 0 0119.5 6v9a1.5 1.5 0 01-1.5 1.5h-8l-4 3.5v-3.5A1.5 1.5 0 014.5 15z" />
    </Frame>
  );
}

/** A speech bubble with ＋ — a new conversation (the old one kept). */
export function NewChatIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4.5 6A1.5 1.5 0 016 4.5h12A1.5 1.5 0 0119.5 6v9a1.5 1.5 0 01-1.5 1.5h-8l-4 3.5v-3.5A1.5 1.5 0 014.5 15z" />
      <path d="M12 7.5v6M9 10.5h6" />
    </Frame>
  );
}

/** A push pin — keep docked / pinned. */
export function PinIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M9 3.5h6" />
      <path d="M10 3.5V9l-3 3.5h10L14 9V3.5" />
      <path d="M12 12.5v8" />
    </Frame>
  );
}

export function TrashIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4.5 6.5h15" />
      <path d="M9.5 6.5v-2h5v2" />
      <path d="M6.5 6.5l1 13.5h9l1-13.5" />
      <path d="M10 10v6.5" />
      <path d="M14 10v6.5" />
    </Frame>
  );
}

export function LockIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="5.5" y="10.5" width="13" height="10" rx="1.5" />
      <path d="M8.5 10.5v-3a3.5 3.5 0 017 0v3" />
    </Frame>
  );
}

/** The lock with its shackle swung out past the body's left edge. A shackle
 *  that only lifts or shortens reads as closed at the 12px pill size. */
export function UnlockIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="5.5" y="10.5" width="13" height="10" rx="1.5" />
      <path d="M8.5 10.5V7a3.5 3.5 0 00-7 0v1.5" />
    </Frame>
  );
}

export function KeyIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="8" cy="15.5" r="3.5" />
      <path d="M10.5 13L19 4.5" />
      <path d="M16.5 7L19 9.5" />
      <path d="M14 9.5l2 2" />
    </Frame>
  );
}

export function CalendarIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="4" y="5.5" width="16" height="14.5" rx="1.5" />
      <path d="M4 10h16" />
      <path d="M8.5 3.5v4" />
      <path d="M15.5 3.5v4" />
    </Frame>
  );
}

/** A camera — video calls / "join" affordances. */
export function VideoIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3.5" y="7" width="12" height="10" rx="1.5" />
      <path d="M15.5 10.5l5-3v9l-5-3" />
    </Frame>
  );
}

/** An arrow into a tray — downloads, incoming files. */
export function InboxIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 4v9" />
      <path d="M8 9.5l4 4 4-4" />
      <path d="M4.5 14.5v4A1.5 1.5 0 006 20h12a1.5 1.5 0 001.5-1.5v-4" />
    </Frame>
  );
}

/** An open letter tray — what waits on the reader (the phone's Inbox). */
export function TrayIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 13l2.5-8h11L20 13v5.5H4z" />
      <path d="M4 13h5a3 3 0 006 0h5" />
    </Frame>
  );
}

/** One person — the phone's own settings. */
export function PersonIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c0-4 3-6 7-6s7 2 7 6" />
    </Frame>
  );
}

/** An arrow up out of a tray — the {@link InboxIcon}'s twin: sent mail. */
export function OutboxIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 13.5v-9" />
      <path d="M8 8.5l4-4 4 4" />
      <path d="M4.5 14.5v4A1.5 1.5 0 006 20h12a1.5 1.5 0 001.5-1.5v-4" />
    </Frame>
  );
}

/** A lidded box — archived mail. */
export function ArchiveIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3.5" y="4.5" width="17" height="4" rx="1" />
      <path d="M5 8.5v10A1.5 1.5 0 006.5 20h11a1.5 1.5 0 001.5-1.5v-10" />
      <path d="M10 12.5h4" />
    </Frame>
  );
}

/** An arrow out of a tray's rim — submit, send up. */
export function UploadIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M5 4h14" />
      <path d="M12 20V8" />
      <path d="M7 12.5l5-5 5 5" />
    </Frame>
  );
}

export function PaperclipIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M18 11.5l-6.2 6.2a4 4 0 01-5.7-5.7l6.7-6.7a2.7 2.7 0 013.8 3.8l-6.6 6.6a1.3 1.3 0 01-1.9-1.9l6-6" />
    </Frame>
  );
}

export function GlobeIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17" />
      <path d="M12 3.5c2.3 2.3 3.5 5.2 3.5 8.5s-1.2 6.2-3.5 8.5c-2.3-2.3-3.5-5.2-3.5-8.5s1.2-6.2 3.5-8.5z" />
    </Frame>
  );
}

export function LinkIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1" />
    </Frame>
  );
}

export function PlayIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M8 5.5v13l10-6.5z" />
    </Frame>
  );
}

export function PauseIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M8.5 5.5v13" />
      <path d="M15.5 5.5v13" />
    </Frame>
  );
}

export function SkipBackIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M6.5 5.5v13" />
      <path d="M18 5.5v13L9 12z" />
    </Frame>
  );
}

export function SkipForwardIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M17.5 5.5v13" />
      <path d="M6 5.5v13l9-6.5z" />
    </Frame>
  );
}

/** Two arrows chasing each other — repeat / loop. */
export function LoopIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4.5 11V9.5A2.5 2.5 0 017 7h12" />
      <path d="M16.5 4l3 3-3 3" />
      <path d="M19.5 13v1.5A2.5 2.5 0 0117 17H5" />
      <path d="M7.5 20l-3-3 3-3" />
    </Frame>
  );
}

/** A stopwatch — timers, due times. */
export function TimerIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="13" r="7.5" />
      <path d="M12 9.5V13l2.5 2" />
      <path d="M10 2.5h4" />
    </Frame>
  );
}

/** ⧗ — the prompt chart: prompts laid out over time. */
export function HourglassIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M7 3.5h10M7 20.5h10" />
      <path d="M8.5 3.5V6L12 12l3.5-6V3.5M8.5 20.5V18L12 12l3.5 6v2.5" />
    </Frame>
  );
}

export function BugIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M8 10a4 4 0 018 0v4.5a4 4 0 01-8 0z" />
      <path d="M9.5 6.8a2.5 2.5 0 015 0" />
      <path d="M12 10v8.5" />
      <path d="M8 12H4.5" />
      <path d="M19.5 12H16" />
      <path d="M8 16.5L5 18" />
      <path d="M16 16.5l3 1.5" />
      <path d="M8.3 8.5L5.5 7" />
      <path d="M15.7 8.5L18.5 7" />
    </Frame>
  );
}

/** A lightning bolt — interactive / quick runs. */
export function BoltIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M13 3.5l-7.5 10h6l-1 7 7.5-10h-6z" />
    </Frame>
  );
}

export function EyeIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.5" />
    </Frame>
  );
}

export function TagIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M3.5 12.3V4.5a1 1 0 011-1h7.8l8.2 8.2a1.2 1.2 0 010 1.7l-7.1 7.1a1.2 1.2 0 01-1.7 0z" />
      <circle cx="8" cy="8" r="1.3" />
    </Frame>
  );
}

export function MailIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="1.5" />
      <path d="M4.5 7l7.5 6 7.5-6" />
    </Frame>
  );
}

/** A ticked box — to-dos, tasks. */
export function CheckboxIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
      <path d="M8.5 12.2l2.5 2.5 4.5-5" />
    </Frame>
  );
}

/** A four-point sparkle — AI / assistant features. */
export function SparkleIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M11 4c.6 3.8 2.2 5.4 6 6-3.8.6-5.4 2.2-6 6-.6-3.8-2.2-5.4-6-6 3.8-.6 5.4-2.2 6-6z" />
      <path d="M18 15.5v4" />
      <path d="M16 17.5h4" />
    </Frame>
  );
}

/** A feather — the light, low-overhead mode. */
export function FeatherIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M19.5 4.5c-6.5 0-11.5 4-11.5 10.5v4.5h4.5c6.5 0 10.5-5 10.5-11.5" />
      <path d="M4.5 20.5l11-11" />
      <path d="M8 15h6" />
    </Frame>
  );
}

/** A microscope — the detailed, close-look mode. */
export function MicroscopeIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M9.5 3.5l3 1.5-3 6-3-1.5z" />
      <path d="M11 8.2a5.5 5.5 0 013.8 9.8" />
      <path d="M5 20.5h14" />
      <path d="M8 17.5h7" />
      <path d="M8 11.2v6.3" />
    </Frame>
  );
}

/** A clock face — due times, deadlines. */
export function ClockIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Frame>
  );
}

/** An app window — an opened external program. */
export function WindowIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
      <path d="M3.5 8.5h17" />
      <path d="M6.5 6.5h.01" />
      <path d="M9 6.5h.01" />
    </Frame>
  );
}

/** A window with its left column marked off — show or hide a side list. */
export function SidebarIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
      <path d="M9.5 4.5v15" />
    </Frame>
  );
}

/** Four corners pointing out — let one pane take the whole workspace. */
export function FocusIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </Frame>
  );
}

/** Four corners pointing in — bring the other panes back. */
export function RestoreIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
    </Frame>
  );
}

/** A screen with an arrow leaving it to the right — "move to the next monitor". */
export function NextScreenIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3" y="4.5" width="13" height="10" rx="1.5" />
      <path d="M7 18.5h5" />
      <path d="M9.5 14.5v4" />
      <path d="M15 11.5h6" />
      <path d="M18.5 9l2.5 2.5-2.5 2.5" />
    </Frame>
  );
}

/** A loudspeaker with sound waves — "the video's sound is on". */
export function VolumeIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      <path d="M15.5 9a4 4 0 010 6" />
      <path d="M18 6.5a7.5 7.5 0 010 11" />
    </Frame>
  );
}

/** A loudspeaker crossed out — "the video is silent". */
export function VolumeOffIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      <path d="M16 9.5l5 5" />
      <path d="M21 9.5l-5 5" />
    </Frame>
  );
}

/** Two screens with arrows between them — "swap the two displays". */
export function SwapScreensIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="2.5" y="4" width="8" height="6.5" rx="1" />
      <rect x="13.5" y="13.5" width="8" height="6.5" rx="1" />
      <path d="M13.5 6.5h5.5v4" />
      <path d="M17.5 9l1.5 1.5 1.5-1.5" />
      <path d="M10.5 17.5H5v-4" />
      <path d="M6.5 15L5 13.5 3.5 15" />
    </Frame>
  );
}

// ── Glyphs that used to be typed ─────────────────────────────────────────────
// Every icon below replaces a Unicode symbol with the Emoji property (↗ ⬆ ⬇ ⬅
// ➡ ↔ ↩ ⚠ ⚙ ✉ ☑ ▶ ☁ ✔ ✏ ⏱): a font fallback could hand any of those to the
// colour-emoji font, where they ignore `currentColor` and the row's weight.

/** North-east arrow — open externally, jump to, pop out. */
export function ArrowUpRightIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M7 17L17 7" />
      <path d="M9 7h8v8" />
    </Frame>
  );
}

export function ArrowUpIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 19V5" />
      <path d="M6 11l6-6 6 6" />
    </Frame>
  );
}

export function ArrowDownIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 5v14" />
      <path d="M6 13l6 6 6-6" />
    </Frame>
  );
}

export function ArrowLeftIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M19 12H5" />
      <path d="M11 6l-6 6 6 6" />
    </Frame>
  );
}

export function ArrowRightIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M5 12h14" />
      <path d="M13 6l6 6-6 6" />
    </Frame>
  );
}

/** A two-headed horizontal arrow — centred / both ways. */
export function ArrowsHorizontalIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 12h16" />
      <path d="M8 8l-4 4 4 4" />
      <path d="M16 8l4 4-4 4" />
    </Frame>
  );
}

/** A hooked arrow back — undo, restore, reply. */
export function UndoIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 010 11H11" />
    </Frame>
  );
}

/** A triangle with a bang — warnings. */
export function WarningIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 4L2.5 20h19z" />
      <path d="M12 10v4.5" />
      <path d="M12 17.4h.01" />
    </Frame>
  );
}

/** The header's eight-tooth cog, on this set's grid. */
export function GearIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M10.37 5.45L10.74 3.09h2.52l.37 2.36a6.75 6.75 0 011.85.76l1.93-1.4 1.77 1.77-1.39 1.94a6.75 6.75 0 01.76 1.85l2.36.37v2.52l-2.36.37a6.75 6.75 0 01-.76 1.85l1.39 1.93-1.77 1.77-1.93-1.39a6.75 6.75 0 01-1.85.76l-.37 2.36h-2.52l-.37-2.36a6.75 6.75 0 01-1.85-.76l-1.94 1.39-1.77-1.77 1.4-1.93a6.75 6.75 0 01-.76-1.85l-2.36-.37v-2.52l2.36-.37a6.75 6.75 0 01.76-1.85l-1.4-1.94 1.77-1.77 1.94 1.4a6.75 6.75 0 011.85-.76z" />
      <circle cx="12" cy="12" r="2.85" />
    </Frame>
  );
}

export function CloudIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M7 18.5h10a4 4 0 00.5-7.97A6 6 0 006.3 12.1 3.25 3.25 0 007 18.5z" />
    </Frame>
  );
}

/** A phone — a paired phone is in this project or tab. */
export function PhoneIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="7" y="3" width="10" height="18" rx="2" />
      <path d="M11 18h2" />
    </Frame>
  );
}

/** A monitor on its stand — the desktop, as against a paired phone. */
export function DesktopIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3" y="4" width="18" height="12" rx="1.5" />
      <path d="M9 20h6M12 16v4" />
    </Frame>
  );
}

/** A house — this machine, the local mirror. */
export function HomeIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />
    </Frame>
  );
}

/** A bare tick — done, confirm. */
export function CheckIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M5 12.5l4.5 4.5L19 7" />
    </Frame>
  );
}

/** Two stacked sheets — copy to the clipboard. */
export function CopyIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h8" />
    </Frame>
  );
}

/** The {@link CheckboxIcon}'s empty twin. */
export function SquareIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
    </Frame>
  );
}

/** A laser dot with rays — the presentation laser pointer. */
export function LaserIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="12" r="2.5" fill="currentColor" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
    </Frame>
  );
}

/** A flat-top hexagon — a box of projects, in the shape of the logo's nodes. */
export function HexagonIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M20.5 12l-4.25 7.36h-8.5L3.5 12l4.25-7.36h8.5z" />
    </Frame>
  );
}

/**
 * A box's colour mark: the {@link HexagonIcon} filled with the box's colour
 * (`currentColor`, so CSS can set it too) and rimmed like the logo's nodes.
 * Cropped to the hexagon, so a small swatch is all mark and no margin.
 */
export function BoxSwatch({
  className,
  color,
  ...rest
}: { className?: string; color?: string } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 20 18"
      className={className ? `box-swatch ${className}` : "box-swatch"}
      style={color ? { color } : undefined}
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <path
        d="M18.6 9l-4.3 7.45H5.7L1.4 9l4.3-7.45h8.6z"
        fill="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A card with two behind it — a box pill's "holds projects" mark. */
export function BoxStackIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3.5" y="10" width="17" height="10.5" rx="2.6" />
      <path d="M6 6.6h12" />
      <path d="M8.5 3.3h7" />
    </Frame>
  );
}

export function PencilIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 20l4-1L19.5 7.5a1.6 1.6 0 000-2.3l-.7-.7a1.6 1.6 0 00-2.3 0L5 16z" />
      <path d="M14 6l4 4" />
    </Frame>
  );
}

/** A prompt in a frame — "open a terminal here". */
export function TerminalIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M7.5 9.5l3 2.5-3 2.5" />
      <path d="M12.5 15h4" />
    </Frame>
  );
}

/** A keyboard — keyboard steering is on. */
export function KeyboardIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M6.5 13.5h.01M17.5 13.5h.01" />
      <path d="M9.5 14h5" />
    </Frame>
  );
}

/** A microphone — the Chat's hands-free voice is on. */
export function MicIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="9" y="2.5" width="6" height="11" rx="3" />
      <path d="M5.5 10.5v1a6.5 6.5 0 0 0 13 0v-1M12 18v3.5" />
    </Frame>
  );
}

/** The working mark's ▶, filled rather than outlined ({@link PlayIcon} is the
 *  Run button's): the tab strip's and the phone's status glyph. As a typed
 *  character it was whatever the window's font fallback found — the U+FE0E
 *  text-presentation pin held in the main window, but a popout's WebKitGTK and
 *  phones still reached the colour emoji font, which ignores the state's colour.
 *  Glyph-sized and `currentColor`, it needs no font at all. */
export function PlayMark() {
  return (
    <svg viewBox="0 0 10 10" width="1em" height="1em" aria-hidden="true" focusable="false" style={{ display: "inline-block", verticalAlign: "-0.05em" }}>
      <path d="M2 1v8l7-4z" fill="currentColor" />
    </svg>
  );
}

/** An agent turn's working mark: "•••", three dots a light walks through
 *  (`.working-dot` in projects-tabs.css). Paused (window in the background,
 *  Energy Saver, the CPU paint path, reduced motion) the dots stand at full
 *  strength, so holding still keeps the shape and only the light stops. Drawn
 *  for the same reason as {@link PlayMark}: no font fallback can recolour it. */
export function WorkingDots() {
  return (
    <svg viewBox="0 0 10 10" width="1em" height="1em" aria-hidden="true" focusable="false" style={{ display: "inline-block", verticalAlign: "-0.05em" }}>
      <circle className="working-dot" cx="1.4" cy="5" r="1.4" fill="currentColor" />
      <circle className="working-dot" cx="5" cy="5" r="1.4" fill="currentColor" />
      <circle className="working-dot" cx="8.6" cy="5" r="1.4" fill="currentColor" />
    </svg>
  );
}

/** Tabby, the chat assistant: a hexagon (the app mark's node shape) with a
 *  face — two dot eyes, a nose and a smile — so it reads as a character, not
 *  as the app mark. Not a speech bubble — the panel's Remarks button
 *  ({@link CommentIcon}) and the Agents rail icon are bubbles, and a third one
 *  sat beside them looking the same. */
export function AssistantIcon(props: IconProps) {
  return (
    <Frame {...props}>
      <path d="M21.5 12l-4.75 8.2h-9.5L2.5 12l4.75-8.2h9.5z" />
      <circle cx="9" cy="9.6" r="1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="9.6" r="1" fill="currentColor" stroke="none" />
      <path d="M12 10.8v2.4h-.9" />
      <path d="M8.7 15.2q3.3 2.4 6.6 0" />
    </Frame>
  );
}

/* The chrome glyphs the phone app drew as text (‹ ✕ ⋯ ◷ ⎇ ± ⠿ ◇ ? ■): a
 * phone takes those from whatever symbol font it has, so their weight and
 * baseline differ per device. Drawn here they follow the family above. */

/** ✕ — close, dismiss, forget. */
export function CloseIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Frame>
  );
}

/** ⋯ — more: a row's own menu. */
export function MoreIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none" />
    </Frame>
  );
}

/** ＋ — new. */
export function PlusIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 5v14M5 12h14" />
    </Frame>
  );
}

/** ‹ — back, one level up. */
export function ChevronLeftIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M15 18l-6-6 6-6" />
    </Frame>
  );
}

/** ⌄ — a control that drops something below it. */
export function ChevronDownIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="m6 9 6 6 6-6" />
    </Frame>
  );
}

/** › — a row that opens something. */
export function ChevronRightIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="m9 6 6 6-6 6" />
    </Frame>
  );
}

/** ⎇ — a git branch or worktree. */
export function BranchIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="6" cy="6" r="2" />
      <circle cx="6" cy="18" r="2" />
      <circle cx="18" cy="8" r="2" />
      <path d="M6 8v8M18 10c0 3-3 4-6 4.5S6 15 6 16" />
    </Frame>
  );
}

/** ± — diverged: added and removed. */
export function DiffIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 4v8M8 8h8M8 18h8" />
    </Frame>
  );
}

/** ⠿ — a drag handle. */
export function GripIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="9" cy="6" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="15" cy="6" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="9" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="9" cy="18" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="15" cy="18" r="1.6" fill="currentColor" stroke="none" />
    </Frame>
  );
}

/** ◇ — a project, the phone's section glyph in an empty list. */
export function DiamondIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 3l9 9-9 9-9-9z" />
    </Frame>
  );
}

/** ? — an agent waiting on a decision. */
export function QuestionIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1.3-1.5 2.5" />
      <circle cx="12" cy="17" r="1.1" fill="currentColor" stroke="none" />
    </Frame>
  );
}

/** A question mark in a ring — the header's help agent. */
export function HelpIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.3 9.75a2.7 2.7 0 114.05 2.33c-.83.47-1.35 1.12-1.35 2.02v.52" />
      <circle cx="12" cy="17" r="1.05" fill="currentColor" stroke="none" />
    </Frame>
  );
}

/** ■ — a turn the user cut off. */
export function StopIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="currentColor" stroke="none" />
    </Frame>
  );
}

/** ⟳ — reload, reconnect, run again. */
export function RefreshIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M19.5 12a7.5 7.5 0 11-2.2-5.3L19.5 9" />
      <path d="M19.5 4.5V9H15" />
    </Frame>
  );
}

/** A sheet with a clockwise arrow over its corner — turn pages. */
export function RotatePageIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="4.5" y="9.5" width="9.5" height="10.5" rx="1.2" />
      <path d="M10 5h4.5a4.5 4.5 0 014.5 4.5V14" />
      <path d="M16.2 11.4L19 14.2l2.8-2.8" />
    </Frame>
  );
}

/** − — take away, fold down, minimise. */
export function MinusIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M6 12h12" />
    </Frame>
  );
}

/** ▦ — the apps grid. */
export function GridIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="4" y="4" width="7" height="7" rx="1" />
      <rect x="13" y="4" width="7" height="7" rx="1" />
      <rect x="4" y="13" width="7" height="7" rx="1" />
      <rect x="13" y="13" width="7" height="7" rx="1" />
    </Frame>
  );
}

/** ☰ with bullets — a list of rows (the phone Home's list layout). */
export function ListIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
    </Frame>
  );
}

/** Aa — text size: a small A beside a large one. */
export function TextSizeIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M2.5 19l3.5-8.5L9.5 19M3.8 16h4.4" />
      <path d="M11 19l5-13 5 13M13 14.5h6" />
    </Frame>
  );
}

/** ☆ — a starred place (the phone's Favorites). */
export function StarIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" />
    </Frame>
  );
}

/** A gauge — CPU, RAM and GPU folded into one mark (`AppResourceDisplay`). */
export function MeterIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 18a9 9 0 1116 0" />
      <path d="M12 15l4-5.5" />
      <circle cx="12" cy="15.5" r="1.1" fill="currentColor" stroke="none" />
    </Frame>
  );
}

/** A brain — the Models & agents hub, hosted and local. */
export function BrainIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 6a3 3 0 00-5.85-.9 3.75 3.75 0 00-3 5.85 4.05 4.05 0 00.75 7.05A3.75 3.75 0 0012 18V6z" />
      <path d="M12 6a3 3 0 015.85-.9 3.75 3.75 0 013 5.85 4.05 4.05 0 01-.75 7.05A3.75 3.75 0 0112 18V6z" />
      <path d="M6.15 5.1v2.7M17.85 5.1v2.7M3.15 10.95h2.1A2.25 2.25 0 017.5 13.2M20.85 10.95h-2.1a2.25 2.25 0 00-2.25 2.25" />
    </Frame>
  );
}

/** A processor chip — the Local models section. */
export function ChipIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="0.8" />
      <path d="M9 2.5V6M12 2.5V6M15 2.5V6M9 18v3.5M12 18v3.5M15 18v3.5M2.5 9H6M2.5 12H6M2.5 15H6M18 9h3.5M18 12h3.5M18 15h3.5" />
    </Frame>
  );
}

/** Two stacked server units — the global machines. */
export function MachinesIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <rect x="3" y="3" width="18" height="7.5" rx="1.8" />
      <rect x="3" y="13.5" width="18" height="7.5" rx="1.8" />
      <path d="M6.75 6.75h.01M6.75 17.25h.01M12 6.75h5.25M12 17.25h5.25" />
    </Frame>
  );
}

/** A shield with a keyhole — the machine-wide OpenVPN tunnel. */
export function ShieldIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M12 3l7.5 2.7v5.7c0 4.5-3.15 7.95-7.5 9.6-4.35-1.65-7.5-5.1-7.5-9.6V5.7z" />
      <circle cx="12" cy="10.65" r="1.8" />
      <path d="M12 12.45v3.3" />
    </Frame>
  );
}

/** ● — a lit status dot; its colour is the row's `currentColor`. */
export function DotIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="12" r="5" fill="currentColor" stroke="none" />
    </Frame>
  );
}

/** ○ — the {@link DotIcon}'s unlit twin. */
export function RingIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="12" r="4.4" />
    </Frame>
  );
}

/** ⓘ — information: a ring with an "i". */
export function InfoIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.2" />
      <circle cx="12" cy="7.9" r="1.05" fill="currentColor" stroke="none" />
    </Frame>
  );
}

/** Two sliders — filters. */
export function FilterIcon(p: IconProps) {
  return (
    <Frame {...p}>
      <path d="M4 8h9M17 8h3M4 16h3M11 16h9" />
      <circle cx="15" cy="8" r="2" />
      <circle cx="9" cy="16" r="2" />
    </Frame>
  );
}
