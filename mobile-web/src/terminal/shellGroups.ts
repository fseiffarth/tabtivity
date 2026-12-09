import { basename } from "../../../src/lib/paths";
import type { RunningShell } from "../api";

/**
 * The shell history's list as the desktop Reader's Data tab and the phone's
 * chat Commands list draw it: one row per command, grouped by the program it
 * runs, newest first. Pure.
 */

/** A shell command as a row of the list: `key` is its steering / pick key. */
export interface ShellRow {
  shell: RunningShell;
  key: string;
}

/** `shells` (newest first) as rows. A key is the call's stamp and its place
 *  among the calls of that stamp counted from the oldest, so it stays put as
 *  newer commands arrive above it. It never collides with a path or a URL. */
export function shellRowsOf(shells: readonly RunningShell[]): ShellRow[] {
  const seen = new Map<string, number>();
  const keys: string[] = [];
  for (let index = shells.length - 1; index >= 0; index -= 1) {
    const stamp = `shell:${shells[index].at ?? ""}`;
    const nth = seen.get(stamp) ?? 0;
    seen.set(stamp, nth + 1);
    keys[index] = `${stamp}#${nth}`;
  }
  return shells.map((shell, index) => ({ shell, key: keys[index] }));
}

/** Words that run the next word as the program (`rtk git …`, `sudo rg …`). */
const SHELL_WRAPPERS = new Set(["rtk", "sudo", "env", "time", "nice", "nohup", "command", "exec", "timeout"]);
/** A leading `cd <dir> &&` (or `;`). */
const LEADING_CD = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/u;

/** The program a command runs, the name its list group goes by: its first
 *  line's first word past any leading `cd <dir> &&`, `VAR=value` and wrapper
 *  (`timeout 30` with its duration, `rtk proxy`), cut to the leaf (`scripts/gates.sh` →
 *  `gates.sh`). A loop or a subshell goes by its keyword (`for`, `(`). */
export function shellProgramOf(command: string): string {
  let line = command.split("\n", 1)[0].trim();
  let cd: RegExpExecArray | null;
  while ((cd = LEADING_CD.exec(line))) line = line.slice(cd[0].length);
  const words = line.split(/\s+/u).filter(Boolean);
  let at = 0;
  while (at < words.length - 1 && (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[at]) || SHELL_WRAPPERS.has(words[at]))) {
    const takesArg = (words[at] === "timeout" && /^\d/u.test(words[at + 1] ?? "")) || (words[at] === "rtk" && words[at + 1] === "proxy");
    at += takesArg ? 2 : 1;
  }
  const word = words[Math.min(at, words.length - 1)] ?? "";
  const bare = word.replace(/^["']+|["';]+$/gu, "");
  return (bare ? basename(bare) : "") || word || "sh";
}

/** The commands of one program, newest first; `key` is its header row's
 *  steering key (never a path, a URL or a command's key). */
export interface ShellGroup {
  program: string;
  key: string;
  rows: ShellRow[];
}

/** `rows` (newest first) grouped by `shellProgramOf`, the group of the newest
 *  command first. */
export function shellGroupsOf(rows: readonly ShellRow[]): ShellGroup[] {
  const groups = new Map<string, ShellGroup>();
  for (const row of rows) {
    const program = shellProgramOf(row.shell.command);
    const group = groups.get(program) ?? { program, key: `shellgroup:${program}`, rows: [] };
    group.rows.push(row);
    groups.set(program, group);
  }
  return [...groups.values()];
}
