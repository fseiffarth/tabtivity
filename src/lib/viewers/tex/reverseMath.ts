/**
 * Reverse SyncTeX inside a formula: the glyph under a PDF click → its place in
 * the TeX draft.
 *
 * SyncTeX cannot answer this. A formula's boxes are built when the math list is
 * converted, which happens at its closing delimiter, so every glyph of an
 * `align` carries the `\end{align}` line and none carries a column. The word
 * matcher (`reverseWord.ts`) does not reach it either: it reads prose words,
 * and a formula is single letters, digits and symbols the source spells as
 * control sequences.
 *
 * So the click is matched by content. The PDF side sends the glyph under the
 * pointer with its neighbours in the page's own text order ({@link
 * glyphsAtPoint}); the editor reads the paragraph around the line SyncTeX named
 * into the glyphs it would print ({@link sourceTokens}) and aligns the two
 * sequences through the clicked glyph ({@link locateSourceGlyph}). The
 * alignment allows gaps: TeX prints a superscript before its subscript and an
 * equation number in the middle of the stream, and the source holds labels and
 * macros the page never shows.
 */
import type { TextItemBox } from "./tex";

/** The PDF glyph under the pointer among its neighbours in the page's text
 * order, each already folded ({@link foldGlyph}); `index` is the clicked one. */
export interface PdfGlyphs {
  chars: string[];
  index: number;
}

/** Glyphs sent on each side of the clicked one. */
const GLYPH_RADIUS = 30;

/** One spelling for glyphs that Unicode normalisation leaves apart: what the
 * source types (`-`, `*`, `'`) against what a math font prints (`−`, `∗`, `′`),
 * and the code points different fonts give the same symbol. */
const FOLD: Record<string, string> = {
  "−": "-", "‐": "-", "‑": "-", "–": "-", "—": "-",
  "∗": "*", "′": "'", "’": "'", "‘": "'",
  "∆": "Δ", "∘": "◦", "⋅": "·", "‖": "∥", "∣": "|", "∶": ":", "∕": "/", "⁄": "/",
  "〈": "⟨", "〉": "⟩", "↦": "→", "≅": "∼=", "∖": "\\",
};

/** A spacing accent a math font prints beside its letter (`\hat x` → `ˆx`):
 * the source spells it as a command, so it is not a glyph to match. */
const SPACING_ACCENT = /[ˆˇ]/;

/**
 * The comparison form of a PDF character or a source symbol: compatibility
 * forms opened (`ﬁ` → `fi`, `𝑥` → `x`, `ϵ` → `ε`, `ℝ` → `R`), accents and
 * negation slashes dropped (`é` → `e`, `≠` → `=`: pdfTeX prints the slash as a
 * glyph of its own), then {@link FOLD}. Whitespace folds to nothing.
 */
export function foldGlyph(text: string): string[] {
  const out: string[] = [];
  for (const ch of text.normalize("NFKC").normalize("NFD")) {
    if (/[\p{M}\p{Z}\p{C}]/u.test(ch) || SPACING_ACCENT.test(ch)) continue;
    out.push(...(FOLD[ch] ?? ch));
  }
  return out;
}

/** A rough advance for one character of a run, in units of an average letter:
 * pdf.js gives a run's width, not its letters', and `) =` split in equal
 * thirds puts a click on the `=` onto the space before it. */
function advance(ch: string) {
  if (/[\s.,;:!|'`()[\]ijlftI]/.test(ch)) return 0.55;
  if (/[mwMW=+<>−≤≥→]/.test(ch)) return 1.45;
  return 1;
}

/**
 * The glyph at the point (`x`, `y`) with its neighbours in the page's text
 * order, from the page's positioned text runs (`items`, in the point's own
 * space — SyncTeX's unturned one). A point on no glyph takes the nearest one
 * within a letter or so (a fraction bar, the gap beside a big operator);
 * farther off there is none. Pure / tested.
 */
export function glyphsAtPoint(items: TextItemBox[], x: number, y: number): PdfGlyphs | undefined {
  const chars: string[] = [];
  let hit = -1;
  let hitGap = Infinity;
  let hitCentre = Infinity;
  for (const it of items) {
    if (!it.str || it.w <= 0) continue;
    const letters = Array.from(it.str);
    const unit = it.w / letters.reduce((sum, ch) => sum + advance(ch), 0);
    let left = it.x;
    for (const ch of letters) {
      const width = advance(ch) * unit;
      const folded = foldGlyph(ch);
      if (folded.length) {
        const dx = x < left ? left - x : x > left + width ? x - (left + width) : 0;
        const dy = y < it.y ? it.y - y : y > it.y + it.h ? y - (it.y + it.h) : 0;
        const gap = Math.hypot(dx, dy);
        const centre = Math.hypot(x - (left + width / 2), y - (it.y + it.h / 2));
        // A sub/superscript's band overlaps its base's: among the boxes the
        // point is in (or equally far from), the nearest centre is the glyph.
        if (gap <= it.h * 1.5 && (gap < hitGap || (gap === hitGap && centre < hitCentre))) {
          hit = chars.length;
          hitGap = gap;
          hitCentre = centre;
        }
        chars.push(...folded);
      }
      left += width;
    }
  }
  if (hit < 0) return undefined;
  const start = Math.max(0, hit - GLYPH_RADIUS);
  return { chars: chars.slice(start, hit + GLYPH_RADIUS + 1), index: hit - start };
}

/** What a math control word prints, as the glyphs pdf.js reads back. Names
 * sharing a glyph are listed together; an operator name prints its letters. */
const SYMBOLS = new Map<string, string[]>();
for (const entry of `
  alpha α|beta β|gamma γ|delta δ|epsilon varepsilon ε|zeta ζ|eta η|theta vartheta θ|iota ι|kappa varkappa κ
  lambda λ|mu μ|nu ν|xi ξ|pi varpi π|rho varrho ρ|sigma σ|varsigma ς|tau τ|upsilon υ|phi varphi φ|chi χ|psi ψ
  omega ω|Gamma Γ|Delta Δ|Theta Θ|Lambda Λ|Xi Ξ|Pi Π|Sigma Σ|Upsilon Υ|Phi Φ|Psi Ψ|Omega Ω
  le leq leqslant ≤|ge geq geqslant ≥|ne neq =|times ×|cdot ·|in ∈|notin ∈|ni ∋|infty ∞|partial ∂|nabla ∇
  to rightarrow longrightarrow mapsto longmapsto →|gets leftarrow longleftarrow ←|Rightarrow implies Longrightarrow ⇒
  Leftarrow impliedby ⇐|Leftrightarrow iff Longleftrightarrow ⇔|leftrightarrow ↔|uparrow ↑|downarrow ↓
  forall ∀|exists ∃|subset ⊂|subseteq ⊆|supset ⊃|supseteq ⊇|cup ∪|cap ∩|pm ±|mp ∓|approx ≈|equiv ≡|sim ∼
  simeq ≃|cong ∼=|propto ∝|ell l|hbar ħ|emptyset varnothing ∅|neg lnot ¬|wedge land ∧|vee lor ∨
  star ⋆|ast *|circ ◦|oplus ⊕|otimes ⊗|perp bot ⊥|top ⊤|parallel Vert lVert rVert ∥|ll ≪|gg ≫|langle ⟨|rangle ⟩
  setminus backslash \\|div ÷|bullet •|dagger †|angle ∠|triangle △|prec ≺|succ ≻|lceil ⌈|rceil ⌉|lfloor ⌊
  rfloor ⌋|vdash ⊢|prime '|aleph ℵ|Re R|Im I|wp ℘|sqrt √|ldots dots dotsc ...|cdots dotsb dotsm ···|colon :
  sum ∑|prod ∏|coprod ∐|int ∫|oint ∮|bigcup ⋃|bigcap ⋂|bigoplus ⨁|bigotimes ⨂|lbrace {|rbrace }
  sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|coth|log|ln|lg|exp|lim|liminf|limsup|max|min
  sup|inf|det|dim|ker|deg|gcd|arg|hom|Pr|argmax|argmin
`.split(/[|\n]/)) {
  const words = entry.trim().split(/\s+/).filter(Boolean);
  if (!words.length) continue;
  // An operator name stands alone and prints itself; otherwise the last word
  // is the glyph and the ones before it are its names.
  const names = words.length > 1 ? words.slice(0, -1) : words;
  const glyphs = foldGlyph(words[words.length - 1]);
  for (const name of names) SYMBOLS.set(name, glyphs);
}
for (const name of ["mid", "vert", "lvert", "rvert"]) SYMBOLS.set(name, ["|"]);

/** Computer Modern's extension font carries no Unicode names, so pdf.js reads
 * its big operators back as the letters at their slots (text and display size). */
const UNNAMED = new Map([["sum", "PX"], ["prod", "QY"], ["int", "RZ"], ["oint", "HI"], ["bigcup", "S["], ["bigcap", "T\\"]]);

/** Control words that print nothing of their own in a formula: structure,
 * fonts, spacing, sizing, accents. Anything else unknown there is taken for
 * a macro that may print a glyph ({@link SrcToken.wild}). */
const SILENT = new Set(`
  frac dfrac tfrac cfrac binom dbinom tbinom left right middle big Big bigg Bigg bigl bigr bigm Bigl Bigr Bigm
  biggl biggr biggm Biggl Biggr Biggm mathbf mathrm mathit mathcal mathbb mathfrak mathsf mathtt mathscr mathds
  boldsymbol bm bf rm it sf tt cal text textrm textit textbf textsf texttt textnormal textup mbox hbox emph
  operatorname mathop mathrel mathbin mathord mathopen mathclose mathpunct quad qquad enspace enskip thinspace
  displaystyle textstyle scriptstyle scriptscriptstyle limits nolimits nonumber notag hat widehat tilde widetilde
  bar overline underline vec dot ddot dddot check breve acute grave mathring overbrace underbrace overset underset
  stackrel substack hline cline hfill hfil smash boxed not displaybreak allowbreak intertext shortintertext
  mathstrut strut par noindent item centering bigskip medskip smallskip newline linebreak nobreak pagebreak
  section subsection subsubsection paragraph subparagraph chapter title caption footnote textsuperscript
  textsubscript tag ensuremath xleftarrow xrightarrow overrightarrow overleftarrow cancel label
`.trim().split(/\s+/));

/** Commands whose leading brace groups are settings, not text: `[n]` of them. */
const HIDDEN_ARGS = new Map<string, number>();
for (const name of `label ref eqref cref Cref autoref pageref nameref input include includegraphics bibliography
  bibliographystyle usepackage documentclass hspace vspace color phantom hphantom vphantom pagestyle thispagestyle
  textcolor colorbox href hypertarget hyperref hyperlink pagecolor definecolor`.split(/\s+/)) HIDDEN_ARGS.set(name, 1);
for (const name of ["rule", "setlength", "addtolength", "setcounter", "addtocounter"]) HIDDEN_ARGS.set(name, 2);

const MATH_ENV = /^(?:equation|align|alignat|xalignat|flalign|gather|multline|eqnarray|displaymath|math|dmath)\*?$/;
/** Environments whose `\begin` takes a brace group more (a column spec, a
 * width), and those that take two. */
const ARG_ENV = /^(?:array|tabular|longtable|alignat|xalignat|alignedat|subarray|minipage|multicols|thebibliography)\*?$/;
const ARGS_ENV = /^(?:tabularx|tabulary|tabular\*)$/;

/** One glyph the source would print, with the span that spells it. */
export interface SrcToken {
  /** Folded glyph; lowercased outside a formula, where case is typography. */
  text: string;
  /** Other characters a PDF may read this glyph back as ({@link UNNAMED}). */
  alt?: string;
  /** An unknown control word in a formula: maybe one glyph, maybe none. */
  wild?: boolean;
  math: boolean;
  /** 1-based line and UTF-16 column of the span, and its length. */
  line: number;
  column: number;
  length: number;
}

/**
 * The glyphs `text` prints, in source order. `firstLine` is the 1-based line
 * `text` starts on, which must be outside any formula (a blank line is).
 */
export function sourceTokens(text: string, firstLine = 1): SrcToken[] {
  const out: SrcToken[] = [];
  let line = firstLine;
  let lineStart = 0;
  let scanned = 0;
  let dollar = false;
  let env = 0;
  /** `[`/`]` of an optional argument: read through, never glyphs. */
  const silentAt = new Set<number>();
  const emit = (glyphs: Iterable<string>, at: number, length: number, extra?: Partial<SrcToken>) => {
    for (; scanned < at; scanned++) {
      if (text[scanned] === "\n") {
        line++;
        lineStart = scanned + 1;
      }
    }
    const math = dollar || env > 0;
    for (const glyph of glyphs) {
      out.push({ text: math ? glyph : glyph.toLowerCase(), math, line, column: at - lineStart + 1, length, ...extra });
    }
  };
  const blanks = (i: number) => {
    while (text[i] === " " || text[i] === "\t") i++;
    return i;
  };
  /** The index after the group or optional argument opening at `i`, else `i`. */
  const skip = (i: number, open: string, close: string) => {
    if (text[i] !== open) return i;
    let depth = 0;
    for (let j = i; j < text.length; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === "{" || (open === "[" && j === i)) depth++;
      else if (text[j] === "}" || (text[j] === close && depth === 1)) {
        if (--depth === 0) return j + 1;
      }
    }
    return i;
  };
  const skipOptional = (i: number) => skip(blanks(i), "[", "]");
  const skipGroup = (i: number) => skip(blanks(i), "{", "}");
  const word = /\\([a-zA-Z@]+)\*?/y;

  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    const math = dollar || env > 0;
    if (ch === "%") {
      const eol = text.indexOf("\n", i);
      i = eol < 0 ? text.length : eol;
    } else if (ch === "$") {
      i += text[i + 1] === "$" ? 2 : 1;
      dollar = !dollar;
    } else if (ch === "\\") {
      word.lastIndex = i;
      const m = word.exec(text);
      if (!m) {
        // A control symbol.
        const sym = text[i + 1] ?? "";
        const at = i;
        i += 1 + sym.length;
        if (sym === "(" || sym === "[") env++;
        else if (sym === ")" || sym === "]") env = Math.max(0, env - 1);
        else if (sym === "\\") i = skip(text[i] === "*" ? i + 1 : i, "[", "]");
        else if (sym === "|") emit(["∥"], at, 2);
        else if ("{}%&#$_".includes(sym) && sym) emit([sym], at, 2);
        continue;
      }
      const name = m[1];
      const at = i;
      i = word.lastIndex;
      if (name === "begin" || name === "end") {
        const close = skipGroup(i);
        const envName = text.slice(i, close).replace(/[{}\s]/g, "");
        i = close;
        if (MATH_ENV.test(envName)) env = name === "begin" ? env + 1 : Math.max(0, env - 1);
        if (name === "begin" && !MATH_ENV.test(envName)) i = skipOptional(i);
        if (name === "begin") {
          for (let n = ARGS_ENV.test(envName) ? 2 : ARG_ENV.test(envName) ? 1 : 0; n > 0; n--) {
            i = skipOptional(skipGroup(i));
          }
        }
      } else if (HIDDEN_ARGS.has(name) || /^[cC]ite/.test(name)) {
        for (let n = HIDDEN_ARGS.get(name) ?? 1; n > 0; n--) {
          i = skipOptional(i);
          i = skipOptional(i);
          i = skipGroup(i);
        }
      } else if (SYMBOLS.has(name)) {
        emit(SYMBOLS.get(name) ?? [], at, i - at, UNNAMED.has(name) ? { alt: UNNAMED.get(name) } : undefined);
        if (name === "sqrt" && text[i] === "[") {
          // `\sqrt[3]{x}` prints the 3, not the brackets.
          const close = skip(i, "[", "]");
          if (close !== i) silentAt.add(i).add(close - 1);
        }
      } else if (math && !SILENT.has(name)) {
        emit([""], at, i - at, { wild: true });
      }
    } else {
      if (silentAt.has(i)) {
        // Nothing to print.
      } else if (/[\p{L}\p{N}]/u.test(ch)) {
        emit(foldGlyph(ch), i, 1);
      } else if (math ? "+-=<>/()[]|,.;:!?*'".includes(ch) : ".,;:!?()".includes(ch)) {
        emit(foldGlyph(ch), i, 1);
      }
      i++;
    }
  }
  return out;
}

/** Alignment scores: a glyph both sides agree on, one the source may or may not
 * print, a glyph standing where another was expected, and a glyph only one
 * side has. A macro costs nothing to pass over: most print nothing. */
const MATCH = 2;
const MAYBE = 0.5;
const CLASH = -1.5;
const GAP = -1;
/** The least agreement that places a glyph: four glyphs' worth, or the whole
 * paragraph when it is shorter. */
const ENOUGH = 4 * MATCH;
/** How far from its place in the sequence an out-of-order glyph is looked for. */
const SLOT_REACH = 8;
/** Lines of the paragraph read on each side of the SyncTeX line. */
const BLOCK_REACH = 200;

/**
 * Where the clicked PDF glyph is written in `source`, when that is inside a
 * formula of the paragraph around `line` (the line SyncTeX named — for display
 * math the environment's last). Undefined for a glyph of the prose (the word
 * matcher's to place), for a paragraph without a formula, and when too little
 * around the glyph agrees with the source to tell.
 *
 * Every source glyph that could be the clicked one is scored by how far the
 * two sequences agree outwards from it on both sides, gaps allowed; the best
 * wins, the one nearer `line` on a draw. When the sequences agree better with
 * the clicked glyph left out, it is one TeX printed out of source order (a
 * superscript before its subscript) and is looked for a few places off, or one
 * the source does not spell (an equation number), which takes the glyph before it.
 * Scores are multiples of a half, so comparing them for equality is exact.
 */
export function locateSourceGlyph(source: string, line: number, glyphs: PdfGlyphs) {
  const lines = source.split("\n");
  const anchor = Math.min(Math.max(0, line - 1), lines.length - 1);
  let first = anchor;
  let last = anchor;
  while (first > 0 && anchor - first < BLOCK_REACH && lines[first - 1].trim()) first--;
  while (last + 1 < lines.length && last - anchor < BLOCK_REACH && lines[last + 1].trim()) last++;
  const tokens = sourceTokens(lines.slice(first, last + 1).join("\n"), first + 1);
  if (!tokens.some((t) => t.math)) return undefined;

  const pdf = glyphs.chars;
  const lower = pdf.map((ch) => ch.toLowerCase());
  const n = pdf.length;
  const m = tokens.length;
  const same = (i: number, j: number) => {
    const t = tokens[j];
    return !t.wild && (pdf[i] === t.text || (!t.math && lower[i] === t.text) || !!t.alt?.includes(pdf[i]));
  };
  const pair = (i: number, j: number) => (tokens[j].wild ? MAYBE : same(i, j) ? MATCH : CLASH);
  const pass = (j: number) => (tokens[j].wild ? 0 : GAP);
  // before[i][j]: the best agreement of the glyphs ending just before PDF
  // glyph i and source glyph j; after[i][j]: of those starting at them. Both
  // may stop anywhere (never below 0), so a stretch that differs ends the
  // run instead of sinking it.
  const width = m + 1;
  const before = new Float32Array((n + 1) * width);
  const after = new Float32Array((n + 1) * width);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      before[i * width + j] = Math.max(
        0,
        before[(i - 1) * width + j - 1] + pair(i - 1, j - 1),
        before[(i - 1) * width + j] + GAP,
        before[i * width + j - 1] + pass(j - 1),
      );
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      after[i * width + j] = Math.max(
        0,
        after[(i + 1) * width + j + 1] + pair(i, j),
        after[(i + 1) * width + j] + GAP,
        after[i * width + j + 1] + pass(j),
      );
    }
  }

  const at = glyphs.index;
  if (at < 0 || at >= n) return undefined;
  // The clicked glyph read as source glyph j, both sequences agreeing around it…
  let hit = -1;
  let hitScore = -Infinity;
  for (const [j, token] of tokens.entries()) {
    if (!token.wild && !same(at, j)) continue;
    const score = before[at * width + j] + pair(at, j) + after[(at + 1) * width + j + 1];
    const nearer = hit >= 0 && Math.abs(token.line - line) < Math.abs(tokens[hit].line - line);
    if (score > hitScore || (score === hitScore && nearer)) {
      hit = j;
      hitScore = score;
    }
  }
  // …or as a glyph the source does not have at that place, the sequences
  // agreeing past it: it stands before source glyph `slot`.
  let slot = 0;
  let slotScore = -Infinity;
  for (let j = 0; j <= m; j++) {
    const score = before[at * width + j] + GAP + after[(at + 1) * width + j];
    if (score > slotScore) {
      slot = j;
      slotScore = score;
    }
  }
  if (Math.max(hitScore, slotScore) < Math.min(ENOUGH, MATCH * m)) return undefined;
  if (hitScore <= slotScore) {
    // The agreement with the clicked glyph left out: which source glyph each
    // of its neighbours took (source index → PDF index).
    const taken = new Map<number, number>();
    for (let i = at, j = slot; i > 0 && j > 0 && before[i * width + j] > 0; ) {
      const here = before[i * width + j];
      if (here === before[(i - 1) * width + j - 1] + pair(i - 1, j - 1)) {
        if (pair(i - 1, j - 1) > 0) taken.set(j - 1, i - 1);
        i--;
        j--;
      } else if (here === before[(i - 1) * width + j] + GAP) i--;
      else j--;
    }
    for (let i = at + 1, j = slot; i < n && j < m && after[i * width + j] > 0; ) {
      const here = after[i * width + j];
      if (here === after[(i + 1) * width + j + 1] + pair(i, j)) {
        if (pair(i, j) > 0) taken.set(j, i);
        i++;
        j++;
      } else if (here === after[(i + 1) * width + j] + GAP) i++;
      else j++;
    }
    // A draw is two like glyphs side by side with one place between them in
    // the source (`\frac{1}{n}\sum^{n}` prints `1 n n ∑`): they keep their
    // order, so the clicked one is out of place only as the later of the two.
    const rival = taken.get(hit);
    if (hitScore < slotScore || (rival != null && rival < at)) {
      // Printed out of source order (TeX sets `^n` before `_{i=1}`): the same
      // glyph a few places off, not yet spoken for. Else not spelled at all (an
      // equation number, a citation's): the glyph before it, the end of what
      // it belongs to.
      hit = slot > 0 ? slot - 1 : slot;
      for (let d = 0; d < SLOT_REACH; d++) {
        const near = [slot - 1 - d, slot + d].find((j) => j >= 0 && j < m && same(at, j) && !taken.has(j));
        if (near != null) {
          hit = near;
          break;
        }
      }
    }
  }
  const token = tokens[hit];
  if (!token?.math) return undefined;
  return { line: token.line, column: token.column, length: token.length };
}
