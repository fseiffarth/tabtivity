import { describe, expect, it } from "vitest";
import { AGENT_MIN_CONTEXT, contextShortfall, shortOnContext } from "../../lib/agents/ollamaContext";

describe("shortOnContext", () => {
  it("names only resident models below the agent minimum", () => {
    const short = { name: "small", running: true, context_length: 4096 };
    const models = [
      short,
      { name: "enough", running: true, context_length: AGENT_MIN_CONTEXT },
      { name: "idle", running: false, context_length: 4096 },
    ];
    expect(shortOnContext(models)).toEqual([short]);
  });

  it("never calls an unreported context short", () => {
    expect(shortOnContext([{ running: true }, { running: true, context_length: null }])).toEqual([]);
  });
});

describe("contextShortfall", () => {
  const short = { running: true, context_length: 4096 };
  const plan = { env: null, auto: 65_536, systemd: false };

  it("names a short window a restart would widen", () => {
    expect(contextShortfall(short, plan, null)).toBe(4096);
    expect(contextShortfall(short, plan, 32_768)).toBe(4096);
    expect(contextShortfall(short, { ...plan, auto: null }, null)).toBe(4096);
  });

  it("stays quiet when the window is enough or a restart would not change it", () => {
    expect(contextShortfall({ running: true, context_length: 32_768 }, plan, 65_536)).toBeNull();
    expect(contextShortfall({ running: false, context_length: 4096 }, plan, null)).toBeNull();
    expect(contextShortfall(short, { ...plan, env: "4096" }, null)).toBeNull();
    expect(contextShortfall(short, { ...plan, systemd: true }, null)).toBeNull();
    expect(contextShortfall({ running: true, context_length: 8192 }, plan, 8192)).toBeNull();
  });
});
