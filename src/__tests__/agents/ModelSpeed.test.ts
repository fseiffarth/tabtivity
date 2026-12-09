import { describe, it, expect, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { formatTps, speedDetail, speedErrorKey, speedKey, type SpeedSample } from "../../lib/agents/modelSpeed";
import { localModelMenuGroup } from "../../components/tabs/localModelGroup";

const t = (key: string, vars?: Record<string, string | number>) =>
  vars ? `${key}:${JSON.stringify(vars)}` : key;

const sample: SpeedSample = {
  runtime: null,
  model: "qwen3:8b",
  at: 1_700_000_000,
  promptTokens: 1000,
  promptTps: 812.4,
  genTokens: 128,
  genTps: 42.37,
  firstTokenMs: 1250,
  loadMs: 0,
  totalMs: 4300,
  source: "engine",
};

describe("model speed wording", () => {
  it("rounds a rate, one decimal below 10, and shows nothing for no rate", () => {
    expect(formatTps(42.37)).toBe("42 t/s");
    expect(formatTps(7.25)).toBe("7.3 t/s");
    expect(formatTps(0)).toBeNull();
    expect(formatTps(null)).toBeNull();
    expect(formatTps(Number.NaN)).toBeNull();
  });

  it("keys an Ollama name with and without :latest alike, and a runtime apart", () => {
    expect(speedKey(null, "llama3")).toBe(speedKey(undefined, "llama3:latest"));
    // A registry port is not a tag.
    expect(speedKey(null, "reg.example:5000/ns/m")).toBe(speedKey(null, "reg.example:5000/ns/m:latest"));
    expect(speedKey("rt1", "llama3")).not.toBe(speedKey(null, "llama3"));
    expect(speedKey("rt1", "a")).not.toBe(speedKey("rt2", "a"));
  });

  it("lists every figure the sample has, and says when the app timed it", () => {
    const engine = speedDetail(sample, t as never);
    expect(engine).toContain("modelSpeed.detailGen");
    expect(engine).toContain("modelSpeed.detailPrompt");
    expect(engine).toContain("1.3 s");
    // A resident model's zero load is not a line.
    expect(engine).not.toContain("modelSpeed.detailLoad");
    expect(engine).not.toContain("modelSpeed.detailMeasured");
    const measured = speedDetail({ ...sample, promptTps: null, loadMs: 3400, source: "measured" }, t as never);
    expect(measured).not.toContain("modelSpeed.detailPrompt");
    expect(measured).toContain("modelSpeed.detailLoad");
    expect(measured).toContain("modelSpeed.detailMeasured");
  });

  it("words the backend's codes", () => {
    expect(speedErrorKey("model_speed_busy")).toBe("modelSpeed.errBusy");
    expect(speedErrorKey("model_not_local")).toBe("modelSpeed.errCloud");
    expect(speedErrorKey("local_runtime_model_not_listed")).toBe("modelSpeed.errNotListed");
    expect(speedErrorKey("ai_off")).toBe("modelSpeed.errAiOff");
    expect(speedErrorKey(new Error("boom"))).toBe("modelSpeed.errFailed");
  });
});

describe("the + menu's local-model group", () => {
  const base = {
    localModel: "qwen3:8b",
    localModelOffInRoot: undefined,
    localDrivers: [],
    vibeForLocalModel: true,
    onVibe: vi.fn(),
    onLaunch: vi.fn(),
    onChooseModel: vi.fn(),
    t: t as never,
  };
  const installed = [
    { name: "qwen3:8b", running: true, size_vram: 1 },
    { name: "gemma3:4b", running: false, size_vram: 0 },
  ];
  const gpu = { placement: "ready" as const, loading: false, failed: false, load: vi.fn(), installed };

  it("names the current model's tested speed in its label and each tested model's in the fly-out", () => {
    const speeds: Record<string, string> = { "qwen3:8b": "42 t/s" };
    const g = localModelMenuGroup({ ...base, gpu: { ...gpu, speedOf: (m) => speeds[m] } });
    expect(g.label).toBe('newTabMenu.groupLocalModelWithSpeed:{"model":"qwen3:8b","speed":"42 t/s"}');
    expect(g.untested).toBe("modelSpeed.menu");
    const fly = g.entries.find((e) => e.key === "__local_model_pick__")?.moreEntries ?? [];
    expect(fly.map((e) => [e.key, e.meta])).toEqual([
      ["qwen3:8b", "42 t/s"],
      ["gemma3:4b", undefined],
    ]);
  });

  it("keeps the plain label when the model was never tested", () => {
    const g = localModelMenuGroup({ ...base, gpu });
    expect(g.label).toBe('newTabMenu.groupLocalModelWithName:{"model":"qwen3:8b"}');
    expect(g.untested).toBeUndefined();
  });
});
