/**
 * The remembered model rows (`services::model_rows`) as a sheet lists them and
 * as they are kept: current-model marks dropped, numbers as printed, a tapped
 * row found again in the live list by its label alone.
 */
import { describe, expect, it } from "vitest";
import { catalogEffortStep, filterModelOptions, liveModelPick, modelRowsOf, modelRowsStep, sameModelRows } from "../../../mobile-web/src/terminal/modelRows";

const live = {
  title: "Select model",
  options: [
    { index: 0, number: 4, label: "Sonnet 5.5 ✔", description: "Most efficient" },
    { index: 1, number: 5, label: "Haiku 5.5" },
  ],
};

describe("remembered model rows", () => {
  it("are kept without the current model's mark, numbered as printed", () => {
    expect(modelRowsOf(live)).toEqual({
      title: "Select model",
      rows: [{ label: "Sonnet 5.5", description: "Most efficient", number: 4 }, { label: "Haiku 5.5", number: 5 }],
    });
  });

  it("stop at Claude Code's expander row (2.1.322), which opens folded", () => {
    const opened = {
      title: "Select model",
      options: [
        { index: 0, number: 5, label: "Haiku 5.5" },
        { index: 1, number: 5.5, label: "More models", expander: true as const },
        { index: 2, number: 6, label: "Fable 5.1" },
      ],
    };
    // The store keeps whole numbers only, and a row under the fold would be a
    // tap the next, folded, opening cannot answer.
    expect(modelRowsOf(opened).rows).toEqual([{ label: "Haiku 5.5", number: 5 }]);
  });

  it("come back as the step a sheet lists", () => {
    const step = modelRowsStep(modelRowsOf(live));
    expect(step).toEqual({
      title: "Select model",
      options: [
        { index: 0, number: 4, label: "Sonnet 5.5", description: "Most efficient" },
        { index: 1, number: 5, label: "Haiku 5.5" },
      ],
    });
    expect(sameModelRows(step!, live)).toBe(true);
    expect(sameModelRows(step!, { ...live, options: live.options.slice(1) })).toBe(false);
  });

  it("list nothing for an empty or malformed answer", () => {
    expect(modelRowsStep(null)).toBeNull();
    expect(modelRowsStep({ rows: [] })).toBeNull();
    expect(modelRowsStep({ rows: "x" } as never)).toBeNull();
    expect(modelRowsStep({ rows: [{ label: 3 }, { label: "Opus" }] } as never)?.options).toEqual([{ index: 0, number: 1, label: "Opus" }]);
  });

  it("find a tapped row in the live list by its label, the current mark aside", () => {
    expect(liveModelPick(live, { label: "Sonnet 5.5" })).toBe(0);
    expect(liveModelPick(live, { label: "Haiku 5.5 ✔" })).toBe(1);
    expect(liveModelPick(live, { label: "Opus 4.1" })).toBeNull();
  });

  it("find a row the CLI printed by id in the live list by its words, its provider telling twins apart", () => {
    const openCode = {
      options: [
        { index: 0, number: 1, label: "Claude Sonnet 4.5", description: "Anthropic" },
        { index: 1, number: 2, label: "Claude Sonnet 4.5", description: "GitHub Copilot" },
        { index: 2, number: 3, label: "Seaglass Alpha Free", description: "OpenCode Zen · Free" },
        { index: 3, number: 4, label: "GPT-5.6-Sol (current)" },
      ],
    };
    expect(liveModelPick(openCode, { label: "seaglass-alpha-free", description: "opencode" })).toBe(2);
    expect(liveModelPick(openCode, { label: "claude-sonnet-4-5", description: "github-copilot" })).toBe(1);
    expect(liveModelPick(openCode, { label: "claude-sonnet-4-5", description: "anthropic" })).toBe(0);
    // Twins and nothing to tell them apart: no guess.
    expect(liveModelPick(openCode, { label: "claude-sonnet-4-5" })).toBeNull();
    expect(liveModelPick(openCode, { label: "claude-sonnet-4-5", description: "openrouter" })).toBeNull();
    // Codex marks the current model; the kept row does not.
    expect(liveModelPick(openCode, { label: "GPT-5.6-Sol" })).toBe(3);
  });

  it("search by every word, in the label or the note", () => {
    const options = [
      { label: "claude-sonnet-4-5", description: "anthropic" },
      { label: "Claude Sonnet 4.5", description: "GitHub Copilot" },
      { label: "gpt-6-sol", description: "openai" },
    ];
    expect(filterModelOptions(options, "sonnet 4.5").map((o) => o.description)).toEqual(["anthropic", "GitHub Copilot"]);
    expect(filterModelOptions(options, "sonnet copilot").map((o) => o.description)).toEqual(["GitHub Copilot"]);
    expect(filterModelOptions(options, "  ")).toHaveLength(3);
    expect(filterModelOptions(options, "llama")).toEqual([]);
  });

  it("list a model's kept reasoning levels by its slug or its name", () => {
    const catalog = {
      fetched: 1,
      rows: [{ label: "GPT-6-Sol" }],
      efforts: [{ id: "gpt-6-sol", label: "GPT-6-Sol", levels: [{ label: "Low", description: "Fast" }, { label: "Extra high" }] }],
    };
    const step = catalogEffortStep(catalog, "gpt-6-sol");
    expect(step?.title).toBe("Select Reasoning Level for GPT-6-Sol");
    expect(step?.options.map((o) => [o.number, o.label, o.description])).toEqual([[1, "Low", "Fast"], [2, "Extra high", undefined]]);
    expect(catalogEffortStep(catalog, "GPT-6-Sol")?.options).toHaveLength(2);
    // 0.180.0 prints the name with spaces; the catalog keeps its own spelling.
    expect(catalogEffortStep(catalog, "GPT-6 Sol")?.options).toHaveLength(2);
    expect(catalogEffortStep(catalog, "gpt-5.5")).toBeNull();
    expect(catalogEffortStep(null, "gpt-6-sol")).toBeNull();
    expect(catalogEffortStep(catalog, undefined)).toBeNull();
  });
});
