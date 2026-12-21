import { describe, expect, it } from "vitest";
import { filterShellActGroups, shellActGroupsOf, shellActsOf, type ShellAct } from "../../../mobile-web/src/terminal/shellTrace";
import { shellRowsOf } from "../../../mobile-web/src/terminal/shellGroups";

/** The acts as `kind target` lines, the parts a test cares about. */
const brief = (command: string) => shellActsOf(command).map((act) => `${act.kind} ${act.target}`);
const one = (command: string): ShellAct => {
  const acts = shellActsOf(command);
  expect(acts).toHaveLength(1);
  return acts[0];
};

describe("shellActsOf: a command read as what it did", () => {
  it("reads the files a viewer would show, with the lines it looked at", () => {
    expect(one("sed -n '10,40p' src/a.ts")).toMatchObject({ kind: "read", target: "src/a.ts", path: true, lines: { from: 10, to: 40 } });
    expect(one("sed -n 4130,4215p src/styles/x.css")).toMatchObject({ lines: { from: 4130, to: 4215 } });
    expect(one("sed -n '5,$p' a.md")).toMatchObject({ lines: { from: 5, to: 0 } });
    expect(one("head -n 20 a.txt")).toMatchObject({ kind: "read", lines: { from: 1, to: 20 } });
    expect(one("head -50 a.txt")).toMatchObject({ lines: { from: 1, to: 50 } });
    expect(one("tail -n 30 log.txt")).toMatchObject({ kind: "read", last: 30 });
    expect(brief("cat a.ts b.ts")).toEqual(["read a.ts", "read b.ts"]);
    expect(brief("rtk read src/x.ts")).toEqual(["read src/x.ts"]);
    expect(one("ls -la src")).toMatchObject({ kind: "read", target: "src", dir: true });
    expect(one("ls -la src").path).toBeUndefined();
    expect(one("bat -r 3:9 a.rs")).toMatchObject({ lines: { from: 3, to: 9 } });
  });

  it("reads past cd, env, wrappers and pipes; a filter after a pipe is no file read", () => {
    expect(shellActsOf("cd /home/x/proj && rtk proxy cat a.ts | head -20")).toEqual([
      { kind: "read", target: "a.ts", path: true, cwd: "/home/x/proj" },
    ]);
    expect(brief("RUST_LOG=debug timeout 30 cargo test -q")).toEqual(["run cargo test"]);
    expect(brief("ps aux | grep needle | wc -l")).toEqual(["other ps aux"]);
  });

  it("names what was searched for and where", () => {
    expect(one("rg -n \"foo|bar\" src docs -g '*.ts'")).toMatchObject({ kind: "search", target: "foo|bar", more: "src docs" });
    expect(one("grep -rn -e needle lib")).toMatchObject({ kind: "search", target: "needle", more: "lib" });
    expect(one("git grep -n TODO -- src")).toMatchObject({ kind: "search", target: "TODO", more: "src" });
    expect(one("find src -name '*.test.ts' -type f")).toMatchObject({ kind: "search", target: "*.test.ts", more: "src" });
    expect(one("fd -e rs agent src-tauri")).toMatchObject({ kind: "search", target: "agent*.rs", more: "src-tauri" });
    expect(one("rg --files src | head")).toMatchObject({ kind: "search", target: "--files", more: "src" });
    expect(brief("rg -l foo | xargs grep -n bar")).toEqual(["search foo", "search bar"]);
  });

  it("names the scripts and tools it ran", () => {
    expect(one("scripts/gates-job.sh wait /tmp/x")).toMatchObject({ kind: "run", target: "scripts/gates-job.sh", path: true, more: "wait /tmp/x" });
    expect(one("bash scripts/build.sh --fast")).toMatchObject({ kind: "run", target: "scripts/build.sh", more: "--fast" });
    expect(one("python3 -I tools/x.py a")).toMatchObject({ kind: "run", target: "tools/x.py", more: "a" });
    expect(one("python3 -m pytest -q")).toMatchObject({ kind: "run", target: "python3 -m pytest", more: "-q" });
    expect(one("npm run build 2>&1 | tail -40")).toMatchObject({ kind: "run", target: "npm run build" });
    expect(one("npx vitest run src/x.test.ts")).toMatchObject({ kind: "run", target: "npx vitest", more: "run src/x.test.ts" });
    expect(one("cargo test -p mycrate --lib")).toMatchObject({ kind: "run", target: "cargo test", more: "-p mycrate --lib" });
    // A heredoc's body is the script's text, not commands.
    expect(brief("python3 - <<'EOF'\nimport os\nprint(open('a').read())\nEOF")).toEqual(["run python3 -"]);
  });

  it("names the files it changed and how", () => {
    expect(one("sed -i 's/a/b/' src/x.ts")).toMatchObject({ kind: "edit", target: "src/x.ts", verb: "edit" });
    expect(one("perl -pi -e 's/a/b/' x.txt")).toMatchObject({ kind: "edit", target: "x.txt", verb: "edit" });
    expect(one("rm -rf build/out")).toMatchObject({ kind: "edit", target: "build/out", verb: "remove" });
    expect(one("mv a.ts b.ts")).toMatchObject({ kind: "edit", target: "b.ts", verb: "move", more: "a.ts" });
    expect(one("mkdir -p docs/new")).toMatchObject({ kind: "edit", verb: "mkdir", dir: true });
    expect(shellActsOf("cat > notes.md <<'EOF'\n# Title\nrm -rf /\nEOF")).toEqual([
      { kind: "edit", target: "notes.md", path: true, verb: "write" },
    ]);
    expect(one("echo hi >> log.txt")).toMatchObject({ kind: "edit", target: "log.txt", verb: "append" });
    expect(brief("cargo build 2> err.log > /dev/null")).toEqual(["run cargo build"]);
  });

  it("names the files a Python heredoc script writes, fed to python or run from the file it was written to", () => {
    const fed = "cd /home/x/proj; python3 - <<'EOF'\np='src/a.ts'\ns=open(p).read()\nassert s.count(old)==1; s=s.replace(old,new); open(p,'w').write(s)\nEOF";
    expect(brief(fed)).toEqual(["run python3 -", "edit src/a.ts"]);
    expect(shellActsOf(fed)[1]).toEqual({ kind: "edit", target: "src/a.ts", path: true, cwd: "/home/x/proj", verb: "edit" });
    const written = "cd /p; cat > /tmp/s/t.py <<'EOF'\nfrom pathlib import Path\nq = Path(\"b.md\")\nopen('c.txt', mode=\"a\").write('x')\nq.write_text(t)\nPath('d.json').write_bytes(b)\nEOF\npython3 /tmp/s/t.py && echo ok";
    expect(brief(written)).toEqual(["edit /tmp/s/t.py", "run /tmp/s/t.py", "edit c.txt", "edit b.md", "edit d.json"]);
    // A script only written, never run, changed nothing yet; reads are no change.
    expect(brief("cat > t.py <<'EOF'\nopen('a.txt','w').write('x')\nEOF")).toEqual(["edit t.py"]);
    expect(brief("python3 <<EOF\nprint(open('a.txt').read())\nEOF")).toEqual(["run python3 -"]);
    // A name bound to a non-literal stays unnamed.
    expect(brief("python3 - <<'EOF'\np=sys.argv[1]\nopen(p,'w').write('x')\nEOF")).toEqual(["run python3 -"]);
  });

  it("reads git, inline shells and substitutions; leaves out what changes nothing", () => {
    expect(brief("git -C /x --no-pager log --oneline -3 -- a.ts")).toEqual(["git git log --oneline -3 -- a.ts"]);
    expect(brief("bash -lc 'cat a.ts && rg x'")).toEqual(["read a.ts", "search x"]);
    expect(brief("for f in $(rg -l foo src); do sed -n 1,5p \"$f\"; done")).toEqual(["search foo"]);
    expect(brief("echo $(cat VERSION)")).toEqual(["read VERSION"]);
    expect(brief("sleep 5")).toEqual(["other sleep 5"]);
    expect(brief("")).toEqual(["other sh"]);
  });
});

describe("shellActGroupsOf / filterShellActGroups", () => {
  const rows = shellRowsOf([
    { command: "rg -n needle src", at: "3" },
    { command: "cat a.ts && npm test", at: "2", description: "Read and test" },
    { command: "sed -n 1,9p b.ts", at: "1" },
  ]);

  it("groups the acts by kind in a fixed order, newest command first", () => {
    const groups = shellActGroupsOf(rows);
    expect(groups.map((group) => group.key)).toEqual(["shellgroup:read", "shellgroup:search", "shellgroup:run"]);
    expect(groups[0].rows.map((row) => row.act.target)).toEqual(["a.ts", "b.ts"]);
    expect(groups[0].rows[0].key).toBe(`${rows[1].key}~0`);
    expect(groups[2].rows[0].key).toBe(`${rows[1].key}~1`);
  });

  it("keeps the rows whose act, command or description holds every word", () => {
    const groups = shellActGroupsOf(rows);
    expect(filterShellActGroups(groups, "B.TS").map((group) => group.rows.map((row) => row.act.target))).toEqual([["b.ts"]]);
    expect(filterShellActGroups(groups, "read test").map((group) => group.kind)).toEqual(["read", "run"]);
    expect(filterShellActGroups(groups, "  ")).toHaveLength(3);
    expect(filterShellActGroups(groups, "nothing-like-this")).toEqual([]);
  });
});
