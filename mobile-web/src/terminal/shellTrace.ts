import { NAMES } from "../../../src/lib/brand";
import { basename } from "../../../src/lib/paths";
import type { ShellRow } from "./shellGroups";

/**
 * The shell history read as a trace: what each command did, not which
 * program it started. A command line is split into its simple commands (past
 * `&&`, `;`, `|`, newlines, `$(…)`, `bash -c '…'`, heredoc bodies dropped) and
 * each is read as an act: a file it opened, a search, a script or tool it
 * ran, a file it changed, a git call, or (anything else) the command itself.
 * A best-effort reading of the words, never a shell: nothing is expanded or
 * run. Pure.
 */

export type ShellActKind = "read" | "search" | "run" | "edit" | "git" | "other";

/** The kinds in the order the list draws them. */
export const SHELL_ACT_KINDS: readonly ShellActKind[] = ["read", "search", "run", "edit", "git", "other"];

/** What an `edit` act did to its file. */
export type ShellEditVerb = "write" | "append" | "edit" | "remove" | "move" | "copy" | "mkdir" | "touch" | "chmod" | "link";

export interface ShellAct {
  kind: ShellActKind;
  /** A file or folder (read, edit), a pattern (search), a script or a tool
   *  with its subcommand (run), the git line, else the command's words. */
  target: string;
  /** `target` names a file a viewer could show (no glob, no variable). */
  path?: boolean;
  /** `target` is a folder (`ls`, `tree`, `mkdir`). */
  dir?: boolean;
  /** The folder a leading `cd` moved to, for a relative `target`. */
  cwd?: string;
  /** read: the lines shown (`sed -n 10,40p`, `head -n 20`; `to` 0 = to the end). */
  lines?: { from: number; to?: number };
  /** read: the last `last` lines (`tail -n 20`). */
  last?: number;
  /** search: where it looked; run: the arguments; edit (move, copy): the source. */
  more?: string;
  verb?: ShellEditVerb;
  /** The send helper's individual operands, before joining the display line. */
  sentFiles?: readonly string[];
  stdinName?: string;
}

/** A command's acts, in the order the command line has them. A command that
 *  only does what the trace leaves out (`echo`, `sleep`) is one `other` act:
 *  its first line. */
export function shellActsOf(command: string): ShellAct[] {
  const cached = cache.get(command);
  if (cached) return cached;
  const acts = actsOfText(command, 0);
  if (acts.length === 0) acts.push({ kind: "other", target: command.split("\n", 1)[0].trim() || "sh" });
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(command, acts);
  return acts;
}

const CACHE_MAX = 2000;
const cache = new Map<string, ShellAct[]>();
/** How deep `$(…)` and `bash -c` are read. */
const MAX_DEPTH = 3;

function actsOfText(text: string, depth: number): ShellAct[] {
  const subs: string[] = [];
  const heredocs: Heredoc[] = [];
  const segments = segmentsOf(dropHeredocBodies(text, heredocs), subs);
  const state: { cwd?: string } = {};
  const acts: ShellAct[] = [];
  for (const segment of segments) actsOfSegment(segment, state, acts, depth);
  if (depth < MAX_DEPTH) for (const sub of subs) acts.push(...actsOfText(sub, depth + 1));
  for (const heredoc of heredocs) {
    if (!pythonRunsHeredoc(heredoc.opener, text)) continue;
    for (const target of pythonWrites(heredoc.body)) {
      const act = pathAct("edit", target, state, { verb: "edit" });
      if (act) acts.push(act);
    }
  }
  return acts;
}

// ── Words ───────────────────────────────────────────────────────────────────

interface Segment {
  words: string[];
  /** Fed by a pipe: a filter that names no file reads that, not a file. */
  piped: boolean;
  redirects: { op: string; target: string }[];
}

/** A heredoc's body and the line that opened it. */
interface Heredoc {
  opener: string;
  body: string;
}

/** `text` without the bodies of its heredocs (`<<'EOF'` … `EOF`): they are
 *  data (a file being written, a script fed to an interpreter), not commands.
 *  Each body goes to `heredocs`, for `pythonWrites`. */
function dropHeredocBodies(text: string, heredocs: Heredoc[]): string {
  const out: string[] = [];
  const until: { tag: string; opener: string; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    if (until.length) {
      const open = until[0];
      if (line.trim() === open.tag) {
        until.shift();
        heredocs.push({ opener: open.opener, body: open.lines.join("\n") });
      } else open.lines.push(line);
      continue;
    }
    out.push(line);
    for (const match of line.matchAll(/(?<!<)<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/gu)) until.push({ tag: match[2], opener: line, lines: [] });
  }
  return out.join("\n");
}

// ── Python heredoc scripts ──────────────────────────────────────────────────

const PYTHON = /\b(?:python[\d.]*|pypy3)\b/u;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** A heredoc whose body Python runs: fed to it (`python3 - <<'EOF'`), or
 *  written to a `.py` file the command line then runs with Python (`cat >
 *  t.py <<'EOF'` … `python3 t.py`). An agent that edits through such a
 *  script changes files no edit step and no shell word names. */
function pythonRunsHeredoc(opener: string, text: string): boolean {
  const before = opener.slice(0, opener.search(/(?<!<)<<(?!<)/u));
  const written = /(?:^|[^>&\d])>\s*(['"]?)([^\s'";|&<>]+\.py)\1/u.exec(before)?.[2];
  if (written) return new RegExp(`${PYTHON.source}[^\\n;|&]*\\s['"]?${escapeRegExp(written)}(?![\\w.])`, "u").test(text);
  return PYTHON.test(before.split(/[;|&]/u).pop() ?? "");
}

const PY_STRING = String.raw`(?:'([^'\n\\]*)'|"([^"\n\\]*)")`;
/** `name = 'literal'`, `name = Path("literal")`: a name bound to a path. */
const PY_ASSIGN = new RegExp(String.raw`^[ \t]*([A-Za-z_]\w*)[ \t]*=[ \t]*(?:(?:pathlib\.)?Path\(\s*)?${PY_STRING}\s*\)?[ \t]*(?:#.*)?$`, "gmu");
/** `open(target, 'w')` (any mode that writes: w, a, x, +). */
const PY_OPEN = new RegExp(String.raw`\bopen\(\s*([A-Za-z_]\w*|${PY_STRING})\s*,\s*(?:mode\s*=\s*)?['"]([a-z+]*)['"]`, "gu");
/** `target.write_text(…)` / `Path('literal').write_bytes(…)`. */
const PY_WRITE = new RegExp(String.raw`(?:\b([A-Za-z_]\w*)|(?:pathlib\.)?\bPath\(\s*${PY_STRING}\s*\))\.write_(?:text|bytes)\(`, "gu");

/** The files a Python script writes, as its literals name them: an `open`
 *  that writes or a `write_text` / `write_bytes`, on a string literal or a
 *  name the script bound to one. A name bound to anything else names no file.
 *  First write first, each once. */
function pythonWrites(body: string): string[] {
  const bound = new Map<string, string>();
  for (const match of body.matchAll(PY_ASSIGN)) bound.set(match[1], match[2] ?? match[3]);
  const found: { at: number; target: string }[] = [];
  for (const match of body.matchAll(PY_OPEN)) {
    if (!/[wax+]/u.test(match[4])) continue;
    const target = match[2] ?? match[3] ?? bound.get(match[1]);
    if (target) found.push({ at: match.index, target });
  }
  for (const match of body.matchAll(PY_WRITE)) {
    const target = match[2] ?? match[3] ?? bound.get(match[1]);
    if (target) found.push({ at: match.index, target });
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map((write) => write.target))];
}

/** The index of the `)` closing the `(` at `open`, quotes respected; the
 *  text's end when it never closes. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    const c = text[at];
    if (c === "\\") at += 1;
    else if (c === "'") {
      const end = text.indexOf("'", at + 1);
      at = end < 0 ? text.length : end;
    } else if (c === "(") depth += 1;
    else if (c === ")" && --depth === 0) return at;
  }
  return text.length;
}

/** The simple commands of `text` as words, quotes taken off. The bodies of
 *  `$(…)`, backticks and `<(…)` go to `subs`, each read as a command of its own. */
function segmentsOf(text: string, subs: string[]): Segment[] {
  const segments: Segment[] = [];
  let words: string[] = [];
  let redirects: Segment["redirects"] = [];
  let piped = false;
  let word = "";
  let inWord = false;
  let redirect: string | null = null;
  const endWord = () => {
    if (!inWord) return;
    if (redirect !== null) redirects.push({ op: redirect, target: word });
    else words.push(word);
    redirect = null;
    word = "";
    inWord = false;
  };
  const endSegment = (nextPiped: boolean) => {
    endWord();
    if (words.length || redirects.length) segments.push({ words, piped, redirects });
    words = [];
    redirects = [];
    redirect = null;
    piped = nextPiped;
  };
  const substitution = (open: number): number => {
    const end = closingParen(text, open);
    if (text[open + 1] !== "(") subs.push(text.slice(open + 1, end));
    word += "$(…)";
    inWord = true;
    return end;
  };
  for (let at = 0; at < text.length; at += 1) {
    const c = text[at];
    if (c === "\\") {
      if (text[at + 1] !== "\n") {
        word += text[at + 1] ?? "";
        inWord = true;
      }
      at += 1;
    } else if (c === "'") {
      const end = text.indexOf("'", at + 1);
      const stop = end < 0 ? text.length : end;
      word += text.slice(at + 1, stop);
      inWord = true;
      at = stop;
    } else if (c === "\"") {
      let next = at + 1;
      while (next < text.length && text[next] !== "\"") {
        if (text[next] === "\\" && next + 1 < text.length) {
          word += text[next + 1];
          next += 2;
        } else if (text[next] === "$" && text[next + 1] === "(") {
          next = substitution(next + 1) + 1;
        } else {
          word += text[next];
          next += 1;
        }
      }
      inWord = true;
      at = next;
    } else if (c === "$" && text[at + 1] === "(") {
      at = substitution(at + 1);
    } else if (c === "`") {
      const end = text.indexOf("`", at + 1);
      const stop = end < 0 ? text.length : end;
      subs.push(text.slice(at + 1, stop));
      word += "$(…)";
      inWord = true;
      at = stop;
    } else if ((c === "<" || c === ">") && text[at + 1] === "(") {
      endWord();
      const end = closingParen(text, at + 1);
      subs.push(text.slice(at + 2, end));
      at = end;
    } else if (c === "#" && !inWord) {
      const end = text.indexOf("\n", at);
      at = (end < 0 ? text.length : end) - 1;
    } else if (c === "\n" || c === ";") {
      endSegment(false);
    } else if (c === "&") {
      if (text[at + 1] === ">") {
        // `&>file`, `&>>file`: both streams into the file.
        endWord();
        const append = text[at + 2] === ">";
        redirect = append ? ">>" : ">";
        at += append ? 2 : 1;
      } else {
        if (text[at + 1] === "&") at += 1;
        endSegment(false);
      }
    } else if (c === "|") {
      if (text[at + 1] === "|") {
        at += 1;
        endSegment(false);
      } else {
        if (text[at + 1] === "&") at += 1;
        endSegment(true);
      }
    } else if (c === ">" || c === "<") {
      // `2>` names the stream: its file is an error log, not the command's output.
      const stream = inWord && /^\d+$/u.test(word) ? word : null;
      if (stream !== null) {
        word = "";
        inWord = false;
      } else endWord();
      let op: string = c;
      while (text[at + 1] === c && op.length < 3) {
        op += c;
        at += 1;
      }
      if (text[at + 1] === "&") {
        // `>&2`, `2>&1`: a stream onto another, no file.
        at += 1;
        while (/[\d-]/u.test(text[at + 1] ?? "")) at += 1;
        continue;
      }
      redirect = stream !== null && stream !== "1" ? `${stream}${op}` : op;
    } else if ((c === "(" || c === ")") && !inWord) {
      endSegment(false);
    } else if (/\s/u.test(c)) {
      endWord();
    } else {
      word += c;
      inWord = true;
    }
  }
  endSegment(false);
  return segments;
}

// ── Reading a simple command ────────────────────────────────────────────────

/** Words that open or close a compound command: the command follows them. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "done", "fi", "esac", "time"]);
/** A compound command whose own words are no command (`for f in …`). */
const SKIP_SEGMENT = new Set(["for", "case", "select", "function", "in"]);
/** Words that run the next word as the program. */
const WRAPPERS = new Set(["rtk", "sudo", "env", "nice", "nohup", "command", "exec", "timeout", "stdbuf", "ionice", "doas"]);
/** Commands the trace leaves out: they read and change nothing of note. */
const NOISE = new Set([
  "cd", "pushd", "popd", "export", "unset", "set", "echo", "printf", "true", "false", "sleep", ":", "test", "[", "[[", "]]",
  "exit", "return", "local", "declare", "typeset", "readonly", "wait", "read", "shift", "trap", "tr", "clear", "alias",
  "type", "which", "whereis", "hash", "pwd", "date", "seq", "yes", "let", "eval", "break", "continue", "basename", "dirname",
]);
/** Programs whose operands are files they show. */
const READERS = new Set([
  "cat", "less", "more", "bat", "batcat", "nl", "wc", "xxd", "hexdump", "od", "strings", "file", "stat", "diff", "cmp", "tac",
  "sort", "uniq", "cut", "column", "md5sum", "sha1sum", "sha256sum", "pdftotext", "pdfinfo", "identify", "zcat", "readlink",
]);
/** Programs whose operands are folders they list. */
const LISTERS = new Set(["ls", "tree", "du", "exa", "eza", "lsd", "ll"]);
const SEARCHERS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack", "ugrep", "git-grep"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
const INTERPRETERS = new Set([
  "python", "python2", "python3", "pypy3", "node", "nodejs", "ruby", "perl", "php", "Rscript", "lua", "tsx", "ts-node",
  "pwsh", "osascript", "source", ".",
]);
/** Tools named with their subcommand (`cargo test`, `npm run build`). */
const TOOLS = new Set([
  "npm", "pnpm", "yarn", "bun", "deno", "npx", "pnpx", "bunx", "cargo", "go", "uv", "uvx", "pip", "pip3", "pipx", "poetry",
  "make", "cmake", "ninja", "gradle", "gradlew", "mvn", "just", "pytest", "vitest", "jest", "tsc", "eslint", "prettier",
  "ruff", "mypy", "black", "rustc", "rustup", "gcc", "g++", "clang", "cc", "javac", "java", "dotnet", "mix", "latexmk",
  "pdflatex", "xelatex", "lualatex", "bibtex", "biber", "pandoc", "docker", "podman", "tox", "nox", "hatch", "tauri",
]);
/** Runners whose `run` / `exec` / `x` names the script that follows. */
const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "deno", "uv", "poetry", "pipx"]);
const SCRIPT_FILE = /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|php|ps1|R)$/u;

/** Each program's options that take the next word as their value. */
const VALUED: Record<string, readonly string[]> = {
  head: ["-n", "-c"],
  tail: ["-n", "-c"],
  bat: ["-l", "-r", "-H", "-m", "--line-range", "--language", "--highlight-line", "--style", "--theme"],
  cut: ["-d", "-f", "-c", "-b"],
  sort: ["-k", "-t", "-o"],
  xxd: ["-l", "-s", "-c", "-g"],
  od: ["-A", "-t", "-N", "-j"],
  tree: ["-L", "-I", "-P"],
  du: ["-d"],
  eza: ["-L"],
  grep: ["-e", "-f", "-m", "-A", "-B", "-C", "-d", "-D"],
  rg: ["-e", "-f", "-g", "-t", "-T", "-m", "-A", "-B", "-C", "-M", "-j", "-r", "-E", "--glob", "--iglob", "--type",
    "--type-not", "--max-count", "--context", "--after-context", "--before-context", "--replace", "--max-depth",
    "--sort", "--sortr", "--colors", "--max-columns", "--threads", "--type-add", "--pre", "--encoding", "--max-filesize"],
  ag: ["-G", "-A", "-B", "-C", "-m", "--ignore", "--depth"],
  fd: ["-e", "-t", "-E", "-d", "-x", "-X", "-S", "--extension", "--type", "--exclude", "--max-depth", "--min-depth", "--changed-within", "--size"],
  sed: ["-e", "-f", "-l"],
  awk: ["-F", "-v", "-f"],
  jq: ["--indent", "-f"],
  xargs: ["-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a"],
  sudo: ["-u", "-g", "-C"],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  nice: ["-n"],
  env: ["-u", "-C", "-S"],
  git: ["-C", "-c"],
  truncate: ["-s", "-r"],
  perl: ["-e", "-E", "-I"],
};
/** jq options that take two values. */
const VALUED_TWICE = new Set(["--arg", "--argjson", "--slurpfile", "--rawfile"]);
VALUED.egrep = VALUED.grep;
VALUED.fgrep = VALUED.grep;
VALUED.ugrep = VALUED.grep;
VALUED["git-grep"] = VALUED.grep;
VALUED.batcat = VALUED.bat;
VALUED.fdfind = VALUED.fd;
VALUED.gawk = VALUED.awk;
VALUED.exa = VALUED.eza;

interface Parsed {
  operands: string[];
  /** Each option as written; the value of one that takes it, else `""`. */
  options: { name: string; value: string }[];
}

function parseArgs(program: string, args: readonly string[]): Parsed {
  const valued = VALUED[program] ?? [];
  const operands: string[] = [];
  const options: Parsed["options"] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === "--") {
      operands.push(...args.slice(at + 1));
      break;
    }
    if (arg.length > 1 && arg.startsWith("-")) {
      if (VALUED_TWICE.has(arg)) {
        options.push({ name: arg, value: args[at + 2] ?? "" });
        at += 2;
      } else if (valued.includes(arg) && at + 1 < args.length) {
        options.push({ name: arg, value: args[at + 1] });
        at += 1;
      } else options.push({ name: arg, value: "" });
    } else operands.push(arg);
  }
  return { operands, options };
}

const option = (parsed: Parsed, ...names: string[]) => parsed.options.find((o) => names.includes(o.name) || names.some((n) => n.startsWith("--") && o.name.startsWith(`${n}=`)));
const optionValue = (parsed: Parsed, ...names: string[]) => {
  const found = option(parsed, ...names);
  if (!found) return undefined;
  return found.value || found.name.slice(found.name.indexOf("=") + 1);
};
/** A short option cluster (`-pi`, `-rn`) or a long option naming `letter` / `long`. */
const hasFlag = (parsed: Parsed, letter: string, long?: string) => parsed.options.some((o) =>
  (long && (o.name === long || o.name.startsWith(`${long}=`))) || (/^-[A-Za-z]/u.test(o.name) && !o.name.startsWith("--") && o.name.slice(1).includes(letter)));

/** A word that names a file: no variable, no substitution. */
const concrete = (word: string) => word !== "" && word !== "-" && !word.includes("$(…)") && !/^\$\{?\w+\}?/u.test(word) && !word.startsWith("~");
/** A concrete word with no glob in it: a viewer could open it. */
const openable = (word: string) => concrete(word) && !/[*?[\]{}]/u.test(word);

function pathAct(kind: "read" | "edit", target: string, state: { cwd?: string }, extra: Partial<ShellAct> = {}): ShellAct | null {
  if (!concrete(target)) return null;
  return { kind, target, path: openable(target) || undefined, cwd: state.cwd, ...extra };
}

function actsOfSegment(segment: Segment, state: { cwd?: string }, acts: ShellAct[], depth: number): void {
  const words = [...segment.words];
  while (words.length && KEYWORDS.has(words[0])) words.shift();
  if (words.length && SKIP_SEGMENT.has(words[0])) return;
  // Assignments and wrappers ahead of the program (`rtk`, `sudo -u x`, `timeout 30`).
  let viaRtk = false;
  for (;;) {
    const head = words[0];
    if (head === undefined) break;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(head) && words.length > 1) {
      words.shift();
      continue;
    }
    if (!WRAPPERS.has(head) || words.length === 1) break;
    words.shift();
    if (head === "rtk") {
      viaRtk = true;
      if (words[0] === "proxy") words.shift();
      continue;
    }
    const valued = VALUED[head] ?? [];
    while (words.length > 1 && words[0].startsWith("-")) {
      const flag = words.shift() as string;
      if (valued.includes(flag)) words.shift();
    }
    if (head === "timeout" && /^\d/u.test(words[0] ?? "")) words.shift();
  }
  for (const redirect of segment.redirects) {
    if ((redirect.op === ">" || redirect.op === ">>") && redirect.target !== "/dev/null") {
      const act = pathAct("edit", redirect.target, state, { verb: redirect.op === ">>" ? "append" : "write" });
      if (act) acts.push(act);
    } else if (redirect.op === "<") {
      const act = pathAct("read", redirect.target, state);
      if (act) acts.push(act);
    }
  }
  if (words.length === 0) return;
  const program = words[0];
  // `$(cmd)` or `$EDITOR` as the program: what runs is not in the words
  // (a substitution is read on its own).
  if (!concrete(program)) return;
  let leaf = basename(program) || program;
  const args = words.slice(1);
  if (leaf === NAMES.sendCli) {
    const files = args.slice(args[0] === "--phone" || args[0] === "--desktop" ? 1 : 0);
    const act: ShellAct = { kind: "other", target: words.join(" "), cwd: state.cwd };
    if (files[0] === "-n") act.stdinName = files[1];
    else if (files[0] === "--" || !files[0]?.startsWith("-")) {
      act.sentFiles = (files[0] === "--" ? files.slice(1) : files).filter(openable);
    }
    acts.push(act);
    return;
  }
  if (leaf === "cd") {
    const to = args.find((arg) => !arg.startsWith("-"));
    if (to && concrete(to)) state.cwd = state.cwd && !to.startsWith("/") ? `${state.cwd}/${to}` : to;
    return;
  }
  if (leaf === "read" && viaRtk) leaf = "cat";
  if (NOISE.has(leaf)) return;
  if (leaf === "git" || leaf === "gh") {
    gitActs(leaf, args, segment, state, acts);
    return;
  }
  if (leaf === "xargs") {
    const parsed = parseArgs("xargs", args);
    const first = parsed.operands[0];
    if (first === undefined) return;
    // The files come from the input: a search through them is still a search.
    actsOfSegment({ words: args.slice(args.indexOf(first)), piped: false, redirects: [] }, state, acts, depth);
    return;
  }
  if (READERS.has(leaf) || leaf === "head" || leaf === "tail") {
    const parsed = parseArgs(leaf, args);
    const files = parsed.operands;
    if (files.length === 0) return;
    let extra: Partial<ShellAct> = {};
    const count = Number(optionValue(parsed, "-n", "--lines")
      ?? parsed.options.map((o) => /^-n?(\d+)$/u.exec(o.name)?.[1]).find(Boolean) ?? 10);
    if (leaf === "head" && Number.isFinite(count) && count > 0) extra = { lines: { from: 1, to: count } };
    else if (leaf === "tail" && Number.isFinite(count) && count > 0) extra = { last: count };
    const range = (leaf === "bat" || leaf === "batcat") ? optionValue(parsed, "-r", "--line-range") : undefined;
    const ranged = range ? /^(\d+)?:(\d+)?$/u.exec(range) : null;
    if (ranged) extra = { lines: { from: Number(ranged[1] ?? 1), to: ranged[2] ? Number(ranged[2]) : 0 } };
    for (const file of files) {
      const act = pathAct("read", file, state, extra);
      if (act) acts.push(act);
    }
    return;
  }
  if (LISTERS.has(leaf)) {
    const parsed = parseArgs(leaf, args);
    const dirs = parsed.operands.length ? parsed.operands : [state.cwd ?? "."];
    for (const dir of dirs) {
      const act = pathAct("read", dir, state, { dir: true, path: undefined });
      if (act) acts.push(act);
    }
    return;
  }
  if (leaf === "sed" || (leaf === "perl" && hasFlag(parseArgs(leaf, args), "i"))) {
    sedActs(leaf, args, state, acts);
    return;
  }
  if (leaf === "awk" || leaf === "gawk" || leaf === "jq" || leaf === "yq") {
    const parsed = parseArgs(leaf, args);
    const scripted = option(parsed, "-f") !== undefined;
    const files = parsed.operands.slice(scripted ? 0 : 1);
    for (const file of files) {
      const act = pathAct("read", file, state);
      if (act) acts.push(act);
    }
    return;
  }
  if (SEARCHERS.has(leaf)) {
    searchActs(leaf, args, segment.piped, state, acts);
    return;
  }
  if (leaf === "find" || leaf === "fd" || leaf === "fdfind" || leaf === "locate" || leaf === "plocate") {
    findActs(leaf, args, state, acts, depth);
    return;
  }
  if (EDIT_VERBS[leaf]) {
    editActs(leaf, args, state, acts);
    return;
  }
  if (SHELLS.has(leaf)) {
    // `bash -c '…'`, `bash -lc '…'`: the command string is read as commands.
    const inline = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/u.test(arg));
    if (inline >= 0 && args[inline + 1] !== undefined) {
      if (depth < MAX_DEPTH) acts.push(...actsOfText(args[inline + 1], depth + 1));
      return;
    }
    acts.push(interpreterAct(leaf, args, state));
    return;
  }
  if (INTERPRETERS.has(leaf)) {
    acts.push(interpreterAct(leaf, args, state));
    return;
  }
  if (TOOLS.has(leaf)) {
    acts.push(toolAct(leaf, args));
    return;
  }
  if (program.includes("/") || SCRIPT_FILE.test(program)) {
    acts.push({ kind: "run", target: program, path: openable(program) || undefined, cwd: state.cwd, more: args.join(" ") || undefined });
    return;
  }
  acts.push({ kind: "other", target: [leaf, ...args].join(" ") });
}

function gitActs(leaf: string, args: readonly string[], segment: Segment, state: { cwd?: string }, acts: ShellAct[]): void {
  const rest = [...args];
  // Global options ahead of the subcommand (`git -C dir`, `-c k=v`, `--no-pager`).
  while (rest.length && rest[0].startsWith("-")) {
    const flag = rest.shift() as string;
    if (leaf === "git" && (flag === "-C" || flag === "-c")) rest.shift();
  }
  if (leaf === "git" && rest[0] === "grep") {
    searchActs("git-grep", rest.slice(1), segment.piped, state, acts);
    return;
  }
  acts.push({ kind: "git", target: [leaf, ...rest].join(" ") });
}

function sedActs(leaf: string, args: readonly string[], state: { cwd?: string }, acts: ShellAct[]): void {
  const parsed = parseArgs(leaf, args);
  const inPlace = hasFlag(parsed, "i", "--in-place");
  if (leaf === "perl") {
    for (const file of parsed.operands) {
      const act = pathAct("edit", file, state, { verb: "edit" });
      if (act) acts.push(act);
    }
    return;
  }
  const script = option(parsed, "-e", "-f") ? undefined : parsed.operands[0];
  const files = parsed.operands.slice(script === undefined ? 0 : 1);
  if (files.length === 0) return;
  let lines: ShellAct["lines"];
  const range = script && hasFlag(parsed, "n", "--quiet") ? /^(\d+)(?:,(\d+|\$))?p$/u.exec(script.trim()) : null;
  if (range) lines = { from: Number(range[1]), to: range[2] === undefined ? Number(range[1]) : range[2] === "$" ? 0 : Number(range[2]) };
  for (const file of files) {
    const act = inPlace ? pathAct("edit", file, state, { verb: "edit" }) : pathAct("read", file, state, lines ? { lines } : {});
    if (act) acts.push(act);
  }
}

function searchActs(leaf: string, args: readonly string[], piped: boolean, state: { cwd?: string }, acts: ShellAct[]): void {
  const parsed = parseArgs(leaf, args);
  const listing = leaf === "rg" && option(parsed, "--files") !== undefined;
  const pattern = listing ? undefined : optionValue(parsed, "-e", "--regexp") ?? parsed.operands[0];
  const where = parsed.operands.slice(listing || option(parsed, "-e", "--regexp") ? 0 : 1);
  // `… | grep x` filters the output before it: no search of the files.
  if (piped && where.length === 0) return;
  if (listing) {
    acts.push({ kind: "search", target: "--files", more: where.join(" ") || undefined, cwd: state.cwd });
    return;
  }
  if (pattern === undefined) return;
  acts.push({ kind: "search", target: pattern, more: where.join(" ") || undefined, cwd: state.cwd });
}

function findActs(leaf: string, args: readonly string[], state: { cwd?: string }, acts: ShellAct[], depth: number): void {
  if (leaf !== "find") {
    const parsed = parseArgs(leaf === "fdfind" ? "fd" : leaf, args);
    const pattern = parsed.operands[0] ?? "*";
    const ext = optionValue(parsed, "-e", "--extension");
    acts.push({ kind: "search", target: ext ? `${pattern === "*" ? "" : pattern}*.${ext}` : pattern, more: parsed.operands.slice(1).join(" ") || undefined, cwd: state.cwd });
    return;
  }
  const roots: string[] = [];
  let at = 0;
  while (at < args.length && !/^[-(!]/u.test(args[at])) roots.push(args[at++]);
  const names: string[] = [];
  for (; at < args.length; at += 1) {
    const arg = args[at];
    if (/^-(?:i?name|i?path|i?wholename|i?regex)$/u.test(arg) && args[at + 1] !== undefined) names.push(args[++at]);
    else if ((arg === "-exec" || arg === "-execdir" || arg === "-ok") && depth < MAX_DEPTH) {
      const end = args.findIndex((word, index) => index > at && (word === ";" || word === "+"));
      const stop = end < 0 ? args.length : end;
      actsOfSegment({ words: args.slice(at + 1, stop).filter((word) => word !== "{}"), piped: false, redirects: [] }, state, acts, depth + 1);
      at = stop;
    }
  }
  acts.push({ kind: "search", target: names.join(" ") || roots.join(" ") || ".", more: names.length ? roots.join(" ") || undefined : undefined, cwd: state.cwd });
}

const EDIT_VERBS: Record<string, ShellEditVerb> = {
  rm: "remove", rmdir: "remove", unlink: "remove", shred: "remove", mkdir: "mkdir", touch: "touch", mv: "move", cp: "copy",
  ln: "link", chmod: "chmod", chown: "chmod", tee: "write", truncate: "write", install: "copy", rsync: "copy",
};

function editActs(leaf: string, args: readonly string[], state: { cwd?: string }, acts: ShellAct[]): void {
  const parsed = parseArgs(leaf, args);
  let verb = EDIT_VERBS[leaf];
  let files = parsed.operands;
  if (leaf === "chmod" || leaf === "chown") files = files.slice(1);
  if (leaf === "tee" && hasFlag(parsed, "a", "--append")) verb = "append";
  if ((leaf === "mv" || leaf === "cp" || leaf === "ln" || leaf === "install" || leaf === "rsync") && files.length >= 2) {
    const to = files[files.length - 1];
    const act = pathAct("edit", to, state, { verb, more: files.slice(0, -1).join(" ") });
    if (act) acts.push(act);
    return;
  }
  for (const file of files) {
    const act = pathAct("edit", file, state, { verb, dir: verb === "mkdir" || leaf === "rmdir" || undefined });
    if (act) acts.push(act);
  }
}

/** `bash x.sh a b`, `bash` fed on stdin. */
function scriptAct(leaf: string, operands: readonly string[], state: { cwd?: string }): ShellAct {
  const [script, ...rest] = operands;
  if (!script || script === "-") return { kind: "run", target: `${leaf} -` };
  return { kind: "run", target: script, path: openable(script) || undefined, cwd: state.cwd, more: rest.join(" ") || undefined };
}

function interpreterAct(leaf: string, args: readonly string[], state: { cwd?: string }): ShellAct {
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === "-c" || arg === "-e" || arg === "--eval" || arg === "-p" || arg === "-E") {
      return { kind: "run", target: `${leaf} ${arg}`, more: (args[at + 1] ?? "").split("\n", 1)[0] || undefined };
    }
    if (arg === "-m") return { kind: "run", target: `${leaf} -m ${args[at + 1] ?? ""}`.trim(), more: args.slice(at + 2).join(" ") || undefined };
    if (arg === "-W" || arg === "-X" || arg === "-r" || arg === "--require" || arg === "--import") {
      at += 1;
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") continue;
    return scriptAct(leaf, args.slice(at), state);
  }
  return { kind: "run", target: `${leaf} -` };
}

function toolAct(leaf: string, args: readonly string[]): ShellAct {
  const name = [leaf];
  const used = new Set<number>();
  const at = args.findIndex((arg) => !arg.startsWith("-"));
  if (at >= 0) {
    name.push(args[at]);
    used.add(at);
    if (RUNNERS.has(leaf) && ["run", "exec", "x", "dlx", "task"].includes(args[at]) && args[at + 1] !== undefined) {
      name.push(args[at + 1]);
      used.add(at + 1);
    }
  }
  const rest = args.filter((_, index) => !used.has(index));
  return { kind: "run", target: name.join(" "), more: rest.join(" ") || undefined };
}

// ── The list ────────────────────────────────────────────────────────────────

/** One act as a row of the list: `key` is its steering / pick key, `row` the
 *  command it came from. */
export interface ShellActRow {
  key: string;
  act: ShellAct;
  row: ShellRow;
}

/** The acts of one kind, newest command first; `key` is its header row's
 *  steering key (never a path, a URL or a row's key). */
export interface ShellActGroup {
  kind: ShellActKind;
  key: string;
  rows: ShellActRow[];
}

/** `rows` (newest first) read as acts and grouped by kind, in
 *  `SHELL_ACT_KINDS` order; a kind no command did has no group. */
export function shellActGroupsOf(rows: readonly ShellRow[]): ShellActGroup[] {
  const byKind = new Map<ShellActKind, ShellActRow[]>();
  for (const row of rows) {
    shellActsOf(row.shell.command).forEach((act, index) => {
      const list = byKind.get(act.kind) ?? [];
      list.push({ key: `${row.key}~${index}`, act, row });
      byKind.set(act.kind, list);
    });
  }
  return SHELL_ACT_KINDS.filter((kind) => byKind.has(kind))
    .map((kind) => ({ kind, key: `shellgroup:${kind}`, rows: byKind.get(kind) ?? [] }));
}

/** `groups` cut to the rows whose act, command or description holds `query`
 *  (case ignored, every word of it somewhere); a group left empty goes. */
export function filterShellActGroups(groups: readonly ShellActGroup[], query: string): ShellActGroup[] {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [...groups];
  return groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter(({ act, row }) => {
        const hay = `${act.target}\n${act.more ?? ""}\n${row.shell.command}\n${row.shell.description ?? ""}`.toLowerCase();
        return words.every((word) => hay.includes(word));
      }),
    }))
    .filter((group) => group.rows.length > 0);
}
