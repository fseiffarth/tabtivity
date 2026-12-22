// The size budget: a source file holds at most LIMIT lines. A file already
// over it when the gate landed is listed in size-budget-baseline.json with its
// line count, and may only shrink.
//
//   node scripts/size-budget.mjs                    check; exit 1 and list every file over its budget
//   node scripts/size-budget.mjs --update [path…]   lower the baseline to the tree (all entries, or
//                                                   just these); never raises a number
//   node scripts/size-budget.mjs --report           the largest files, and what is over the limit
//   node scripts/size-budget.mjs --init             write the first baseline
//   … --root <dir>                                  run against another checkout
//
// In a commit, name the paths it shrinks: the tree may hold other sessions'
// uncommitted edits, and a number recorded from those fails the commit in CI.
// Raising a number is a hand edit of the JSON and needs the user's say-so.
//
// Every run reads the whole tree, tracked and untracked-not-ignored. Paths are
// relative to the repo root; lines are counted as `wc -l` does.
import { execFileSync } from "node:child_process";
import console from "node:console";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const LIMIT = 1500;
const BASELINE = "scripts/size-budget-baseline.json";

// ---------------------------------------------------------------------------
// What is counted, and every exclusion.
// ---------------------------------------------------------------------------
const COUNTED = [/\.(ts|tsx|rs)$/, /^scripts\/.*\.mjs$/];
const EXCLUDED = [
  /(^|\/)__tests__\//,
  /\.test\.[^/]+$/,
  // Rust tests in files of their own: anything under a `tests/` directory (a
  // crate's, or a module's), a sibling `tests.rs`, and `<what>_tests.rs`.
  /(^|\/)tests\/.*\.rs$/,
  /(^|\/|_)tests\.rs$/,
  // The dictionaries: one line per string.
  /^src\/lib\/i18n\/(en|de|es|fr|it)\.ts$/,
  // The untested-pill register: one row per new feature.
  /^src\/lib\/untested\.ts$/,
  // Vendored code.
  /^src-tauri\/patches\//,
];
/** A generated file, by its first line. */
const GENERATED = "// Generated from";

const counted = (file) => COUNTED.some((re) => re.test(file)) && !EXCLUDED.some((re) => re.test(file));

function fail(message) {
  console.error(`size budget: ${message}`);
  process.exit(2);
}

function countLines(buffer) {
  let lines = 0;
  for (let at = buffer.indexOf(10); at !== -1; at = buffer.indexOf(10, at + 1)) lines++;
  return lines;
}

/** The bytes of a regular file, null for anything else. Checked on the open
 *  file, not the path, so nothing can be swapped in between. */
function readRegular(full) {
  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(full, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return null;
    throw error;
  }
  try {
    return fs.fstatSync(fd).isFile() ? fs.readFileSync(fd) : null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Path → line count of every counted file. A tracked file missing from the
 *  worktree, a symlink and a generated file are left out. */
function measure(root) {
  const listed = execFileSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], {
    cwd: root, encoding: "utf8", maxBuffer: 1 << 28,
  });
  const sizes = new Map();
  for (const file of new Set(listed.split("\0"))) {
    if (!counted(file)) continue;
    const full = path.join(root, file);
    const buffer = readRegular(full);
    if (!buffer) continue;
    if (buffer.toString("latin1", 0, GENERATED.length) === GENERATED) continue;
    sizes.set(file, countLines(buffer));
  }
  return sizes;
}

const TEST_MOD =
  /^[ \t]*#\[cfg\((?:test|all\((?![^\]]*not\(test)[^\]]*\btest\b[^\]]*\))\)\]\s*(?:(?:#\[[^\]]*\]|\/\/.*\r?\n)\s*)*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/gm;
/** What may hold a brace that is not code (comments, strings, chars), or a brace. */
const RUST_TOKEN =
  /\/\/.*|\/\*[\s\S]*?\*\/|\bb?r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[^\n]?[^'\n]*|[^\\'\n])'|[{}]/gu;

/** Lines of a Rust source inside inline `#[cfg(test)] mod … { … }` blocks. */
function inlineTestLines(source) {
  let lines = 0;
  TEST_MOD.lastIndex = 0;
  for (let mod = TEST_MOD.exec(source); mod; mod = TEST_MOD.exec(source)) {
    let end = source.length;
    let depth = 1;
    RUST_TOKEN.lastIndex = TEST_MOD.lastIndex;
    for (let token = RUST_TOKEN.exec(source); token; token = RUST_TOKEN.exec(source)) {
      if (token[0] === "{") depth++;
      else if (token[0] === "}" && --depth === 0) {
        end = RUST_TOKEN.lastIndex;
        break;
      }
    }
    lines += source.slice(mod.index, end).split("\n").length;
    TEST_MOD.lastIndex = end;
  }
  return lines;
}

/** The inline test lines of a file that fits `budget` without them, else 0. */
function overOnlyByTests(root, file, lines, budget) {
  if (!file.endsWith(".rs")) return 0;
  const tests = inlineTestLines(fs.readFileSync(path.join(root, file), "utf8"));
  return lines - tests <= budget ? tests : 0;
}

/** The baseline as a Map, or null when there is none. */
function readBaseline(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, BASELINE), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let entries;
  try {
    entries = Object.entries(JSON.parse(text));
  } catch (error) {
    fail(`${BASELINE} is not valid JSON: ${error.message}`);
  }
  for (const [file, lines] of entries) {
    if (!Number.isInteger(lines)) fail(`${BASELINE}: ${file} has no whole line count`);
  }
  return new Map(entries);
}

function writeBaseline(root, baseline) {
  const sorted = Object.fromEntries([...baseline].sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(path.join(root, BASELINE), `${JSON.stringify(sorted, null, 2)}\n`);
}

const linesOver = (sizes) => [...sizes.values()].reduce((sum, lines) => sum + Math.max(0, lines - LIMIT), 0);
const oversize = (sizes) => [...sizes].filter(([, lines]) => lines > LIMIT).sort((a, b) => b[1] - a[1]);

function check(root) {
  const sizes = measure(root);
  const baseline = readBaseline(root) ?? new Map();
  const over = oversize(sizes)
    .map(([file, lines]) => ({ file, lines, budget: Math.max(LIMIT, baseline.get(file) ?? LIMIT) }))
    .filter(({ lines, budget }) => lines > budget);
  const loose = [...baseline].filter(([file, lines]) => {
    const now = sizes.get(file) ?? 0;
    return now <= LIMIT || now < lines;
  });
  const note = loose.length ? `${loose.length} entries can tighten: --update` : "";

  if (!over.length) {
    console.log(`size budget: ok, ${baseline.size} files on the baseline, ${linesOver(sizes)} lines over the limit`);
    if (note) console.log(note);
    return 0;
  }
  console.log(`size budget: ${over.length} over budget`);
  for (const { file, lines, budget } of over) {
    console.log(`  ${file}  ${lines} / ${budget}  (+${lines - budget})`);
    const tests = overOnlyByTests(root, file, lines, budget);
    if (tests) {
      console.log(`    over only because of its inline test module (${tests} lines): move the tests to a sibling tests.rs`);
    }
  }
  console.log(`A new file holds at most ${LIMIT} lines; one listed in ${BASELINE} may only shrink.`);
  console.log("Split the file. Raising its number needs the user's say-so.");
  if (note) console.log(note);
  return 1;
}

function update(root, paths) {
  const baseline = readBaseline(root);
  if (!baseline) fail(`no ${BASELINE}; --init writes the first one`);
  const only = paths.map((file) => path.posix.normalize(file.replaceAll("\\", "/")));
  const unknown = only.filter((file) => !baseline.has(file));
  if (unknown.length) fail(`not in ${BASELINE}: ${unknown.join(", ")}`);

  const sizes = measure(root);
  const refused = [];
  let lowered = 0;
  let dropped = 0;
  for (const file of only.length ? new Set(only) : [...baseline.keys()]) {
    const was = baseline.get(file);
    const now = sizes.get(file) ?? 0;
    if (now <= LIMIT) {
      baseline.delete(file);
      dropped++;
    } else if (now < was) {
      baseline.set(file, now);
      lowered++;
    } else if (now > was) {
      refused.push(`  ${file}  ${now} / ${was}  (+${now - was})`);
    }
  }
  if (lowered || dropped) writeBaseline(root, baseline);
  console.log(`size budget: ${lowered} lowered, ${dropped} dropped, ${baseline.size} files on the baseline`);
  if (!refused.length) return 0;
  console.log(`not raised, --update only lowers:\n${refused.join("\n")}`);
  return 1;
}

function init(root) {
  if (fs.existsSync(path.join(root, BASELINE))) fail(`${BASELINE} exists; --update lowers it`);
  const sizes = measure(root);
  const baseline = new Map(oversize(sizes));
  writeBaseline(root, baseline);
  console.log(`size budget: ${baseline.size} files on the baseline, ${linesOver(sizes)} lines over the limit`);
  return 0;
}

function report(root) {
  const sizes = measure(root);
  const over = oversize(sizes);
  console.log(`Furthest over ${LIMIT} lines:`);
  for (const [file, lines] of over.slice(0, 20)) console.log(`  ${String(lines).padStart(6)}  ${file}`);
  const byTests = over
    .map(([file, lines]) => ({ file, lines, tests: overOnlyByTests(root, file, lines, LIMIT) }))
    .filter(({ tests }) => tests);
  console.log(`\nOver only because of an inline test module (move it to a sibling tests.rs): ${byTests.length}`);
  for (const { file, lines, tests } of byTests) console.log(`  ${String(lines).padStart(6)}  ${file}  (${tests} in tests)`);
  console.log(`\n${over.length} of ${sizes.size} files over the limit, ${linesOver(sizes)} lines over it`);
  return 0;
}

const args = process.argv.slice(2);
let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rootAt = args.indexOf("--root");
if (rootAt !== -1) {
  const [, dir] = args.splice(rootAt, 2);
  if (!dir) fail("--root needs a directory");
  root = path.resolve(dir);
}
const [mode, ...rest] = args;
if (mode === "--update" && !rest.some((arg) => arg.startsWith("--"))) process.exitCode = update(root, rest);
else if (rest.length) fail(`unexpected argument: ${rest[0]}`);
else if (mode === undefined) process.exitCode = check(root);
else if (mode === "--init") process.exitCode = init(root);
else if (mode === "--report") process.exitCode = report(root);
else fail(`unknown argument: ${mode}`);
