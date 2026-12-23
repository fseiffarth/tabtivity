/**
 * Frontend and backend agree on the driver rows and codes of a runtime other
 * than Ollama (`docs/local_runtimes_plan.md`, step C3). The backend's Rust is
 * read as text here, never run: every reason code a driver row can carry and
 * every refusal code a runtime command can answer has words in the dictionary,
 * and the driver ids the frontend names are ones the backend lists. A code the
 * backend adds without a sentence fails here instead of reaching the user bare.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readFileSync } from "node:fs";

import { enSource } from "../../lib/i18n";
import { driverReasonKey, errorKey, whyKey } from "../../lib/agents/localRuntimes";
import { VIBE_DRIVER_ID } from "../../lib/agents/runtimeOpen";
import { CUT_ONLY_DRIVERS, CUT_VERIFIED_DRIVERS, runtimeModelsOffered } from "../../lib/projects/localModelsOnly";

/** A Rust source of `src-tauri/src/services`, repo-relative (vitest runs from the repo root). */
const rust = (...parts: string[]): string => readFileSync(`src-tauri/src/services/${parts.join("/")}`, "utf8") as string;

/** The `pub const NAME: &str = "value";` strings of a Rust file whose NAME starts with `prefix`. */
function consts(source: string, prefix = ""): string[] {
  return [...source.matchAll(/pub(?:\(crate\))? const ([A-Z_]+): &str = "([^"]+)";/g)]
    .filter(([, name]) => name.startsWith(prefix))
    .map(([, , value]) => value);
}

describe("reason and error codes", () => {
  it("every driver-row reason the backend can give is worded", () => {
    const codes = consts(rust("local_drivers.rs"), "WHY_");
    expect(codes.length).toBeGreaterThanOrEqual(7);
    for (const code of codes) {
      const key = driverReasonKey(code);
      expect(key, code).toBe(`localRuntime.open.why.${code}`);
      expect((enSource as Record<string, string>)[key as string], code).toBeTruthy();
    }
  });

  it("every refusal and error code of the runtime commands is worded", () => {
    const codes = [
      ...consts(rust("local_runtime", "mod.rs")).filter((c) => c.startsWith("local_runtime_")),
      ...consts(rust("local_runtime", "launch.rs")).filter((c) => c.startsWith("local_runtime_")),
      ...consts(rust("local_runtime", "process.rs")).filter((c) => c.startsWith("local_runtime_")),
      ...consts(rust("local_runtime", "http_local.rs")),
    ];
    expect(codes.length).toBeGreaterThanOrEqual(24);
    for (const code of codes) {
      const key = errorKey(code);
      expect(key, code).toBe(`localRuntime.err.${code}`);
      expect((enSource as Record<string, string>)[key as string], code).toBeTruthy();
    }
  });

  it("every Unsupported reason of a runtime is worded", () => {
    const codes = [
      ...consts(rust("local_runtime", "mod.rs"), "WHY_"),
      ...consts(rust("local_runtime", "process.rs"), "WHY_"),
      ...consts(rust("local_runtime", "install.rs"), "WHY_"),
    ];
    expect(codes.length).toBeGreaterThanOrEqual(21);
    for (const code of codes) {
      const key = whyKey(code);
      expect(key, code).toBe(`localRuntime.why.${code}`);
      expect((enSource as Record<string, string>)[key as string], code).toBeTruthy();
    }
  });
});

describe("driver ids", () => {
  const ids = [...rust("local_drivers.rs").matchAll(/^\s{8}id: "([a-z]+)",$/gm)].map(([, id]) => id);

  it("the backend lists the agents the frontend names, and Mistral is the vibe row", () => {
    expect(ids).toEqual(["opencode", "pi", "claude", "codex", "droid", "openclaw", "cline", "copilot"]);
    expect((readFileSync("src-tauri/src/commands/ollama/local_agents.rs", "utf8") as string)).toContain(`row("${VIBE_DRIVER_ID}", "Mistral (vibe)"`);
    for (const id of [...CUT_ONLY_DRIVERS, ...CUT_VERIFIED_DRIVERS]) expect([...ids, VIBE_DRIVER_ID]).toContain(id);
  });

  it("the agents wired on a runtime are the ones the plan names; the rest say they are not offered", () => {
    const source = rust("local_drivers.rs");
    const wiring = Object.fromEntries(
      ids.map((id) => {
        const at = source.indexOf(`id: "${id}",`);
        const next = source.indexOf("LocalDriver {", at);
        const block = source.slice(at, next < 0 ? undefined : next);
        return [id, /runtime: RuntimeWiring::Direct/.test(block) ? "direct" : (/runtime: RuntimeWiring::(\w+)/.exec(block)?.[1] ?? "?")];
      }),
    );
    expect(wiring).toEqual({
      opencode: "direct",
      pi: "NotOffered",
      claude: "direct",
      codex: "direct",
      droid: "NotOffered",
      openclaw: "NotOffered",
      cline: "NotOffered",
      copilot: "NotOffered",
    });
  });
});

describe("locked projects", () => {
  it("offer no model of another runtime (U2)", () => {
    expect(runtimeModelsOffered(true)).toBe(false);
    expect(runtimeModelsOffered(false)).toBe(true);
  });
});
