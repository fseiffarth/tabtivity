/**
 * The size budget gate (`scripts/size-budget.mjs`) against throwaway repos:
 * the oversize files live there, never in this tree, where the gate itself
 * would trip on them.
 */
// @ts-expect-error node:child_process has no type declarations in this project (no @types/node)
import { execFileSync, spawnSync } from "node:child_process";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error node:os has no type declarations in this project (no @types/node)
import { tmpdir } from "node:os";
// @ts-expect-error node:path has no type declarations in this project (no @types/node)
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

declare const process: { env: Record<string, string | undefined> };

const BASELINE = "scripts/size-budget-baseline.json";
const lines = (count: number) => "x\n".repeat(count);

let root: string;

/** The environment without the caller's git: a `GIT_INDEX_FILE` or `GIT_DIR`
 *  left in it would send `git add` here into the caller's own index, and a
 *  user-wide ignore file would hide the files under test. */
const env = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  XDG_CONFIG_HOME: join(root, ".git", "no-config"),
});
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env: env(), stdio: "ignore" });

const write = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const setBaseline = (entries: Record<string, number>) => write(BASELINE, `${JSON.stringify(entries, null, 2)}\n`);
const baselineText = (): string => readFileSync(join(root, BASELINE), "utf8");
const baseline = (): Record<string, number> => JSON.parse(baselineText());
const budget = (...args: string[]): { status: number; stdout: string; stderr: string } =>
  spawnSync("node", ["scripts/size-budget.mjs", "--root", root, ...args], { encoding: "utf8", env: env(), timeout: 15000 });

/** `code` plain lines, then an inline test module of `tests` lines. The braces
 *  in its strings, chars and comments must not end or extend the module. */
const rustWithTests = (code: number, tests: number) => {
  const head = ["#[cfg(test)]", "mod tests {", '    const A: &str = r#"', "}", '"#;', "    const B: char = '{'; // {", '    const C: &str = "\\"{";'];
  return lines(code) + [...head, ...Array(tests - head.length - 1).fill("    // t"), "}"].join("\n") + "\n";
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "size-budget-"));
  git("init", "-q");
  mkdirSync(join(root, "scripts"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the size budget check", () => {
  it("passes a file at the limit and fails an untracked one over it", () => {
    write("src/a.ts", lines(1500));
    expect(budget().status).toBe(0);
    write("src/b.tsx", lines(1501));
    const run = budget();
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("src/b.tsx  1501 / 1500  (+1)");
    expect(run.stdout).not.toContain("src/a.ts");
  });

  it("counts newlines, as wc -l does", () => {
    write("src/a.ts", `${lines(1500)}no newline`);
    expect(budget().status).toBe(0);
  });

  it("fails a tracked file and a script over the limit", () => {
    write("src-tauri/src/a.rs", lines(1600));
    write("scripts/a.mjs", lines(1700));
    write("docs/a.mjs", lines(1800));
    git("add", "-A");
    const run = budget();
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("src-tauri/src/a.rs  1600 / 1500  (+100)");
    expect(run.stdout).toContain("scripts/a.mjs  1700 / 1500  (+200)");
    expect(run.stdout).not.toContain("docs/a.mjs");
  });

  it("holds a baseline file to its number", () => {
    setBaseline({ "src/a.ts": 2000 });
    write("src/a.ts", lines(2000));
    const ok = budget();
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("ok, 1 files on the baseline, 500 lines over the limit");
    expect(ok.stdout).not.toContain("can tighten");
    write("src/a.ts", lines(2001));
    const grown = budget();
    expect(grown.status).toBe(1);
    expect(grown.stdout).toContain("src/a.ts  2001 / 2000  (+1)");
  });

  it("only notes entries that can tighten", () => {
    setBaseline({ "src/gone.ts": 1800, "src/lower.ts": 2000, "src/small.ts": 1900 });
    write("src/lower.ts", lines(1700));
    write("src/small.ts", lines(10));
    const run = budget();
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("3 entries can tighten: --update");
  });

  it.each([
    "src/__tests__/a.ts",
    "src/lib/a.test.ts",
    "scripts/a.test.mjs",
    "src-tauri/src/a/tests.rs",
    "src-tauri/src/a/native_tests.rs",
    "src-tauri/src/a/tests/helper.rs",
    "src-tauri/tests/it.rs",
    "src-tauri/patches/drag/src/lib.rs",
    "src/lib/i18n/de.ts",
    "src/lib/untested.ts",
    "docs/a.md",
  ])("does not count %s", (file) => {
    write(file, lines(1600));
    const run = budget();
    expect(run.status, run.stdout).toBe(0);
  });

  it.each(["src-tauri/src/latests.rs", "src-tauri/src/testing.rs", "src/lib/i18n/index.ts", "src/lib/other/untested.ts"])(
    "still counts %s",
    (file) => {
      write(file, lines(1600));
      expect(budget().status).toBe(1);
    },
  );

  it("does not count a generated file, by its first line only", () => {
    write("src/a.ts", `// Generated from a table — do not edit.\n${lines(1600)}`);
    expect(budget().status).toBe(0);
    write("src/a.ts", `\n// Generated from a table — do not edit.\n${lines(1600)}`);
    expect(budget().status).toBe(1);
  });

  it("ignores an ignored file and a tracked one deleted from the worktree", () => {
    write(".gitignore", "out/\n");
    write("out/a.ts", lines(1600));
    write("src/a.ts", lines(1600));
    git("add", "-A");
    rmSync(join(root, "src/a.ts"));
    const run = budget();
    expect(run.status, run.stdout).toBe(0);
  });

  it("names the move when only an inline test module is over", () => {
    write("src-tauri/src/a.rs", rustWithTests(1400, 200));
    write("src-tauri/src/b.rs", rustWithTests(1501, 200));
    const run = budget();
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/a\.rs {2}1600 \/ 1500 {2}\(\+100\)\n.*inline test module \(200 lines\): move the tests to a sibling tests\.rs/);
    expect(run.stdout.match(/inline test module/g)).toHaveLength(1);
  });

  it("is not stalled by a slash banner under a #[cfg(test)] item", () => {
    write("src-tauri/src/a.rs", `${lines(1600)}#[cfg(test)]\n${"/".repeat(80)}\nfn helper() {}\n`);
    write("src-tauri/src/b.rs", rustWithTests(1400, 200).replace("mod tests", `${"/".repeat(80)}\nmod tests`));
    const run = budget();
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("src-tauri/src/a.rs  1603 / 1500  (+103)\n  src-tauri/src/b.rs  1601");
    expect(run.stdout).toContain("inline test module (201 lines)");
  });

  it("leaves a caller's git index alone", () => {
    const before = process.env.GIT_INDEX_FILE;
    const index = join(root, "caller-index");
    process.env.GIT_INDEX_FILE = index;
    try {
      write("src/a.ts", lines(1600));
      git("add", "-A");
      expect(budget().status).toBe(1);
      expect(existsSync(index)).toBe(false);
    } finally {
      if (before === undefined) delete process.env.GIT_INDEX_FILE;
      else process.env.GIT_INDEX_FILE = before;
    }
  });

  it("refuses a baseline it cannot read", () => {
    write(BASELINE, "<<<<<<<\n");
    const run = budget();
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("not valid JSON");
  });
});

describe("the size budget baseline", () => {
  it("--init lists the oversize files by path, and --update leaves it byte-identical", () => {
    write("src/b.ts", lines(1600));
    write("src/a.ts", lines(1501));
    write("src/small.ts", lines(1500));
    expect(budget("--init").status).toBe(0);
    const text = baselineText();
    expect(text).toBe('{\n  "src/a.ts": 1501,\n  "src/b.ts": 1600\n}\n');
    expect(budget("--update").status).toBe(0);
    expect(baselineText()).toBe(text);
    expect(budget().status).toBe(0);
  });

  it("--init refuses an existing baseline", () => {
    setBaseline({});
    write("src/a.ts", lines(1600));
    const run = budget("--init");
    expect(run.status).toBe(2);
    expect(baseline()).toEqual({});
  });

  it("--update lowers and drops, and never raises or adds", () => {
    setBaseline({ "src/gone.ts": 1800, "src/grown.ts": 1700, "src/lower.ts": 2000, "src/small.ts": 1900 });
    write("src/grown.ts", lines(1750));
    write("src/lower.ts", lines(1600));
    write("src/small.ts", lines(1500));
    write("src/new.ts", lines(1900));
    const run = budget("--update");
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("src/grown.ts  1750 / 1700  (+50)");
    expect(baseline()).toEqual({ "src/grown.ts": 1700, "src/lower.ts": 1600 });
  });

  it("--update with paths leaves the other entries alone", () => {
    setBaseline({ "src/a.ts": 2000, "src/b.ts": 2000, "src/c.ts": 2000 });
    write("src/a.ts", lines(1600));
    write("src/b.ts", lines(1600));
    expect(budget("--update", "src/a.ts", "./src/c.ts").status).toBe(0);
    expect(baseline()).toEqual({ "src/a.ts": 1600, "src/b.ts": 2000 });
  });

  it("--update refuses a path that is not listed, and a missing baseline", () => {
    expect(budget("--update").status).toBe(2);
    expect(existsSync(join(root, BASELINE))).toBe(false);
    setBaseline({ "src/a.ts": 2000 });
    write("src/b.ts", lines(1600));
    const run = budget("--update", "src/b.ts");
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("src/b.ts");
    expect(baseline()).toEqual({ "src/a.ts": 2000 });
  });

  it("--report totals the lines over the limit and lists the test-module moves", () => {
    write("src/a.ts", lines(1800));
    write("src-tauri/src/a.rs", rustWithTests(1400, 200));
    const run = budget("--report");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("1600  src-tauri/src/a.rs  (200 in tests)");
    expect(run.stdout).toContain("2 of 2 files over the limit, 400 lines over it");
  });

  it("rejects an unknown argument", () => {
    expect(budget("--updaet").status).toBe(2);
    expect(budget("--report", "src/a.ts").status).toBe(2);
  });
});
