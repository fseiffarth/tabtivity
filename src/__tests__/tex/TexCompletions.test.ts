import { describe, it, expect } from "vitest";
import {
  blankTexComments,
  findTexComplAt,
  insertTexCommand,
  insertTexEnvironment,
  parseTexDefinedCommands,
  parseTexDocumentEnvironments,
  rankTexCompletions,
  texCompletionsFor,
  texContextAt,
  texDocumentUses,
  texUseCounts,
  texEnvComplCommand,
  texKeyRefRanges,
  TEX_BEAMER_COMMANDS,
  TEX_STANDARD_COMMANDS,
  TEX_STANDARD_ENVIRONMENTS,
  type TexComplContext,
} from "../../lib/viewers/tex/tex";

/** `src` without its one `|`, and the caret position that marks. */
function splitCaret(src: string): { text: string; caret: number } {
  const caret = src.indexOf("|");
  if (caret < 0) throw new Error("the source needs a | for the caret");
  return { text: src.slice(0, caret) + src.slice(caret + 1), caret };
}

/** The context the editor would build with the caret at `|` in `src`. */
function ctxAt(src: string): { text: string; ctx: TexComplContext | null } {
  const { text, caret } = splitCaret(src);
  return { text, ctx: findTexComplAt(text, caret) };
}

describe("findTexComplAt — command context (#245)", () => {
  it("offers a command while one is being typed", () => {
    const { ctx } = ctxAt("Hello \\sec|");
    expect(ctx).toEqual({ kind: "cmd", start: 6, end: 10, query: "sec" });
  });

  it("replaces from the backslash, so accepting rewrites the whole name", () => {
    const { text, ctx } = ctxAt("\\includegraph|");
    expect(text.slice(ctx!.start, ctx!.end)).toBe("\\includegraph");
  });

  it("stays shut on a bare backslash — the first keystroke of \\\\, \\[ and \\%", () => {
    expect(ctxAt("a \\|").ctx).toBeNull();
  });

  it("stays shut after an escaped backslash (a line break, not a command)", () => {
    // `\\se` is a `\\` break followed by the letters `se`, not a command.
    expect(ctxAt("row \\\\se|").ctx).toBeNull();
  });

  it("stays shut inside a comment", () => {
    expect(ctxAt("% see \\sec|").ctx).toBeNull();
    // …but an escaped percent is not a comment.
    expect(ctxAt("100\\% of \\sec|").ctx?.kind).toBe("cmd");
  });

  it("does not fire on letters that are not preceded by a backslash", () => {
    expect(ctxAt("section|").ctx).toBeNull();
  });
});

describe("findTexComplAt — environment context (#245)", () => {
  it("offers an environment inside \\begin{…}", () => {
    const { ctx } = ctxAt("\\begin{item|");
    expect(ctx).toMatchObject({ kind: "env", query: "item" });
  });

  it("offers one inside \\end{…} too", () => {
    expect(ctxAt("\\end{align|").ctx).toMatchObject({ kind: "env", query: "align" });
  });

  it("offers one on an empty brace, so the list is browsable", () => {
    expect(ctxAt("\\begin{|").ctx).toMatchObject({ kind: "env", query: "" });
  });

  it("leaves \\ref/\\cite classified as before", () => {
    expect(ctxAt("\\ref{eq:|").ctx?.kind).toBe("ref");
    expect(ctxAt("\\citep[see][p.5]{knu|").ctx?.kind).toBe("cite");
  });

  it("does not treat \\newenvironment's own name argument as a candidate", () => {
    // Its first argument is the name being DEFINED — offering `itemize` there
    // would suggest redefining it rather than naming something new.
    expect(ctxAt("\\newenvironment{myb|").ctx).toBeNull();
  });

  it("reads which of begin/end a context belongs to off the source", () => {
    const b = ctxAt("\\begin{fig|");
    expect(texEnvComplCommand(b.text, b.ctx!)).toBe("begin");
    const e = ctxAt("\\end{fig|");
    expect(texEnvComplCommand(e.text, e.ctx!)).toBe("end");
  });
});

describe("parseTexDefinedCommands", () => {
  it("finds the whole \\newcommand family with their arity", () => {
    const src = [
      "\\newcommand{\\R}{\\mathbb{R}}",
      "\\renewcommand{\\vec}[1]{\\mathbf{#1}}",
      "\\providecommand\\eps{\\varepsilon}",
      "\\DeclareMathOperator{\\argmin}{arg\\,min}",
      "\\def\\myshort{x}",
    ].join("\n");
    expect(parseTexDefinedCommands(src)).toEqual([
      { name: "R", args: 0, local: true },
      { name: "vec", args: 1, local: true },
      { name: "eps", args: 0, local: true },
      { name: "argmin", args: 0, local: true },
      { name: "myshort", args: 0, local: true },
    ]);
  });

  it("ignores a commented-out definition", () => {
    expect(parseTexDefinedCommands("% \\newcommand{\\dead}{x}")).toEqual([]);
  });
});

describe("parseTexDocumentEnvironments", () => {
  it("collects defined and already-used environments, deduplicated", () => {
    const src = [
      "\\newtheorem{claim}{Claim}",
      "\\newenvironment{sidebar}{}{}",
      "\\begin{wrapfigure}{r}{4cm}",
      "\\end{wrapfigure}",
      "\\begin{wrapfigure}{l}{4cm}",
      "\\end{wrapfigure}",
    ].join("\n");
    expect(parseTexDocumentEnvironments(src).map((e) => e.name)).toEqual([
      "claim",
      "sidebar",
      "wrapfigure",
    ]);
  });

  it("ignores a commented-out \\begin", () => {
    expect(parseTexDocumentEnvironments("% \\begin{ghost}")).toEqual([]);
  });
});

describe("insertTexCommand", () => {
  const cmdCtx = (src: string) => ctxAt(src) as { text: string; ctx: TexComplContext };

  it("writes the command and seeds its brace argument", () => {
    const { text, ctx } = cmdCtx("Intro \\sec|");
    const out = insertTexCommand(text, ctx, { name: "section", args: 1 });
    expect(out.text).toBe("Intro \\section{}");
    expect(out.text[out.caret]).toBe("}"); // caret sits INSIDE the braces
  });

  it("seeds every mandatory argument and lands in the first", () => {
    const { text, ctx } = cmdCtx("\\fra|");
    const out = insertTexCommand(text, ctx, { name: "frac", args: 2 });
    expect(out.text).toBe("\\frac{}{}");
    expect(out.caret).toBe("\\frac{".length);
  });

  it("adds no braces to an argument-less command", () => {
    const { text, ctx } = cmdCtx("\\quа|".replace("а", "a"));
    const out = insertTexCommand(text, ctx, { name: "quad", args: 0 });
    expect(out.text).toBe("\\quad");
    expect(out.caret).toBe(out.text.length);
  });

  it("does not add a second brace when the text already continues with one", () => {
    // Correcting the name of a command that is already written out.
    const caret = "\\sectio".length;
    const text = "\\sectio{Intro}";
    const ctx = findTexComplAt(text, caret)!;
    const out = insertTexCommand(text, ctx, { name: "section", args: 1 });
    expect(out.text).toBe("\\section{Intro}");
  });
});

describe("insertTexEnvironment", () => {
  it("closes a \\begin{…} block, with the caret in the body", () => {
    const { text, ctx } = ctxAt("\\begin{ali|}\n");
    const out = insertTexEnvironment(text, ctx!, { name: "align" });
    expect(out.text).toBe("\\begin{align}\n  \n\\end{align}\n");
    expect(out.caret).toBe("\\begin{align}\n  ".length);
  });

  it("keeps the \\begin's indent on the body and the \\end", () => {
    const { text, ctx } = ctxAt("    \\begin{ite|}\n");
    const out = insertTexEnvironment(text, ctx!, { name: "itemize", item: "\\item " });
    expect(out.text).toBe("    \\begin{itemize}\n      \\item \n    \\end{itemize}\n");
    expect(out.caret).toBe(out.text.indexOf("\\item ") + "\\item ".length);
  });

  it("seeds an argument the environment cannot compile without, caret inside it", () => {
    const { text, ctx } = ctxAt("\\begin{tab|}\n");
    const out = insertTexEnvironment(text, ctx!, { name: "tabular", seed: "{}" });
    expect(out.text).toBe("\\begin{tabular}{}\n  \n\\end{tabular}\n");
    expect(out.text[out.caret]).toBe("}");
  });

  it("does not insert a second \\end when the block is already closed", () => {
    // Re-typing the name of a block that exists: the `\end` below is the match.
    const src = "\\begin{ali|}\nx = y\n\\end{align}\n";
    const { text, ctx } = ctxAt(src);
    const out = insertTexEnvironment(text, ctx!, { name: "align" });
    expect(out.text).toBe("\\begin{align}\nx = y\n\\end{align}\n");
    expect(out.caret).toBe("\\begin{align}".length);
  });

  it("renames the \\end of an existing block instead of opening a second one", () => {
    // Retyping an existing `\begin{itemize}` mirrored each keystroke into its
    // `\end`, so the `\end` spells the half-typed name, not the completion.
    const src = "\\begin{enu|}\n  \\item x\n\\end{enu}\n";
    const { text, ctx } = ctxAt(src);
    const out = insertTexEnvironment(text, ctx!, { name: "enumerate", item: "\\item " });
    expect(out.text).toBe("\\begin{enumerate}\n  \\item x\n\\end{enumerate}\n");
    expect(out.caret).toBe("\\begin{enumerate}".length);
  });

  it("renames the \\begin when completing a mirrored \\end", () => {
    const { text, ctx } = ctxAt("\\begin{al}\nx\n\\end{al|}\n");
    const out = insertTexEnvironment(text, ctx!, { name: "align" });
    expect(out.text).toBe("\\begin{align}\nx\n\\end{align}\n");
    expect(out.caret).toBe(out.text.length - 1);
  });

  it("renames a pair whose names were cleared before the completion", () => {
    const { text, ctx } = ctxAt("\\begin{|}\nx\n\\end{}\n");
    const out = insertTexEnvironment(text, { ...ctx!, query: "" }, { name: "center" });
    expect(out.text).toBe("\\begin{center}\nx\n\\end{center}\n");
  });

  it("still opens a block when the only \\end ahead already belongs to a nested pair", () => {
    // The `\end{align}` below closes the `\begin{align}` between it and the
    // caret, so this block genuinely has none and one must be written.
    const { text, ctx } = ctxAt("\\begin{ali|}\n\\begin{align}\n\\end{align}\n");
    const out = insertTexEnvironment(text, ctx!, { name: "align" });
    expect(out.text.match(/\\end\{align\}/g)).toHaveLength(2);
  });

  it("writes the name only in an \\end{…}", () => {
    const { text, ctx } = ctxAt("\\begin{align}\nx\n\\end{ali|}\n");
    const out = insertTexEnvironment(text, ctx!, { name: "align" });
    expect(out.text).toBe("\\begin{align}\nx\n\\end{align}\n");
    expect(out.caret).toBe(out.text.indexOf("\\end{align}") + "\\end{align}".length);
  });

  it("closes a brace the user has not typed yet, and opens the block", () => {
    // Names are typed left to right: the `}` is normally still missing when the
    // dropdown is accepted, and leaving `\begin{align` behind cannot compile.
    const { text, ctx } = ctxAt("\\begin{ali|\n");
    const out = insertTexEnvironment(text, ctx!, { name: "align" });
    expect(out.text).toBe("\\begin{align}\n  \n\\end{align}\n");
    expect(out.caret).toBe("\\begin{align}\n  ".length);
  });

  it("closes an unclosed brace at the very end of the document", () => {
    const { text, ctx } = ctxAt("\\begin{ali|");
    const out = insertTexEnvironment(text, ctx!, { name: "align" });
    expect(out.text).toBe("\\begin{align}\n  \n\\end{align}");
  });

  it("closes an unclosed brace in an \\end{…} too, without a second block", () => {
    const { text, ctx } = ctxAt("\\begin{align}\nx\n\\end{ali|\n");
    const out = insertTexEnvironment(text, ctx!, { name: "align" });
    expect(out.text).toBe("\\begin{align}\nx\n\\end{align}\n");
    expect(out.caret).toBe(out.text.indexOf("\\end{align}") + "\\end{align}".length);
  });

  it("writes the name only when text follows an unclosed brace", () => {
    // With no `}` on the line that text is still inside the braces, so this is
    // the leftover-text case, not a name waiting to be closed.
    const { text, ctx } = ctxAt("\\begin{cen| some text\n");
    const out = insertTexEnvironment(text, ctx!, { name: "center" });
    expect(out.text).toBe("\\begin{center some text\n");
  });

  it("writes the name only when the line continues after the braces", () => {
    // Restructuring a line the user is in the middle of is what an autocomplete
    // must not do.
    const { text, ctx } = ctxAt("\\begin{cen|} some text\n");
    const out = insertTexEnvironment(text, ctx!, { name: "center" });
    expect(out.text).toBe("\\begin{center} some text\n");
  });

  it("writes the name only when something else is still inside the braces", () => {
    const text = "\\begin{fig figure}\n";
    const ctx = findTexComplAt(text, "\\begin{fig".length)!;
    const out = insertTexEnvironment(text, ctx, { name: "figure" });
    expect(out.text).toBe("\\begin{figure figure}\n");
  });
});

describe("the standard tables", () => {
  it("parse into well-formed entries", () => {
    for (const c of TEX_STANDARD_COMMANDS) {
      expect(c.name).toMatch(/^[a-zA-Z]+$/);
      expect(Number.isInteger(c.args)).toBe(true);
      expect(c.args).toBeGreaterThanOrEqual(0);
    }
    expect(TEX_STANDARD_COMMANDS.find((c) => c.name === "frac")?.args).toBe(2);
    expect(TEX_STANDARD_COMMANDS.find((c) => c.name === "quad")?.args).toBe(0);
  });

  it("name each command and environment only once", () => {
    const cmds = TEX_STANDARD_COMMANDS.map((c) => c.name);
    expect(new Set(cmds).size).toBe(cmds.length);
    const envs = TEX_STANDARD_ENVIRONMENTS.map((e) => e.name);
    expect(new Set(envs).size).toBe(envs.length);
  });

  it("keep the beamer table well-formed and disjoint from the standard one", () => {
    const standard = new Set(TEX_STANDARD_COMMANDS.map((c) => c.name));
    for (const c of TEX_BEAMER_COMMANDS) {
      expect(c.name).toMatch(/^[a-zA-Z]+$/);
      expect(Number.isInteger(c.args)).toBe(true);
      expect(standard.has(c.name)).toBe(false);
    }
    const names = TEX_BEAMER_COMMANDS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(TEX_BEAMER_COMMANDS.find((c) => c.name === "frametitle")?.args).toBe(1);
    expect(TEX_BEAMER_COMMANDS.find((c) => c.name === "pause")?.args).toBe(0);
  });

  it("offer beamer's own block environments", () => {
    const byName = new Map(TEX_STANDARD_ENVIRONMENTS.map((e) => [e.name, e]));
    expect(byName.get("block")?.seed).toBe("{}");
    expect(byName.get("alertblock")?.seed).toBe("{}");
  });

  it("give every list environment a first item and every argument-taking one a seed", () => {
    const byName = new Map(TEX_STANDARD_ENVIRONMENTS.map((e) => [e.name, e]));
    expect(byName.get("itemize")?.item).toBe("\\item ");
    expect(byName.get("enumerate")?.item).toBe("\\item ");
    expect(byName.get("tabular")?.seed).toBe("{}");
    expect(byName.get("equation")?.seed).toBeUndefined();
  });
});

// --- Keystroke cost (the autocomplete slowdown) -------------------------------
//
// The editor used to re-parse the whole document on every keystroke of every TeX
// file, dropdown or not, and the parsers ran a character-at-a-time comment
// blanker up to four times per character typed. These pin the replacements:
// the fast blanker is byte-for-byte the old one, the narrowed key-ref regex
// finds the same links, and the per-family merge the editor now calls lazily
// puts the draft's own definitions first.

/** The character-at-a-time blanker the `indexOf` version replaced — kept as the
 *  reference the fast one is checked against. */
function blankTexCommentsReference(source: string): string {
  const escaped = (pos: number) => {
    let n = 0;
    for (let i = pos - 1; i >= 0 && source[i] === "\\"; i--) n++;
    return n % 2 === 1;
  };
  let out = "";
  let i = 0;
  while (i < source.length) {
    if (source[i] === "%" && !escaped(i)) {
      let j = i;
      while (j < source.length && source[j] !== "\n") j++;
      out += " ".repeat(j - i);
      i = j;
    } else {
      out += source[i];
      i++;
    }
  }
  return out;
}

describe("blankTexComments — the fast blanker matches the reference", () => {
  const cases = [
    "",
    "%",
    "% only a comment",
    "no comments at all\nacross lines\n",
    "text % comment\nmore % another\n",
    "escaped \\% stays % but this goes\n",
    "double \\\\% is a comment\n",
    "triple \\\\\\% is escaped\n",
    "% at start\n%\n%%\nlast line % trailing without newline",
    "\\cite{a} % c\n\\ref{b}\n",
  ];
  for (const src of cases) {
    it(`blanks ${JSON.stringify(src).slice(0, 40)} identically`, () => {
      const got = blankTexComments(src);
      expect(got).toBe(blankTexCommentsReference(src));
      expect(got.length).toBe(src.length);
    });
  }

  it("returns the very same string when there is nothing to blank", () => {
    const src = "a \\% b\nc";
    expect(blankTexComments(src)).toBe(src);
  });
});

describe("texKeyRefRanges — narrowed scan finds the same links", () => {
  it("underlines ref/cite keys and nothing else", () => {
    const src = "\\textbf{x} \\ref{a} \\Cref{b} \\citep[p.~5]{c,d} \\refx{e} \\parencite{f}";
    const keys = texKeyRefRanges(src).map((r) => src.slice(r.start, r.end));
    expect(keys).toEqual(["a", "b", "c", "d", "f"]);
  });

  it("skips a commented-out reference", () => {
    const src = "% \\ref{a}\n\\ref{b}";
    const keys = texKeyRefRanges(src).map((r) => src.slice(r.start, r.end));
    expect(keys).toEqual(["b"]);
  });
});

describe("texCompletionsFor — the per-family live merge", () => {
  const gathered = {
    labels: [{ key: "sec:intro", section: "Intro" }, { key: "fig:one" }],
    cites: [{ key: "knuth84", type: "book" }],
    commands: TEX_STANDARD_COMMANDS,
    envs: TEX_STANDARD_ENVIRONMENTS,
  };
  const draft = [
    "\\newcommand{\\R}{\\mathbb{R}}",
    "\\newcommand{\\section}{x}", // shadows a standard entry — offered once, as local
    "\\label{fig:one}", // already gathered — offered once
    "\\label{eq:new}",
    "\\begin{wrapfigure}",
  ].join("\n");

  it("puts the draft's own labels first and deduplicates by key", () => {
    expect(texCompletionsFor(gathered, draft, "ref").map((l) => l.key)).toEqual([
      "fig:one", "eq:new", "sec:intro",
    ]);
  });

  it("puts the draft's own commands first, once, marked local", () => {
    const cmds = texCompletionsFor(gathered, draft, "cmd");
    expect(cmds.slice(0, 2)).toEqual([
      { name: "R", args: 0, local: true },
      { name: "section", args: 0, local: true },
    ]);
    expect(cmds.filter((c) => c.name === "section")).toHaveLength(1);
    expect(cmds.length).toBe(TEX_STANDARD_COMMANDS.length + 1);
  });

  it("offers the beamer commands only in a deck", () => {
    const has = (cmds: { name: string }[]) => cmds.some((c) => c.name === "frametitle");
    expect(has(texCompletionsFor(gathered, draft, "cmd"))).toBe(false);
    // The class line in the draft is enough — the file on screen may be the one
    // that just became a deck.
    const deck = `\\documentclass{beamer}\n${draft}`;
    expect(has(texCompletionsFor(gathered, deck, "cmd"))).toBe(true);
    // And so is the gathered flag, for an \\input-ed fragment that has no class
    // line of its own.
    expect(has(texCompletionsFor({ ...gathered, beamer: true }, draft, "cmd"))).toBe(true);
  });

  it("offers each beamer command once, after the standard table", () => {
    const cmds = texCompletionsFor({ ...gathered, beamer: true }, draft, "cmd");
    expect(cmds.filter((c) => c.name === "frametitle")).toHaveLength(1);
    expect(cmds.length).toBe(TEX_STANDARD_COMMANDS.length + TEX_BEAMER_COMMANDS.length + 1);
  });

  it("adds an environment the draft already uses", () => {
    const envs = texCompletionsFor(gathered, draft, "env");
    expect(envs[0]).toEqual({ name: "wrapfigure", local: true });
    expect(envs.length).toBe(TEX_STANDARD_ENVIRONMENTS.length + 1);
  });

  it("has nothing live for citations — the .bib is never the file being edited", () => {
    expect(texCompletionsFor(gathered, draft, "cite")).toBe(gathered.cites);
  });
});

describe("texUseCounts", () => {
  it("counts commands and environments, skipping comments and line breaks", () => {
    const u = texUseCounts(
      [
        "\\section{A}\\label{a} \\section{B}",
        "% \\section{commented}",
        "x \\\\section y", // a break, then the word
        "\\begin{itemize}\\item a\\item b\\end{itemize}",
      ].join("\n"),
    );
    expect(u.cmd.get("section")).toBe(2);
    expect(u.cmd.get("item")).toBe(2);
    expect(u.cmd.get("label")).toBe(1);
    expect(u.env.get("itemize")).toBe(1);
  });
});

describe("rankTexCompletions", () => {
  const cmds = TEX_STANDARD_COMMANDS;
  const names = (xs: { name: string }[]) => xs.map((x) => x.name);

  it("puts what the document uses most first", () => {
    const doc = texUseCounts("\\subsection{a}\\subsection{b}\\subsection{c}\\section{d}");
    const ranked = names(rankTexCompletions(cmds, "s", "cmd", "prefix", doc, null));
    expect(ranked[0]).toBe("subsection");
    expect(ranked[1]).toBe("section");
  });

  it("falls back on the writer's other documents, then on common names", () => {
    const general = texUseCounts("\\sqrt{2} ".repeat(30));
    expect(names(rankTexCompletions(cmds, "s", "cmd", "prefix", null, general))[0]).toBe("sqrt");
    // With no evidence at all, a common name outranks the table's earlier ones.
    const fresh = names(rankTexCompletions(cmds, "t", "cmd", "prefix", null, null));
    expect(fresh.indexOf("textbf")).toBeLessThan(fresh.indexOf("textsc"));
    expect(fresh.indexOf("textbf")).toBeLessThan(fresh.indexOf("tableofcontents"));
  });

  it("keeps an exact name on top however rare", () => {
    const doc = texUseCounts("\\itemsep ".repeat(20));
    const entries = [{ name: "itemsep" }, { name: "item" }];
    expect(names(rankTexCompletions(entries, "item", "cmd", "prefix", doc, null))).toEqual(["item", "itemsep"]);
  });

  it("matches commands by prefix only, environments by substring with prefixes first", () => {
    expect(names(rankTexCompletions(cmds, "ps", "cmd", "prefix"))).not.toContain("varepsilon");
    const envs = names(rankTexCompletions(TEX_STANDARD_ENVIRONMENTS, "mat", "env", "substring"));
    expect(envs[0]).toBe("matrix");
    expect(envs).toContain("pmatrix");
  });

  it("ranks environments by how often they are opened", () => {
    const doc = texUseCounts("\\begin{align}x\\end{align}".repeat(4));
    expect(names(rankTexCompletions(TEX_STANDARD_ENVIRONMENTS, "", "env", "substring", doc))[0]).toBe("align");
  });

  it("keeps the table order between equals", () => {
    const entries = [{ name: "zeta" }, { name: "zap" }];
    expect(names(rankTexCompletions(entries, "z", "cmd", "prefix"))).toEqual(["zeta", "zap"]);
  });
});

describe("texDocumentUses", () => {
  it("replaces the file on screen's walked counts with its live draft", () => {
    const gathered = {
      labels: [],
      cites: [],
      commands: TEX_STANDARD_COMMANDS,
      envs: TEX_STANDARD_ENVIRONMENTS,
      usesByFile: new Map([
        ["main.tex", texUseCounts("\\section{a}")],
        ["ch1.tex", texUseCounts("\\section{old}\\section{old}")],
      ]),
      ownFile: "ch1.tex",
    };
    const u = texDocumentUses(gathered, "\\section{new}\\emph{x}");
    expect(u.cmd.get("section")).toBe(2);
    expect(u.cmd.get("emph")).toBe(1);
  });
});

describe("texContextAt — where the caret is", () => {
  const at = (src: string) => {
    const { text, caret } = splitCaret(src);
    return texContextAt(text, caret);
  };

  it("names the innermost environment, starless, and math or text", () => {
    expect(at("\\begin{itemize}\\item a \\begin{enumerate} | ")).toEqual(["enumerate", "$text"]);
    expect(at("\\begin{figure*} | \\end{figure*}")).toEqual(["figure", "$text"]);
    expect(at("\\begin{align} x | \\end{align}")).toEqual(["align", "$math"]);
    expect(at("\\begin{itemize}\\end{itemize} |")).toEqual(["$text"]);
  });

  it("treats an open formula as math, a closed one and a line break as not", () => {
    expect(at("text $x + |")).toEqual(["$math"]);
    expect(at("text $x$ |")).toEqual(["$text"]);
    expect(at("\\[ a |")).toEqual(["$math"]);
    expect(at("a \\\\[2mm] |")).toEqual(["$text"]);
    expect(at("% $ in a comment\n|")).toEqual(["$text"]);
  });
});

describe("rankTexCompletions — context is learned from the counts", () => {
  const names = (xs: { name: string }[]) => xs.map((x) => x.name);
  // A document that writes far more \int (in math) than \item (in lists).
  const doc = texUseCounts(
    "$\\int x$ ".repeat(30) + "\\begin{itemize}\\item a\\item b\\item c\\end{itemize}",
  );

  it("counts each use under its environment and mode", () => {
    expect(doc.ctx?.get("itemize")?.cmd.get("item")).toBe(3);
    expect(doc.ctx?.get("$math")?.cmd.get("int")).toBe(30);
    expect(doc.ctx?.get("$text")?.cmd.get("int")).toBeUndefined();
    expect(doc.ctx?.get("$text")?.env.get("itemize")).toBe(1);
  });

  it("puts what is used HERE first, over what is used more elsewhere", () => {
    const rank = (ctx: string[]) =>
      names(rankTexCompletions(TEX_STANDARD_COMMANDS, "i", "cmd", "prefix", doc, null, ctx));
    expect(rank(["itemize", "$text"])[0]).toBe("item");
    expect(rank(["$math"])[0]).toBe("int");
  });

  it("learns the same from the writer's other documents", () => {
    const general = texUseCounts("\\begin{frame}\\frametitle{a}\\end{frame}".repeat(5));
    const deck = [...TEX_STANDARD_COMMANDS, ...TEX_BEAMER_COMMANDS];
    const rank = names(rankTexCompletions(deck, "f", "cmd", "prefix", null, general, ["frame", "$text"]));
    expect(rank[0]).toBe("frametitle");
  });

  it("ranks the math half of the table up inside math with no counts at all", () => {
    const inMath = rankTexCompletions(TEX_STANDARD_COMMANDS, "s", "cmd", "prefix", null, null, ["$math"]);
    expect(inMath[0].math).toBe(true);
    const inText = names(rankTexCompletions(TEX_STANDARD_COMMANDS, "s", "cmd", "prefix", null, null, ["$text"]));
    expect(inText[0]).toBe("section");
  });

  it("ranks environments by what is opened in the same place", () => {
    const d = texUseCounts(
      "\\begin{frame}\\begin{columns}\\end{columns}\\end{frame}".repeat(3) +
        "\\begin{center}\\end{center}".repeat(6),
    );
    const envs = [...TEX_STANDARD_ENVIRONMENTS];
    expect(names(rankTexCompletions(envs, "c", "env", "substring", d, null, ["frame", "$text"]))[0]).toBe("columns");
    expect(names(rankTexCompletions(envs, "c", "env", "substring", d, null, ["$text"]))[0]).toBe("center");
  });
});
