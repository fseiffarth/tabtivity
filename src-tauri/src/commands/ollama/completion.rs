//! Local autocomplete for the text editor: the prompt or fill-in-the-middle
//! request for a caret, and what of the model's answer is shown. The command
//! that streams it, `complete_text`, is in `commands/ollama.rs`.

use std::time::Duration;

use super::{host_setting, resolve_ollama_addr};

// ── Local code/text autocomplete (TODO Group M #45) ──────────────────────────
//
// Opt-in completion uses the configured, policy-checked Ollama endpoint, with
// no cloud fallback. Native insert-capable models use /api/generate; chat models
// use a dedicated system role. Both streams are cancellable at the socket.

/// System message that turns a general instruct/chat model into a fill-in-the-
/// middle completion engine: it must INSERT between BEFORE and AFTER (not author a
/// fresh reply). How *much* to insert is left to the per-request TASK hint (see
/// [`CompletionMode`]) so the same engine serves sentence, block, and whole-scope
/// completions. Verified against llama3.2:3b. Pure + sent as the chat `system` role.
const COMPLETION_SYSTEM: &str = "You are a fill-in-the-middle autocomplete engine inside a code/text \
editor. You receive the text BEFORE the cursor and the text AFTER the cursor. Output ONLY the raw text \
to INSERT at the cursor so that BEFORE + your insertion + AFTER reads as one correct, natural, continuous \
piece of text. Continue directly from the end of BEFORE and join smoothly into the start of AFTER. Insert \
exactly what the TASK asks for and no more. Never repeat, rewrite, or quote any text from BEFORE or AFTER. \
Keep the natural language of the surrounding document; never translate it. \
No preamble, no quotes, no code fences, no explanations, no labels.";

/// How much of a completion to generate (#45 modes). Chosen per file type in
/// settings and cycled live with Shift+Tab while a suggestion is showing. Drives
/// both the TASK hint in [`completion_prompt`] and the `num_predict` output cap.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum CompletionMode {
    /// Finish the current word/sentence/line only (default; least intrusive).
    Sentence,
    /// Finish the current code block / paragraph (may span several lines).
    Block,
    /// Complete the whole enclosing function or scope.
    Scope,
}

impl CompletionMode {
    /// Parse the frontend's mode string; anything unknown/absent falls back to the
    /// conservative `Sentence` mode.
    pub(super) fn parse(s: &str) -> Self {
        match s {
            "block" => Self::Block,
            "scope" => Self::Scope,
            _ => Self::Sentence,
        }
    }

    /// Output cap (tokens). Larger modes need more room, but each stays bounded so
    /// a local model can't run away generating the rest of the file.
    pub(super) fn num_predict(self) -> u32 {
        match self {
            Self::Sentence => 128,
            Self::Block => 256,
            Self::Scope => 512,
        }
    }
}

/// True when the cursor sits in the middle of a sentence — i.e. the last
/// non-space/tab character of `prefix` is a word/comma rather than a sentence
/// terminator, a newline, or the start of the document. Used to bias the model
/// toward finishing the current sentence first. Pure + tested.
pub(super) fn is_mid_sentence(prefix: &str) -> bool {
    match prefix.trim_end_matches([' ', '\t']).chars().last() {
        None => false,
        Some(c) => !matches!(c, '.' | '!' | '?' | ':' | ';' | '\n'),
    }
}

/// Natural-language text: sentence stops, and on the chat prompt (a model
/// without `insert`) the keep-the-language-and-markup instruction.
pub(super) fn is_completion_prose(language: &str) -> bool {
    matches!(language.to_ascii_lowercase().as_str(), "" | "text" | "plain" | "txt" | "markdown" | "md" | "mdx" | "tex" | "latex" | "rst")
}

/// Byte boundary of the first line/sentence end. Wait for lookahead after a
/// period so a decimal split across stream chunks is not cut in half.
pub(super) fn completion_stop(text: &str, prose: bool, done: bool) -> Option<usize> {
    for (at, ch) in text.char_indices() {
        if ch == '\n' || ch == '\r' { return Some(at); }
        if prose && matches!(ch, '.' | '!' | '?' | '。' | '！' | '？') {
            let end = at + ch.len_utf8();
            let next = text[end..].chars().next();
            if matches!(ch, '。' | '！' | '？')
                || next.is_some_and(char::is_whitespace)
                || (done && next.is_none())
            {
                return Some(end);
            }
        }
    }
    None
}

/// Line-comment tokens used to recognise code-intent comments. Prose headings
/// are not comments; unknown code languages use the two most common tokens.
fn line_comment_tokens(language: &str) -> &'static [&'static str] {
    match language.to_ascii_lowercase().as_str() {
        "rust" | "c" | "cpp" | "c++" | "h" | "hpp" | "java" | "javascript" | "js" | "jsx"
        | "typescript" | "ts" | "tsx" | "go" | "swift" | "kotlin" | "kt" | "scala" | "dart"
        | "php" | "csharp" | "cs" | "c#" | "objc" | "objectivec" | "groovy" | "rust-objc" => {
            &["//"]
        }
        "python" | "py" | "ruby" | "rb" | "bash" | "sh" | "shell" | "zsh" | "perl" | "pl" | "r"
        | "yaml" | "yml" | "toml" | "makefile" | "make" | "dockerfile" | "elixir" | "ex"
        | "nix" => &["#"],
        "sql" | "lua" | "haskell" | "hs" | "ada" | "elm" => &["--"],
        "lisp" | "clojure" | "clj" | "scheme" | "racket" | "asm" => &[";"],
        "tex" | "latex" | "matlab" | "erlang" | "erl" => &["%"],
        // Prose / unknown-empty: do not treat any line as a code-intent comment.
        "" | "markdown" | "md" | "mdx" | "text" | "plain" | "txt" | "rst" | "html" | "xml"
        | "css" => &[],
        // Some other named code-ish language we don't have a table entry for.
        _ => &["//", "#"],
    }
}

/// If `line` is a single comment line, return its human-readable body (comment
/// token, any repeated token chars like `///`/`##`, surrounding `/* */`, and
/// whitespace stripped); otherwise `None`. Pure + tested.
fn strip_comment_line(line: &str, tokens: &[&str]) -> Option<String> {
    let t = line.trim();
    // Single-line block comment `/* … */` (C-family only).
    if tokens.contains(&"//") && t.starts_with("/*") {
        let body = t.trim_start_matches("/*").trim_end_matches("*/").trim();
        return Some(body.to_string());
    }
    for tok in tokens {
        if let Some(rest) = t.strip_prefix(tok) {
            // Drop extra repeats of the token's first char (`///`, `##`, `--!`).
            let lead = tok.chars().next().unwrap_or(' ');
            return Some(rest.trim_start_matches(lead).trim().to_string());
        }
    }
    None
}

/// Detect an "intent comment" sitting immediately before the caret and return its
/// combined text, so [`completion_prompt`] can switch from continuing prose to
/// *implementing the comment as code*. Fires when the caret is on a fresh (blank or
/// indent-only) line directly below a run of comment lines, or at the end of a
/// comment line itself; consecutive comment lines above are merged into one
/// instruction. Returns `None` for non-code languages, when there is no comment, or
/// when the text doesn't read like an instruction (needs ≥2 words and ≥3 letters,
/// so a lone `//` or a `// ----` divider never triggers). Pure + tested.
pub(super) fn trailing_comment_intent(prefix: &str, language: &str) -> Option<String> {
    let tokens = line_comment_tokens(language);
    if is_completion_prose(language) || tokens.is_empty() {
        return None;
    }
    let lines: Vec<&str> = prefix.split('\n').collect();
    let n = lines.len();
    if n == 0 {
        return None;
    }
    // Index of the last comment line of the block to read.
    let last = if lines[n - 1].trim().is_empty() {
        // Caret on its own fresh line: the comment block is just above it.
        if n < 2 {
            return None;
        }
        n - 2
    } else if strip_comment_line(lines[n - 1], tokens).is_some() {
        // Caret at the end of a comment line itself.
        n - 1
    } else {
        return None;
    };
    // Walk up the consecutive run of comment lines ending at `last`.
    let mut texts = Vec::new();
    let mut i = last as isize;
    while i >= 0 {
        match strip_comment_line(lines[i as usize], tokens) {
            Some(t) => texts.push(t),
            None => break,
        }
        i -= 1;
    }
    texts.reverse();
    let intent = texts
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let letters = intent.chars().filter(|c| c.is_alphabetic()).count();
    if letters >= 3 && intent.split_whitespace().count() >= 2 {
        Some(intent)
    } else {
        None
    }
}

/// A reference file the user attached to inform a completion (#45 context files).
/// Its `content` is included (size-capped) as read-only CONTEXT in the prompt so
/// the local model can draw on sibling project files when completing the current
/// one. Deserialized from the frontend's `context` array.
#[derive(serde::Deserialize)]
pub struct ContextFile {
    pub name: String,
    pub content: String,
}

/// Per-file and total caps (bytes) on attached context, so a few large files can't
/// blow past a small local model's context window. Each file is truncated to the
/// per-file cap; files are included in order until the total cap is reached.
const MAX_CONTEXT_PER_FILE: usize = 6000;
pub(super) const MAX_CONTEXT_TOTAL: usize = 24000;

/// Truncate `s` to at most `max` bytes, backing off to the nearest char boundary
/// so the result is always valid UTF-8. Pure.
pub(super) fn truncate_chars(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    s[..s.floor_char_boundary(max)].to_string()
}

/// Build the read-only CONTEXT preamble from attached reference files, size-capped
/// (see [`MAX_CONTEXT_PER_FILE`]/[`MAX_CONTEXT_TOTAL`]). Each file becomes a labelled
/// `--- <name> ---` block; empty/whitespace-only files are skipped. Returns an empty
/// string when there is nothing to include, so [`completion_prompt`] can omit the
/// section entirely. Pure + tested.
pub(super) fn build_context_block(files: &[ContextFile]) -> String {
    let mut out = String::new();
    for (name, body) in capped_references(files, |_| true) {
        out.push_str("--- ");
        out.push_str(name);
        out.push_str(" ---\n");
        out.push_str(&body);
        out.push_str("\n\n");
    }
    out
}

/// The references a request may carry, in order, each trimmed and truncated
/// to [`MAX_CONTEXT_PER_FILE`] until [`MAX_CONTEXT_TOTAL`] is spent. Empty
/// files and those `keep` refuses are skipped and cost nothing. Pure.
fn capped_references(files: &[ContextFile], keep: impl Fn(&ContextFile) -> bool) -> Vec<(&str, String)> {
    let mut out = Vec::new();
    let mut total = 0usize;
    for f in files {
        if total >= MAX_CONTEXT_TOTAL {
            break;
        }
        if !keep(f) {
            continue;
        }
        let cap = MAX_CONTEXT_PER_FILE.min(MAX_CONTEXT_TOTAL - total);
        let body = truncate_chars(f.content.trim(), cap);
        if body.is_empty() {
            continue;
        }
        total += body.len();
        out.push((f.name.trim(), body));
    }
    out
}

/// A FIM model family whose trained multi-file layout is known, so references
/// can travel on the FIM path through `raw: true` (plan, fixed decision 2).
pub(super) struct FimLayout {
    /// Matched against the model's family key ([`fim_family_key`]).
    starts_with: &'static str,
    repo_name: &'static str,
    file_sep: &'static str,
    fim_prefix: &'static str,
    fim_suffix: &'static str,
    fim_middle: &'static str,
    /// The family's other control tokens, sent as stop strings too.
    extra_stops: &'static [&'static str],
}

impl FimLayout {
    /// Every control token: what a raw prompt stops at and what no reference,
    /// file name or caret text may contain.
    fn tokens(&self) -> impl Iterator<Item = &'static str> + '_ {
        [self.repo_name, self.file_sep, self.fim_prefix, self.fim_suffix, self.fim_middle]
            .into_iter()
            .chain(self.extra_stops.iter().copied())
    }

    fn holds_token(&self, text: &str) -> bool {
        self.tokens().any(|token| text.contains(token))
    }
}

/// Families with a known layout. `qwen2.5-coder` is Qwen's repository-level
/// layout (`<|repo_name|>`, `<|file_sep|>`, then the FIM tokens), as the
/// model card describes it.
const FIM_LAYOUTS: &[FimLayout] = &[FimLayout {
    starts_with: "qwen2.5-coder",
    repo_name: "<|repo_name|>",
    file_sep: "<|file_sep|>",
    fim_prefix: "<|fim_prefix|>",
    fim_suffix: "<|fim_suffix|>",
    fim_middle: "<|fim_middle|>",
    extra_stops: &["<|endoftext|>", "<|fim_pad|>"],
}];

/// A model name's family key: lower case, between the last `/` and the `:`
/// (`registry.example/ns/Qwen2.5-Coder:1.5b` → `qwen2.5-coder`). Pure.
pub(super) fn fim_family_key(model: &str) -> String {
    let name = model.trim().rsplit('/').next().unwrap_or("");
    name.split(':').next().unwrap_or("").to_ascii_lowercase()
}

pub(super) fn fim_layout(model: &str) -> Option<&'static FimLayout> {
    let key = fim_family_key(model);
    FIM_LAYOUTS.iter().find(|layout| key.starts_with(layout.starts_with))
}

/// Build the user message paired with [`COMPLETION_SYSTEM`]: a per-caret TASK hint
/// plus the text before the caret (`prefix`) and after it (`suffix`) as labelled
/// sections, so the model inserts at the cursor rather than rewriting the document.
/// The TASK is selected by `mode`: `Sentence` keeps the insertion to the current
/// word/sentence/line (and, when mid-sentence, biases toward finishing it first),
/// `Block` completes the current block/paragraph, and `Scope` the whole enclosing
/// function or scope. When `context` is non-empty it is inserted as a read-only
/// REFERENCE FILES section before AFTER/BEFORE. Section order is
/// `Language / references / AFTER / BEFORE / TASK`, so the text that changes
/// while typing is last (plan B4). Pure + tested.
pub(super) fn completion_prompt(
    prefix: &str,
    suffix: &str,
    language: &str,
    mode: CompletionMode,
    context: &str,
) -> String {
    let lang = if language.is_empty() {
        "text"
    } else {
        language
    };
    // When the caret sits just after a natural-language comment, switch from
    // continuing text to *implementing that comment as code* (#45 intent comments).
    let task: String = if let Some(desc) = trailing_comment_intent(prefix, language) {
        format!(
            "TASK: The comment line(s) immediately above the cursor describe the code to write \
next: \"{desc}\". Output the {lang} code that implements that description, starting on a new line \
below the comment, matching the surrounding indentation and style, and joining smoothly into AFTER. \
Write only that code — do not repeat, rewrite, or extend the comment, and add no explanations."
        )
    } else {
        match mode {
            CompletionMode::Sentence => {
                if is_mid_sentence(prefix) {
                    "TASK: The cursor is in the middle of a sentence. Output only what completes the \
current word and sentence so it joins smoothly into AFTER. Keep it to a single sentence or line; do \
not begin a new paragraph."
                } else {
                    "TASK: Continue from the end of BEFORE with a brief, on-topic insertion that leads \
into AFTER. Keep it to one sentence or line; do not begin a new paragraph or topic."
                }
            }
            CompletionMode::Block => {
                "TASK: Continue from the end of BEFORE, completing the current line and the rest of the \
current code block, statement, or paragraph. You may span several lines, but stop at the end of that \
block — do not write the remainder of the document."
            }
            CompletionMode::Scope => {
                "TASK: Continue from the end of BEFORE, completing the entire enclosing function, block, \
or scope — its full body, with balanced brackets and indentation — so it joins into AFTER. Stop at \
the end of that function or scope; do not continue past it."
            }
        }
        .to_string()
    };
    let reference = if context.is_empty() {
        String::new()
    } else {
        format!(
            "REFERENCE FILES (read-only context from the project — use only to inform the \
insertion; never output, quote, or repeat them):\n{context}\n"
        )
    };
    let prose = if is_completion_prose(language) {
        "Continue prose in the natural language of BEFORE and AFTER, even when references use another language. Preserve Markdown/LaTeX markup. Do not translate or switch to English.\n"
    } else { "" };
    // What changes while the user types goes last: the prefix's tail, and the
    // TASK, which switches at a line start and at `;` or `:`. Everything before
    // the first changed token is served from the model's prompt cache.
    format!("Language: {lang}\n{prose}\n{reference}AFTER:\n{suffix}\n\nBEFORE:\n{prefix}\n\n{task}")
}

/// Strip wrapping artefacts a chat model sometimes adds around a raw completion:
/// a leading conversational preamble line ("Here is the continuation:") and
/// leading/trailing code fences. Conservative — a preamble line is dropped only
/// when it clearly reads as a preface AND ends with ':', so real first lines are
/// never eaten. Pure + tested.
pub(super) fn clean_completion(raw: &str) -> String {
    let mut s = raw.trim_matches('\n').to_string();

    // Defense in depth (the system prompt already forbids it): drop a leading
    // preamble line if the model added one anyway.
    if let Some(nl) = s.find('\n') {
        let first = s[..nl].trim();
        let lower = first.to_ascii_lowercase();
        let is_preamble = first.ends_with(':')
            && [
                "here is",
                "here's",
                "here are",
                "sure",
                "certainly",
                "of course",
                "the continuation",
                "continuation",
                "the reformatted",
                "the completed",
            ]
            .iter()
            .any(|p| lower.starts_with(p));
        if is_preamble {
            s = s[nl + 1..].trim_start_matches('\n').to_string();
        }
    }

    // Drop a leading ```lang fence and a trailing ``` if the model wrapped it.
    if s.starts_with("```") {
        if let Some(nl) = s.find('\n') {
            s = s[nl + 1..].to_string();
        }
        if let Some(idx) = s.rfind("```") {
            s = s[..idx].to_string();
        }
    }
    s
}

/// Smallest overlap we bother trimming, in chars — short enough to catch a
/// repeated word/operator ("fox", "a +") but above incidental 1–2 char matches.
const MIN_SEAM_OVERLAP: usize = 3;

/// Largest number of leading chars of `b` that are also a suffix of `a` (aligned
/// on char boundaries); 0 when there is no overlap. Completions are short, so the
/// quadratic scan is cheap. Pure + tested.
pub(super) fn overlap_len(a: &str, b: &str) -> usize {
    let max = a.len().min(b.len());
    for k in (1..=max).rev() {
        if b.is_char_boundary(k) && a.is_char_boundary(a.len() - k) && a[a.len() - k..] == b[..k] {
            return k;
        }
    }
    0
}

/// The model starting the caret's word over: BEFORE ends in the fragment "co"
/// and the answer begins "convex", which would read "coconvex". The fragment
/// (the whole run of word chars at the end of BEFORE) is dropped from the very
/// start of the answer, however short — the one seam below
/// [`MIN_SEAM_OVERLAP`] trimmed, since a chat model restarts a half-typed word
/// far more often than it continues one with the same letters. A number is
/// left alone ("1" then "10" is either). An answer that is still a piece of
/// the fragment (the "c" of a streamed "co…") is nothing yet. `None` when the
/// answer does not restart the word. Pure + tested.
fn strip_word_restart<'a>(prefix: &str, completion: &'a str) -> Option<&'a str> {
    let is_word = |c: char| c.is_alphanumeric() || c == '_';
    let start = prefix.char_indices().rev().take_while(|&(_, c)| is_word(c)).last()?.0;
    let fragment = &prefix[start..];
    if fragment.chars().all(char::is_numeric) {
        return None;
    }
    if let Some(rest) = completion.strip_prefix(fragment) {
        return Some(rest);
    }
    (!completion.is_empty() && fragment.starts_with(completion)).then_some("")
}

/// Remove text the model echoed from the surrounding context, so only the genuinely
/// new insertion remains. Small models often repeat the word/line just before the
/// cursor (BEFORE "…return " → completion "return a + b") or pre-echo the text just
/// after it. Trims a leading run of `completion` that repeats the tail of `prefix`
/// and a trailing run that repeats the head of `suffix`, ignoring whitespace at the
/// seam. With `keep_break` (see [`keeps_line_break`]) a line break after the
/// echoed tail survives with the next line's indentation, so code written below
/// an echoed comment lands on its own line, not inside the comment. Pure + tested.
pub(super) fn trim_context_overlap(prefix: &str, suffix: &str, completion: &str, keep_break: bool) -> String {
    // Leading overlap with the end of BEFORE.
    let head = completion.trim_start();
    let p = prefix.trim_end();
    let mut c = match overlap_len(p, head) {
        n if n >= MIN_SEAM_OVERLAP => {
            let rest = &head[n..];
            let body = rest.trim_start();
            let gap = &rest[..rest.len() - body.len()];
            match gap.rfind('\n') {
                // The last line break (with its `\r`), then the next line's indent.
                Some(nl) if keep_break && !body.is_empty() => {
                    &rest[if gap[..nl].ends_with('\r') { nl - 1 } else { nl }..]
                }
                // BEFORE ends inside its last word ("…brown fox" → "fox jumps"):
                // the space after the echo is the insertion's own.
                None if p.len() == prefix.len() && !body.is_empty() => rest,
                _ => body,
            }
        }
        _ => strip_word_restart(prefix, completion).unwrap_or(completion),
    };

    // Trailing overlap with the start of AFTER.
    let tail = c.trim_end();
    let s = suffix.trim_start();
    if overlap_len(tail, s) >= MIN_SEAM_OVERLAP {
        let m = overlap_len(tail, s);
        c = tail[..tail.len() - m].trim_end();
    }
    c.to_string()
}

/// Reserve before starting so a frontend abort can cancel even before the
/// generation command has arrived. Reservations expire if the caller disappears.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn prepare_text_completion() -> Result<String, String> {
    crate::services::text_completion::reserve()
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn cancel_text_completion(request_id: String) {
    crate::services::text_completion::cancel(&request_id);
}

/// Whether a chat answer's leading line break is part of the insertion: only
/// when the caret's line has text before it (else the break would double) and
/// the sentence stop is off (else [`completion_stop`] would cut the answer at
/// that break and return nothing). Pure.
fn keeps_line_break(prefix: &str, sentence: bool) -> bool {
    !sentence && !prefix.ends_with('\n')
}

/// Preserve native FIM whitespace. Chat output still needs conservative wrapper
/// cleanup; withhold incomplete fence/preamble lines while tokens arrive. With
/// `keep_break` one leading line break of the answer is set aside, the wrapper
/// handling runs on the rest, and the break is put back: a completion that
/// starts on the next line (code below an intent comment) stays there.
pub(super) fn completion_preview(raw: &str, fim: bool, done: bool, prefix: &str, suffix: &str, keep_break: bool) -> String {
    if fim {
        return raw.to_string();
    }
    let lead = if !keep_break {
        ""
    } else if raw.starts_with("\r\n") {
        "\r\n"
    } else if raw.starts_with('\n') {
        "\n"
    } else {
        ""
    };
    let rest = chat_preview(&raw[lead.len()..], done, prefix, suffix, keep_break);
    // Nothing to show yet, or the rest brought its own break (an echoed line).
    if rest.is_empty() || rest.starts_with(['\n', '\r']) {
        return rest;
    }
    format!("{lead}{rest}")
}

/// [`completion_preview`] of a chat answer without its kept line break.
fn chat_preview(raw: &str, done: bool, prefix: &str, suffix: &str, keep_break: bool) -> String {
    if !done && !raw.contains('\n') {
        let first = raw.trim_start().to_ascii_lowercase();
        if first.starts_with('`')
            || [
                "here is",
                "here's",
                "here are",
                "sure",
                "certainly",
                "of course",
                "continuation",
                "the continuation",
                "the completed",
                "the reformatted",
            ]
            .iter()
            .any(|p| p.starts_with(&first) || first.starts_with(p))
        {
            return String::new();
        }
    }
    let cleaned = clean_completion(raw);
    // Do not flicker by removing a suffix match that may still grow. The final
    // snapshot applies both seams before the frontend marks it finished.
    trim_context_overlap(prefix, if done { suffix } else { "" }, &cleaned, keep_break)
}

/// `text-completion-stats-<requestId>`: how one completion went, emitted once
/// before `complete_text` returns successfully (the plan's IPC contract). The
/// Ollama counts are absent when the socket was dropped before its final
/// record (sentence stop, time budget).
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct CompletionStats {
    endpoint: &'static str,
    model: String,
    /// `done` (the model finished), `line` (sentence stop), `budget` (time budget).
    stop: &'static str,
    first_token_ms: Option<u64>,
    total_ms: u64,
    reference_bytes: usize,
    references_dropped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_eval_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_eval_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eval_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eval_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    load_ms: Option<u64>,
}

impl CompletionStats {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn new(
        endpoint: &'static str,
        model: &str,
        stop: &'static str,
        first_token: Option<Duration>,
        total: Duration,
        reference_bytes: usize,
        references_dropped: bool,
        record: Option<&crate::services::text_completion::FinalRecord>,
    ) -> Self {
        let ms = |ns: Option<u64>| ns.map(|ns| ns / 1_000_000);
        Self {
            endpoint,
            model: model.to_string(),
            stop,
            first_token_ms: first_token.map(|d| d.as_millis() as u64),
            total_ms: total.as_millis() as u64,
            reference_bytes,
            references_dropped,
            prompt_eval_count: record.and_then(|r| r.prompt_eval_count),
            prompt_eval_ms: ms(record.and_then(|r| r.prompt_eval_duration)),
            eval_count: record.and_then(|r| r.eval_count),
            eval_ms: ms(record.and_then(|r| r.eval_duration)),
            load_ms: ms(record.and_then(|r| r.load_duration)),
        }
    }
}

/// What the editor shows for the answer so far, and whether the sentence stop
/// ended it (the stream is then dropped). `sentence` is the stop being on:
/// Sentence mode without an intent comment. Pure + tested.
pub(super) fn completion_snapshot(
    raw: &str,
    fim: bool,
    done: bool,
    prefix: &str,
    suffix: &str,
    sentence: bool,
    prose: bool,
) -> (String, bool) {
    let mut text = completion_preview(raw, fim, done, prefix, suffix, keeps_line_break(prefix, sentence));
    let stop = sentence.then(|| completion_stop(&text, prose, done)).flatten();
    if let Some(end) = stop {
        text.truncate(end);
    }
    (text, stop.is_some())
}

/// How long an automatic request may stream after its first token before it
/// settles for the complete lines it has (plan B6). Sentence mode reaches it
/// only for an intent comment, where its line stop is off.
fn completion_budget(mode: CompletionMode) -> Duration {
    match mode {
        CompletionMode::Sentence => Duration::from_millis(1500),
        CompletionMode::Block => Duration::from_secs(3),
        CompletionMode::Scope => Duration::from_secs(6),
    }
}

/// Where `text` ends after its complete lines: at its last line break (`\r`
/// included), when non-blank text comes before it. Pure.
fn complete_lines_end(text: &str) -> Option<usize> {
    let nl = text.rfind('\n')?;
    let end = if text[..nl].ends_with('\r') { nl - 1 } else { nl };
    (!text[..end].trim().is_empty()).then_some(end)
}

/// The time budget's verdict for an automatic request: where to cut `text`
/// once `since_first_token` passed the mode's budget and the text holds a
/// complete line, else `None` (keep streaming). Pure + tested.
pub(super) fn budget_cut(mode: CompletionMode, since_first_token: Duration, text: &str) -> Option<usize> {
    if since_first_token < completion_budget(mode) {
        return None;
    }
    complete_lines_end(text)
}

/// The final text of a request the time budget stopped: the complete lines
/// its last preview showed (the same snapshot of the same answer, cut at the
/// same place), and only then the seam against AFTER that a final chat text
/// gets. The other order trims a half-written echo of AFTER first and then
/// cuts one complete line more than the preview did. Pure + tested.
pub(super) fn budget_text(raw: &str, fim: bool, prefix: &str, suffix: &str, sentence: bool, prose: bool) -> String {
    let mut text = completion_snapshot(raw, fim, false, prefix, suffix, sentence, prose).0;
    if let Some(end) = complete_lines_end(&text) {
        text.truncate(end);
    }
    if fim {
        return text;
    }
    // The leading seam is already trimmed; an empty BEFORE leaves it alone.
    trim_context_overlap("", suffix, &text, false)
}

/// The endpoint one completion request may use, or why it may not run: the
/// policy block `complete_text` runs before any client exists. A local-models-
/// only project (`services::agent_privacy`) is completed by this machine's
/// models only: loopback host, a model the endpoint lists without a remote (an
/// Ollama cloud model answers on ollama.com). Every request then asks `gate`
/// (`pinned_dial`) whose listener the address is and which literal address to
/// dial, so source text never reaches a process squatting on the loopback
/// port: the HTTP client cannot be handed a stream judged after its connect
/// (gap 162), so it dials the literal whose listener was judged, and no
/// listener at all is refused. Answers the endpoint (the model queue's key)
/// and the address to dial. `refusal` and `gate` are parameters because a
/// unit test can make neither real one refuse on demand.
pub(super) fn completion_endpoint(
    settings: &crate::schema::Settings,
    locked: bool,
    project_id: Option<&str>,
    model: &str,
    refusal: &dyn Fn(&str, &str) -> Option<String>,
    gate: &dyn Fn(&str) -> Result<String, String>,
) -> Result<(String, String), String> {
    let local_only = locked
        || project_id
            .and_then(|id| settings.completion_project_policies.as_ref()?.get(id))
            .is_some_and(|policy| policy.local_only);
    let (host, allow_remote) = host_setting(settings);
    let addr = resolve_ollama_addr(host, !local_only && allow_remote)?;
    if locked {
        if let Some(refusal) = refusal(&addr, model) {
            return Err(refusal);
        }
    }
    let dial = gate(&addr)?;
    Ok((addr, dial))
}

pub(super) fn completion_body(
    prefix: &str,
    suffix: &str,
    model: &str,
    language: &str,
    mode: CompletionMode,
    context: &str,
    fim: bool,
) -> serde_json::Value {
    let intent = trailing_comment_intent(prefix, language).is_some();
    let cap = if intent {
        mode.num_predict().max(CompletionMode::Block.num_predict())
    } else {
        mode.num_predict()
    };
    // No penalties: code repeats identifiers and brackets by nature. The first
    // candidate is greedy (`top_k` 1); [`sample_candidate`] widens alternates.
    let mut body = serde_json::json!({
        "model": model, "stream": true, "think": false,
        "options": {
            "temperature": 0.1, "num_predict": cap, "top_k": 1,
            "repeat_penalty": 1.0, "presence_penalty": 0,
        }
    });
    if fim {
        body["prompt"] = prefix.into();
        body["suffix"] = suffix.into();
        if mode == CompletionMode::Sentence && !intent {
            body["options"]["stop"] = serde_json::json!(["\n"]);
        }
    } else {
        body["messages"] = serde_json::json!([
            { "role": "system", "content": COMPLETION_SYSTEM },
            { "role": "user", "content": completion_prompt(prefix, suffix, language, mode, context) }
        ]);
    }
    body
}

/// Alt+[ / Alt+] cycle through up to three candidates: each has its own seed,
/// and an alternate samples at temperature 0.5 with the model's own `top_k`
/// rather than the first candidate's greedy pick. Pure + tested.
pub(super) fn sample_candidate(body: &mut serde_json::Value, candidate: u32) {
    let candidate = candidate.min(2);
    body["options"]["seed"] = serde_json::json!(candidate + 1);
    if candidate > 0 {
        body["options"]["temperature"] = serde_json::json!(0.5);
        if let Some(options) = body["options"].as_object_mut() {
            options.remove("top_k");
        }
    }
}

/// Whether a request goes the FIM way first (plan, fixed decision 1): a model
/// with `insert` always does, prose included. On the chat prompt a small FIM
/// model (qwen2.5-coder 1.5b) answers a TeX abstract with the `\end{abstract}`
/// after the caret; through FIM it continues the sentence. Pure.
pub(super) fn uses_fim(insert: bool) -> bool {
    insert
}

/// What one attempt sends: the endpoint, the body, the bytes of references it
/// carries and whether this path drops references (a FIM model without a known
/// layout: true whether or not any were attached, so the editor can stop
/// sending them).
#[derive(Debug)]
pub(super) struct CompletionPlan {
    pub(super) endpoint: &'static str,
    pub(super) body: serde_json::Value,
    pub(super) reference_bytes: usize,
    pub(super) references_dropped: bool,
}

/// One attempt's request (plan B3). `fim` comes from [`uses_fim`], false for
/// the chat retry after a FIM refusal. On FIM an empty suffix is sent as
/// `"\n"`: the published templates take the FIM branch only for a non-empty
/// `.Suffix`. References ride along only for a family in [`FIM_LAYOUTS`],
/// through `raw: true` in its trained repository layout, which bypasses the
/// model's template; a reference whose name or text holds one of the family's
/// control tokens is left out, and caret text or a file name holding one
/// keeps the templated body without references. Pure + tested.
#[allow(clippy::too_many_arguments)]
pub(super) fn completion_plan(
    prefix: &str,
    suffix: &str,
    model: &str,
    language: &str,
    mode: CompletionMode,
    references: &[ContextFile],
    file_name: Option<&str>,
    fim: bool,
) -> CompletionPlan {
    if !fim {
        let carried = capped_references(references, |_| true);
        let context = build_context_block(references);
        return CompletionPlan {
            endpoint: "chat",
            body: completion_body(prefix, suffix, model, language, mode, &context, false),
            reference_bytes: carried.iter().map(|(_, body)| body.len()).sum(),
            references_dropped: false,
        };
    }
    let suffix = if suffix.is_empty() { "\n" } else { suffix };
    let mut body = completion_body(prefix, suffix, model, language, mode, "", true);
    let Some(layout) = fim_layout(model) else {
        return CompletionPlan { endpoint: "generate", body, reference_bytes: 0, references_dropped: true };
    };
    let file_name = file_name.map(str::trim).filter(|name| !name.is_empty()).unwrap_or("file");
    let carried = capped_references(references, |f| !layout.holds_token(&f.name) && !layout.holds_token(&f.content));
    let unsafe_text = [prefix, suffix, file_name].iter().any(|text| layout.holds_token(text))
        || file_name.contains(['\n', '\r']);
    if carried.is_empty() || unsafe_text {
        return CompletionPlan { endpoint: "generate", body, reference_bytes: 0, references_dropped: false };
    }
    let mut prompt = format!("{}project\n", layout.repo_name);
    for (name, content) in &carried {
        prompt.push_str(&format!("{}{name}\n{content}\n", layout.file_sep));
    }
    prompt.push_str(&format!(
        "{}{file_name}\n{}{prefix}{}{suffix}{}",
        layout.file_sep, layout.fim_prefix, layout.fim_suffix, layout.fim_middle
    ));
    let line_stop = body["options"].get("stop").is_some();
    let mut stops: Vec<&str> = layout.tokens().collect();
    if line_stop {
        stops.push("\n");
    }
    if let Some(fields) = body.as_object_mut() {
        fields.remove("suffix");
    }
    body["prompt"] = prompt.into();
    body["raw"] = true.into();
    body["options"]["stop"] = serde_json::json!(stops);
    CompletionPlan {
        endpoint: "generate",
        body,
        reference_bytes: carried.iter().map(|(_, content)| content.len()).sum(),
        references_dropped: false,
    }
}

/// A FIM refusal the chat retry may answer: Ollama's 400 for a model without
/// insert support, matched exactly rather than any text holding "400".
pub(super) fn fim_refused(error: &str) -> bool {
    error == "ollama HTTP 400" || error.contains("does not support insert")
}

pub(super) fn bounded_completion_prefix(prefix: &str) -> String {
    prefix[prefix.ceil_char_boundary(prefix.len().saturating_sub(16_384))..].to_string()
}
