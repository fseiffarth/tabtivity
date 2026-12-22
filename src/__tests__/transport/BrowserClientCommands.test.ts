// A `client` command runs on the machine the user sits at, so in the browser
// client it works only if `clientAdapters.ts` answers it. This holds every one
// the app calls to either an adapter or a reasoned row in `browserHidden.ts`.
import { describe, expect, it } from "vitest";
import { BROWSER_HIDDEN } from "../../lib/transport/browserHidden";
import { COMMAND_CLASSES } from "../../lib/transport/commandClasses";

const sources = import.meta.glob("../../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const text = (suffix: string) => Object.entries(sources).find(([file]) => file.endsWith(suffix))![1];

const adapted = new Set([...text("lib/transport/clientAdapters.ts").matchAll(/case "([a-z0-9_]+)"/g)].map((m) => m[1]));
const callers = Object.entries(sources)
  .filter(([file]) => !file.includes("__tests__") && !file.includes("lib/transport/") && !file.startsWith("./"))
  .map(([, source]) => source);
const called = (command: string) => callers.some((source) => new RegExp(`["'\`]${command}["'\`]`).test(source));
const clientCommands = Object.entries(COMMAND_CLASSES).filter(([, commandClass]) => commandClass === "client").map(([name]) => name);

describe("client commands in the browser client", () => {
  it("each one the app calls is adapted or listed as hidden", () => {
    expect(clientCommands.length).toBeGreaterThan(50);
    const missing = clientCommands.filter((name) => called(name) && !adapted.has(name) && !(name in BROWSER_HIDDEN));
    expect(missing, "add an adapter in clientAdapters.ts, or hide the control and add a row to browserHidden.ts").toEqual([]);
  });

  it("every hidden row is a client command without an adapter", () => {
    const stale = Object.keys(BROWSER_HIDDEN).filter((name) => !clientCommands.includes(name) || adapted.has(name));
    expect(stale).toEqual([]);
  });

  it("gives a reason for each", () => {
    for (const reason of Object.values(BROWSER_HIDDEN)) expect(reason.length).toBeGreaterThan(10);
  });
});
