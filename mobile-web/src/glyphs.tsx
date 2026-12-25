import type { ComponentType } from "react";
import { CalendarIcon, CheckboxIcon, FolderIcon, GridIcon, MailIcon, PersonIcon, TrayIcon, type IconProps } from "../../src/components/common/icons/Icon";
import type { HomePart } from "./homeParts";

/** The chrome glyphs the phone used to spell as text, drawn from the desktop's
 * icon set so they weigh the same on every phone. Text stays only inside
 * content — a chat line, a hint sentence, a git row a test reads. */
export {
  ArchiveIcon, ArrowDownIcon, ArrowUpIcon, BranchIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, CloseIcon, CopyIcon, DiamondIcon, DiffIcon, EyeIcon,
  FilterIcon, FolderIcon, GridIcon, GripIcon, HexagonIcon, InfoIcon, ListIcon, MeterIcon, StarIcon, MoreIcon, NewChatIcon, OutboxIcon, PageIcon, PencilIcon, PlayMark, PlusIcon, QuestionIcon, RefreshIcon, SearchIcon, SidebarIcon, StopIcon, UndoIcon, WindowIcon,
} from "../../src/components/common/icons/Icon";

/**
 * The section icons the tab bar and the Home alert list share.
 *
 * They were Unicode symbols (🗂 ☑ 🗓 ✉) with U+FE0F asking for colour-emoji
 * presentation, because phones drew ☑ and ✉ from a text font and 🗂 and 🗓 from
 * the emoji font, and the row came out half grey, half colour. Drawn line icons
 * in `currentColor` settle that without depending on any font, follow the
 * active tab's colour, and match the desktop header's mail / calendar / to-do.
 */
export const SECTION_ICON: Record<"projects" | "todo" | "calendar" | "mail", ComponentType<IconProps>> = {
  projects: FolderIcon,
  todo: CheckboxIcon,
  calendar: CalendarIcon,
  mail: MailIcon,
};

/** The four sections of Lantern's bar (`homeParts.ts`). */
export const PART_ICON: Record<HomePart, ComponentType<IconProps>> = {
  inbox: TrayIcon,
  projects: FolderIcon,
  tools: GridIcon,
  you: PersonIcon,
};
