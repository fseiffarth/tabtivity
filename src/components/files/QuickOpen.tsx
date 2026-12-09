/**
 * Quick open: the command palette on its `#` file filter
 * (`layout/CommandPalette`, which holds the list): the `quickOpen` chord,
 * Ctrl+Shift+P by default (`useSteering`), or Ctrl+K then `#`. Mounted once
 * in AppShell with no props; mounts the palette and the window's print chord
 * (`hooks/usePrintChord` — Ctrl/Cmd+P prints, as everywhere else).
 */
import { CommandPalette } from "../layout/CommandPalette";
import { usePrintChord } from "../../hooks/usePrintChord";
import "./QuickOpen.css";

export function QuickOpen() {
  usePrintChord();
  return <CommandPalette />;
}
