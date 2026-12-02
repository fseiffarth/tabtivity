//! LaTeX viewing / compilation support.
//!
//! The compile affordance is surfaced in the file tree only when a TeX engine
//! is found on `PATH` — the frontend gates its menu items on `tex_capability`.
//! `compile_tex` runs the chosen engine in the source file's own directory so
//! the `.aux`/`.pdf`/log artefacts land beside the source, and prefers
//! `latexmk` (which drives bibtex + the needed reruns itself) when present.
//! Without `latexmk` it falls back to running the engine directly, slotting a
//! `bibtex` pass in between runs when the generated `.aux` shows citations.
//!
//! On pdflatex, both paths ride the cached-preamble fast path: the document's
//! preamble is dumped once into a `.fmt` (`mylatexformat`, the same trick the
//! hover preview uses) and every later compile loads the dump instead of
//! re-reading fifty packages — which is most of a large document's recompile
//! time. See the "Precompiled document preambles" section; any format failure
//! falls back to the plain compile, so the fast path can only be faster.

use std::fs;
use std::path::Path;

use base64::Engine as _;
use serde::Serialize;

/// Engines we know how to drive, in preference order. Each is a `pdf`-producing
/// LaTeX engine invoked the same way (`<engine> -interaction=nonstopmode …`).
const ENGINES: &[&str] = &["pdflatex", "lualatex", "xelatex"];

/// Which TeX tools are available locally. When `available` is false the
/// frontend hides the compile affordance entirely.
#[derive(Debug, Clone, Serialize, Default)]
pub struct TexCapability {
    /// True when at least one engine (or `latexmk`) is on `PATH`.
    pub available: bool,
    /// The subset of `ENGINES` found on `PATH`.
    pub engines: Vec<String>,
    /// Whether `bibtex` is on `PATH` (used for bibliography passes).
    pub bibtex: bool,
    /// Whether `latexmk` is on `PATH` (preferred build driver) and can run.
    pub latexmk: bool,
    /// A `latexmk` was found but cannot run: MiKTeX's, with no Perl on
    /// `PATH` (MiKTeX ships none). Builds then drive the engine directly and
    /// say why ([`MIKTEX_PERL_NOTE`]).
    #[serde(skip)]
    pub latexmk_needs_perl: bool,
}

/// What a build driven without latexmk because MiKTeX's needs Perl says.
const MIKTEX_PERL_NOTE: &str = "MiKTeX's latexmk needs Perl, which is not installed (MiKTeX ships none), so this was built by running the engine directly. Install Perl (Strawberry Perl, for one) to build with latexmk.";

/// Whether the `latexmk` found at `latexmk` is MiKTeX's on Windows with no
/// Perl to run it: MiKTeX's `latexmk.exe` is a launcher for the Perl script
/// and fails with "could not find the script engine 'perl'" without one.
/// TeX Live's runs on the Perl it bundles. Pure; `perl_on_path` is asked
/// only for MiKTeX's.
fn latexmk_needs_missing_perl(windows: bool, latexmk: Option<&Path>, perl_on_path: impl FnOnce() -> bool) -> bool {
    windows
        && latexmk.is_some_and(|p| p.to_string_lossy().to_ascii_lowercase().contains("miktex"))
        && !perl_on_path()
}

/// Outcome of a `compile_tex` run.
#[derive(Debug, Clone, Serialize)]
pub struct TexCompileResult {
    /// True when the build finished and a PDF exists on disk.
    pub success: bool,
    /// Absolute path to the produced PDF, when one was written.
    pub pdf_path: Option<String>,
    /// Human-readable description of the engine/driver used.
    pub engine: String,
    /// Tail of the combined stdout/stderr, for surfacing errors in the UI.
    pub log: String,
    /// True when the build log shows shell-escape (`\write18`) ran unrestricted
    /// or actually executed an external command. We never pass `-shell-escape`
    /// and always pass [`NO_SHELL_ESCAPE`], which outranks a system `texmf.cnf`;
    /// so this only trips when a (trust-gated) `latexmkrc` rewrote the engine
    /// command behind our back — surfaced as a warning in the UI.
    pub shell_escape: bool,
    /// `latexmk`'s own account of why it exited non-zero, when it did: the
    /// `Collected error summary` block and its `Latexmk: …` cause lines, with
    /// the boilerplate advisory dropped. Present whether or not the build is
    /// reported a success — a driver that failed while still producing a PDF
    /// (see `success`) is exactly the case this exists to explain.
    pub driver_note: Option<String>,
}

/// True if `bin` resolves on `PATH`. Uses the shared cross-platform probe so the
/// TeX toolchain is detected on Windows too (where `which` does not exist).
fn on_path(bin: &str) -> bool {
    crate::paths::binary_on_path(bin)
}

/// Probe `PATH` for the TeX toolchain. Cheap enough to call on demand.
pub fn detect_capability() -> TexCapability {
    let engines: Vec<String> = ENGINES
        .iter()
        .filter(|e| on_path(e))
        .map(|e| e.to_string())
        .collect();
    let found = on_path("latexmk");
    let latexmk_needs_perl = found
        && latexmk_needs_missing_perl(cfg!(windows), crate::paths::resolve_executable("latexmk").as_deref(), || on_path("perl"));
    let latexmk = found && !latexmk_needs_perl;
    TexCapability {
        available: latexmk || !engines.is_empty(),
        bibtex: on_path("bibtex"),
        latexmk,
        latexmk_needs_perl,
        engines,
    }
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn tex_capability() -> TexCapability {
    detect_capability()
}

// ---------------------------------------------------------------------------
// Engine auto-detection
// ---------------------------------------------------------------------------
//
// With no engine chosen, a build used to run pdflatex — and a document written
// for fontspec, luacode or xeCJK then failed on its first package ("fontspec
// requires either XeTeX or LuaTeX") until the reader found the engine menu. The
// document usually says what it needs: a magic comment names the engine
// outright, and a handful of packages and primitives exist under one engine
// only. Read those, and build under what they ask for.

/// What a document's source says about the engine it needs, strongest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EngineHint {
    /// Named outright: `% !TEX program = …` / `% !TeX TS-program = …` /
    /// `% arara: …` in the file's head.
    Named(&'static str),
    /// Runs under LuaTeX only (luacode, luatexja, `\directlua`, …).
    Lua,
    /// Runs under XeTeX only (xeCJK, xltxtra, bidi, mathspec, `\XeTeX…`).
    Xe,
    /// Needs a Unicode engine, either one (fontspec, unicode-math, polyglossia).
    Unicode,
}

/// Packages that load under XeTeX only. Compared case-insensitively.
const XE_ONLY_PACKAGES: &[&str] = &[
    "xecjk", "xltxtra", "xunicode", "xepersian", "xgreek", "xecyr", "xetexko",
    "xesearch", "xespotcolor", "xecolor", "xeindex", "bidi", "mathspec",
];
/// Packages that need a Unicode engine but run under either.
const UNICODE_PACKAGES: &[&str] = &[
    "fontspec", "unicode-math", "polyglossia", "realscripts", "fontsetup",
    "newcomputermodern",
];
/// Packages that load under LuaTeX only, besides every `lua…`/`ltj…` one.
const LUA_ONLY_PACKAGES: &[&str] = &["piton", "emoji", "pyluatex", "chickenize"];
/// Font commands only fontspec defines — a preamble that calls them got
/// fontspec from somewhere (a class, a package outside the document's folder).
const UNICODE_COMMANDS: &[&str] = &[
    "setmainfont", "setsansfont", "setmonofont", "newfontfamily", "setmathfont",
    "defaultfontfeatures", "setdefaultlanguage", "setmainlanguage",
];
/// Primitives and environments that exist under LuaTeX only.
const LUA_COMMANDS: &[&str] = &["directlua", "luaexec", "luadirect", "luaescapestring", "latelua"];

/// The engine a `% !TEX program = …`-style value names, if one we drive.
fn engine_named(value: &str) -> Option<&'static str> {
    let v = value.trim().to_ascii_lowercase();
    let v = v.split(|c: char| c.is_whitespace() || c == ':' || c == '{').next().unwrap_or("");
    match v {
        "lualatex" | "luatex" | "lualatexmk" | "lualatex-dev" => Some("lualatex"),
        "xelatex" | "xetex" | "xelatexmk" | "xelatex-dev" => Some("xelatex"),
        "pdflatex" | "pdftex" | "pdflatexmk" | "pdflatex-dev" | "latex" => Some("pdflatex"),
        _ => None,
    }
}

/// An engine named in the file's leading comments: `% !TEX program = X`,
/// `% !TeX TS-program = X` (TeXShop / TeXstudio / VS Code LaTeX Workshop) or an
/// `% arara: X` directive. Read from the same 20 head lines {@link magic_root}
/// reads, which is where every editor that writes these puts them.
fn magic_engine(source: &str) -> Option<&'static str> {
    for raw in source.lines().take(20) {
        let l = raw.trim_start();
        if !l.starts_with('%') {
            continue;
        }
        let body = l.trim_start_matches('%').trim();
        let lower = body.to_ascii_lowercase();
        let rest = lower
            .strip_prefix("!tex ts-program")
            .or_else(|| lower.strip_prefix("!tex program"));
        if let Some(rest) = rest {
            let rest = rest.trim_start();
            if let Some(v) = rest.strip_prefix('=').or_else(|| rest.strip_prefix(':')) {
                if let Some(e) = engine_named(v) {
                    return Some(e);
                }
            }
            continue;
        }
        if let Some(v) = lower.strip_prefix("arara:") {
            if let Some(e) = engine_named(v) {
                return Some(e);
            }
        }
    }
    None
}

/// `text` with every comment cut: from an unescaped `%` to the end of its line.
/// A commented-out `%\usepackage{fontspec}` asks for nothing.
fn strip_tex_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let bytes = line.as_bytes();
        let mut cut = bytes.len();
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                b'\\' => i += 2, // `\%` is a literal percent, `\\` a line break
                b'%' => {
                    cut = i;
                    break;
                }
                _ => i += 1,
            }
        }
        out.push_str(&line[..cut.min(line.len())]);
        out.push('\n');
    }
    out
}

/// The hint carried by one file's (comment-stripped) text: the packages it
/// loads, the class it is, and the engine-only commands it calls. The strongest
/// one found wins (Lua/Xe over Unicode); `None` for a document any engine runs.
fn engine_hint_in(text: &str) -> Option<EngineHint> {
    let mut lua = false;
    let mut xe = false;
    let mut unicode = false;
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            i += 1;
            continue;
        }
        let mut j = i + 1;
        while j < bytes.len() && (bytes[j] as char).is_ascii_alphabetic() {
            j += 1;
        }
        let cmd = &text[i + 1..j];
        match cmd {
            "usepackage" | "RequirePackage" | "documentclass" | "LoadClass" => {
                // The brace list, past an optional `[...]`.
                let mut k = j;
                while k < bytes.len() && (bytes[k] as char).is_ascii_whitespace() {
                    k += 1;
                }
                if k < bytes.len() && bytes[k] == b'[' {
                    k = text[k..].find(']').map_or(bytes.len(), |c| k + c + 1);
                    while k < bytes.len() && (bytes[k] as char).is_ascii_whitespace() {
                        k += 1;
                    }
                }
                if k < bytes.len() && bytes[k] == b'{' {
                    if let Some(close) = text[k + 1..].find('}') {
                        for name in text[k + 1..k + 1 + close].split(',') {
                            let name = name.trim().to_ascii_lowercase();
                            // `luatex85` is the exception: a shim classes load
                            // under every engine, a no-op off LuaTeX.
                            if (name.starts_with("lua") && name != "luatex85")
                                || name.starts_with("ltj")
                                || LUA_ONLY_PACKAGES.contains(&name.as_str())
                            {
                                lua = true;
                            } else if XE_ONLY_PACKAGES.contains(&name.as_str()) {
                                xe = true;
                            } else if UNICODE_PACKAGES.contains(&name.as_str()) {
                                unicode = true;
                            }
                        }
                        i = k + 1 + close + 1;
                        continue;
                    }
                }
            }
            "begin" if text[j..].starts_with("{luacode") => lua = true,
            // `\XeTeX` alone is metalogo's logo, harmless anywhere; a primitive
            // carries a suffix (`\XeTeXinputencoding`, `\XeTeXlinebreaklocale`).
            _ if cmd.len() > 5 && cmd.starts_with("XeTeX") => xe = true,
            _ if LUA_COMMANDS.contains(&cmd) => lua = true,
            _ if UNICODE_COMMANDS.contains(&cmd) => unicode = true,
            _ => {}
        }
        i = j.max(i + 1);
    }
    if lua {
        Some(EngineHint::Lua)
    } else if xe {
        Some(EngineHint::Xe)
    } else if unicode {
        Some(EngineHint::Unicode)
    } else {
        None
    }
}

/// What `source` (a document, or a hover preview's preamble) asks for, reading
/// the local files its preamble pulls in from `dir` too — a `\input{preamble}`
/// or a project `.sty` is where `fontspec` usually lives. Bounded: at most
/// {@link ENGINE_SCAN_MAX_FILES} files, each read up to its first MiB, so a
/// pathological project cannot turn a compile into a filesystem walk.
fn detect_engine_hint(source: &str, dir: &Path) -> Option<EngineHint> {
    const ENGINE_SCAN_MAX_FILES: usize = 32;
    const MAX_READ: usize = 1024 * 1024;
    if let Some(e) = magic_engine(source) {
        return Some(EngineHint::Named(e));
    }
    let mut best: Option<EngineHint> = None;
    let rank = |h: Option<EngineHint>| match h {
        Some(EngineHint::Lua) => 3,
        Some(EngineHint::Xe) => 2,
        Some(EngineHint::Unicode) => 1,
        _ => 0,
    };
    let mut seen = std::collections::HashSet::new();
    let mut queue: Vec<String> = vec![strip_tex_comments(source)];
    let mut read = 0;
    while let Some(text) = queue.pop() {
        let hint = engine_hint_in(&text);
        if rank(hint) > rank(best) {
            best = hint;
        }
        if rank(best) == 3 || read >= ENGINE_SCAN_MAX_FILES {
            break;
        }
        for name in preamble_local_dep_names(&text) {
            let p = dir.join(&name);
            if read >= ENGINE_SCAN_MAX_FILES || !seen.insert(p.clone()) || !p.is_file() {
                continue;
            }
            read += 1;
            let Ok(bytes) = fs::read(&p) else { continue };
            let bytes = &bytes[..bytes.len().min(MAX_READ)];
            queue.push(strip_tex_comments(&String::from_utf8_lossy(bytes)));
        }
    }
    best
}

/// The installed engine `hint` resolves to, or `None` to keep the default (no
/// hint, or the engine it asks for is not installed — a build under the wrong
/// one fails just as it would have, and says why in its log).
fn engine_for_hint(hint: Option<EngineHint>, installed: &[String]) -> Option<String> {
    let has = |e: &str| installed.iter().any(|g| g == e);
    let pick = |order: &[&str]| order.iter().find(|e| has(e)).map(|e| e.to_string());
    match hint? {
        EngineHint::Named(e) => pick(&[e]),
        EngineHint::Lua => pick(&["lualatex"]),
        EngineHint::Xe => pick(&["xelatex"]),
        // LuaLaTeX first: the LaTeX team's recommended Unicode engine, and the
        // one fontspec's own manual leads with.
        EngineHint::Unicode => pick(&["lualatex", "xelatex"]),
    }
}

/// The engine a build of `src` with no engine chosen runs: what the document
/// asks for when an installed engine serves it, else the first installed one
/// (the {@link ENGINES} order). `None` only with no engine on `PATH` at all.
fn auto_engine(src: &Path, installed: &[String]) -> Option<String> {
    let dir = src.parent().unwrap_or_else(|| Path::new("."));
    fs::read_to_string(src)
        .ok()
        .and_then(|text| engine_for_hint(detect_engine_hint(&text, dir), installed))
        .or_else(|| installed.first().cloned())
}

/// The engine "Auto" builds `path` with — the label on the viewer's engine menu.
/// `path` is the file Compile builds (the resolved root). `None` with no engine
/// installed. Reads only; never runs anything.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tex_auto_engine(path: String) -> Option<String> {
    app_core::rt::spawn_blocking(move || {
        let cap = detect_capability();
        auto_engine(Path::new(&path), &cap.engines)
    })
    .await
    .ok()
    .flatten()
}

struct RunOut {
    ok: bool,
    text: String,
}

/// How long a single TeX/bibtex invocation may run before it is killed.
///
/// `compile_tex` is a **synchronous** command, so a run that never returns holds
/// a Tauri worker thread for the rest of the session and the frontend has no way
/// to abort it — the deck editor and the TeX viewer both just sit on a spinner.
/// `-interaction=nonstopmode` already rules out the classic prompt-for-input
/// hang; what is left is a genuinely pathological document (a runaway macro, a
/// `\loop` with no exit), and for that a ceiling is the only defence. Ten minutes
/// is far beyond any healthy build, including a first run that is downloading
/// packages on MiKTeX.
const RUN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(600);

/// Run `bin args…` with `dir` as the working directory, capturing stdout+stderr.
/// Spawned via `command_no_window` so MiKTeX's console tools (engine, `bibtex`,
/// `latexmk`) don't flash a console window per invocation on Windows.
///
/// Killed after {@link RUN_TIMEOUT}. The output is read on a worker thread rather
/// than with `output()` so the wait can time out at all: `output()` blocks until
/// the pipes close, which a wedged child never does.
fn run_in<S: AsRef<std::ffi::OsStr>>(dir: &Path, bin: &str, args: &[S]) -> Result<RunOut, String> {
    run_in_within(dir, bin, args, RUN_TIMEOUT)
}

/// {@link run_in} with an explicit ceiling. Split out for the hover preview
/// (`tex_preview_snippet`), whose whole point is an answer while the pointer is
/// still resting on the snippet: a preview that takes ten minutes is not a
/// preview, and one wedged snippet must not tie up a worker thread for the rest
/// of the session while the reader has long since moved on.
fn run_in_within<S: AsRef<std::ffi::OsStr>>(
    dir: &Path,
    bin: &str,
    args: &[S],
    timeout: std::time::Duration,
) -> Result<RunOut, String> {
    run_in_within_env(dir, bin, args, timeout, &[])
}

/// {@link run_in_within} with extra environment variables. Exists for the
/// cached-preamble compile path, which points the engine's format search at the
/// document-format cache via `TEXFORMATS` rather than embedding an absolute
/// path in a command string latexmk would re-split on whitespace.
fn run_in_within_env<S: AsRef<std::ffi::OsStr>>(
    dir: &Path,
    bin: &str,
    args: &[S],
    timeout: std::time::Duration,
    envs: &[(String, String)],
) -> Result<RunOut, String> {
    let mut cmd = crate::paths::command_no_window(bin);
    cmd.args(args).current_dir(dir);
    run_tex(cmd, bin, timeout, envs)
}

/// [`run_in_within_env`] inside the fence of `scope` (`agent_fence::one_shot_command`):
/// the build reads and writes what an agent of that scope could, and nothing else.
/// Fails closed where there is no fence. Tabtivity's own variables never enter.
fn run_in_fence(scope: &str, dir: &Path, bin: &str, args: &[String], timeout: std::time::Duration) -> Result<RunOut, String> {
    let mut cmd = crate::services::agent_fence::one_shot_command(scope, bin, args, dir)?;
    for (key, _) in std::env::vars_os() {
        if key.to_str().is_some_and(crate::services::launch_prep::is_control_env) {
            cmd.env_remove(&key);
        }
    }
    for key in crate::services::root_mcp::LANE_TOKEN_ENVS.iter().chain(crate::services::git_hosting::GIT_TOKEN_ENVS.iter()) {
        cmd.env_remove(key);
    }
    cmd.env(crate::app_env!("AGENT_FENCE"), "1");
    run_tex(cmd, bin, timeout, &[])
}

/// Run a prepared TeX command under the environment every engine run gets.
fn run_tex(
    mut cmd: std::process::Command,
    bin: &str,
    timeout: std::time::Duration,
    envs: &[(String, String)],
) -> Result<RunOut, String> {
    // TeX hard-wraps its log at 79 columns, which breaks a path across two
    // lines and makes the `(file … )` nesting unreadable — and that nesting is
    // the ONLY thing that says which source a *warning* came from
    // (`-file-line-error` covers errors and nothing else). These three are the
    // engine's own knobs for that wrapping, and raising them is what lets
    // `parseTexWarnings` (#245) name a file at all in a multi-file document.
    // Harmless where they are not understood: an unknown TeX environment
    // variable is ignored.
    cmd.env("max_print_line", "1000")
        .env("error_line", "254")
        .env("half_error_line", "238")
        .env(OPENOUT_PARANOID.0, OPENOUT_PARANOID.1);
    for (k, v) in envs {
        cmd.env(k, v);
    }
    // Both pipes are drained on threads (a child that fills a pipe buffer would
    // deadlock the timeout on a healthy build with a lot of log output), the
    // wait is bounded, and a stuck build's whole subtree is stopped.
    // A stuck build keeps the log it wrote so far: it says where it stuck.
    use crate::services::git_bounded::{self, Opts};
    let opts = Opts { timeout: Some(timeout), no_precheck: true, keep_on_timeout: true, ..Opts::default() };
    match git_bounded::run(&mut cmd, opts) {
        Ok(ran) => {
            let out = ran.output;
            let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
            text.push_str(&String::from_utf8_lossy(&out.stderr));
            if ran.timed_out {
                text.push_str(&stuck_note(bin, timeout));
                return Ok(RunOut { ok: false, text });
            }
            if ran.cut {
                text.push_str(&format!(
                    "\n! {app} stopped {bin}: it wrote more than {} MiB of output.\n",
                    git_bounded::DEFAULT_STDOUT_CAP / (1024 * 1024),
                    app = crate::brand::DISPLAY
                ));
            }
            Ok(RunOut { ok: out.status.success() && !ran.cut, text })
        }
        Err(e) => Err(format!("run {bin}: {e}")),
    }
}

/// True when the `.aux` references a bibliography (so a `bibtex` pass is wanted).
fn aux_needs_bibtex(aux: &Path) -> bool {
    fs::read_to_string(aux)
        .map(|s| s.contains("\\citation") || s.contains("\\bibdata"))
        .unwrap_or(false)
}

/// Keep only the last `MAX` bytes of the build log (on a char boundary), so the
/// UI gets the tail where TeX errors actually appear without shipping megabytes.
fn tail(log: &str) -> String {
    const MAX: usize = 8000;
    if log.len() <= MAX {
        return log.to_string();
    }
    format!("…\n{}", &log[log.ceil_char_boundary(log.len() - MAX)..])
}

/// The latexmk flag that selects `engine`'s pdf mode.
fn latexmk_flag(engine: Option<&str>) -> &'static str {
    match engine {
        Some("lualatex") => "-pdflua",
        Some("xelatex") => "-pdfxe",
        _ => "-pdf", // pdflatex (latexmk default)
    }
}

/// SECURITY: reject any user-supplied extra flag that could turn on shell-escape
/// (`\write18`) — compiling untrusted `.tex` must never let document macros run
/// shell commands. We strip not just `-shell-escape`/`-enable-write18` but any
/// flag whose text mentions shell-escape / write18 (covers `-shell-escape`,
/// `--shell-escape`, `-enable-write18`, `-shell-restricted` toggles writing,
/// engine `-output-directory` variants are allowed separately). Guarded by
/// `compile_args_never_enable_shell_escape` / `filter_extra_flags_strips_shell_escape`.
fn flag_enables_shell_escape(arg: &str) -> bool {
    let a = arg.to_ascii_lowercase();
    // The two spellings that turn it *off* are the one exception.
    if matches!(a.trim_start_matches('-'), "no-shell-escape" | "disable-write18") {
        return false;
    }
    a.contains("shell-escape") || a.contains("shellescape") || a.contains("write18")
}

/// Passed on every engine run Tabtivity makes — builds (through latexmk, which
/// forwards it to the engine in `%O`, the cached-preamble override included),
/// format dumps and hover previews (#867). Without it the distribution's
/// `shell_escape` setting decides, and a `texmf.cnf` (or a `shell_escape=t`
/// in the environment) with it on would let a document's `\write18` run on
/// Build, or on merely hovering a formula. Nothing in Tabtivity turns shell-escape
/// on — [`filter_extra_flags`] drops every enabling flag — so there is no
/// trusted opt-in for this to yield to. Last before the file name, so it is the
/// engine's final word even after the user's extra flags.
const NO_SHELL_ESCAPE: &str = "-no-shell-escape";

/// kpathsea's paranoid output mode, set on every engine run Tabtivity makes
/// (builds, format dumps, previews; latexmk passes it on to the engine): no
/// `\openout` — nor, under LuaTeX, `io.open` for writing — to an absolute path
/// outside the output directory, a parent directory or a dot file. TeX Live's
/// own `texmf.cnf` default is the same `p`, but a `texmf.cnf` or environment
/// set to `a` used to let a document Build write anywhere the user can (gap 36:
/// checked on LuaHBTeX 1.22 / TeX Live 2025, where `openout_any=a` let a
/// Build's `io.open` and `\openout` write an absolute path and `../`, and `p`
/// refused both). The environment outranks `texmf.cnf`. Output still reaches
/// `-output-directory`, which the engine exports as `TEXMFOUTPUT`.
const OPENOUT_PARANOID: (&str, &str) = ("openout_any", "p");

/// Environment for a hover preview's engine runs (#867, gap 36), on top of
/// {@link OPENOUT_PARANOID}: the paranoid *input* mode as well. A preview runs
/// the document's preamble on hover, with the document's folder as its working
/// directory, so it may read below that folder (a preamble's `\input{macros}`)
/// and from the TeX trees by kpathsea search, but not an absolute path or a
/// `../`. `TEXMFOUTPUT` — the one absolute prefix paranoid mode admits — is
/// pinned to the preview's own `scratch` directory rather than left to whatever
/// the user's environment holds. LuaTeX cannot
/// run in this mode (luaotfload's font cache is an absolute path), which is
/// one reason a preview never runs LuaTeX ({@link preview_engine}).
fn preview_env(scratch: &Path) -> Vec<(String, String)> {
    vec![
        (OPENOUT_PARANOID.0.to_string(), OPENOUT_PARANOID.1.to_string()),
        ("openin_any".to_string(), "p".to_string()),
        ("TEXMFOUTPUT".to_string(), scratch.to_string_lossy().into_owned()),
    ]
}

/// How a hover preview runs: the engine, and whether the document's preamble
/// takes part.
#[derive(Debug, Clone, PartialEq, Eq)]
enum PreviewPlan {
    /// The snippet under the document's preamble.
    Preamble(String),
    /// The preamble needs LuaTeX: the body alone in the fallback document
    /// ({@link fallback_preview_document}), the preamble never run.
    BodyOnly(String),
}

/// The engine a hover preview runs, or why there is none. Never LuaTeX (gap
/// 36): hovering a formula must not hand a document's preamble Lua's `io`
/// library — LuaTeX keeps reads open whatever `openin_any` says, and an
/// unpatched TeX Live < 2023 runs commands from Lua (CVE-2023-32700). A
/// preamble that asks for LuaTeX (a magic comment, `luacode`, `\directlua`, …)
/// previews the body alone under pdfLaTeX (else another non-Lua engine), as a
/// preamble that fails does; otherwise an explicit engine choice of LuaLaTeX,
/// or a fontspec preamble that would pick it, falls to XeLaTeX where
/// installed, else to the first other engine. A Build still runs the engine
/// the document asks for. `hint` is asked only when the requested engine
/// cannot serve, so a hover reads the preamble's files no more often than
/// before.
fn preview_engine(
    requested: Option<String>,
    hint: impl FnOnce() -> Option<EngineHint>,
    installed: &[String],
) -> Result<PreviewPlan, String> {
    let usable: Vec<String> = installed.iter().filter(|e| *e != "lualatex").cloned().collect();
    if let Some(e) = requested.filter(|e| usable.contains(e)) {
        return Ok(PreviewPlan::Preamble(e));
    }
    let none_usable = || {
        if installed.is_empty() {
            "no TeX engine found on PATH".to_string()
        } else {
            PREVIEW_NO_LUATEX.to_string()
        }
    };
    let hint = hint();
    if matches!(hint, Some(EngineHint::Lua) | Some(EngineHint::Named("lualatex"))) {
        let body_engine = usable.iter().find(|e| *e == "pdflatex").or_else(|| usable.first());
        return body_engine.cloned().map(PreviewPlan::BodyOnly).ok_or_else(none_usable);
    }
    engine_for_hint(hint, &usable)
        .or_else(|| usable.first().cloned())
        .map(PreviewPlan::Preamble)
        .ok_or_else(none_usable)
}

/// What a hover says when only LuaLaTeX is installed ({@link preview_engine}).
const PREVIEW_NO_LUATEX: &str = "no hover preview for a LuaLaTeX preamble";

/// How a preview names its wrapper `.tex` (which lives in the scratch dir) on
/// the engine's command line: by file name alone. The engine looks for a
/// relative input in `-output-directory` first, so it opens the scratch copy
/// even with a same-named file in the document's folder. An absolute path would
/// be refused under `openin_any=p` wherever the scratch dir sits below a dot
/// directory — `~/.local/share/…` on Linux — since kpathsea's paranoid mode
/// refuses every dot component, `TEXMFOUTPUT` or not.
fn preview_main_file(tex: &Path) -> String {
    tex.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| tex.to_string_lossy().into_owned())
}

/// Filter user-supplied extra flags down to ones that can NEVER enable
/// shell-escape. Anything mentioning shell-escape / write18 is dropped silently.
fn filter_extra_flags(extra: &[String]) -> Vec<String> {
    extra
        .iter()
        .filter(|f| !flag_enables_shell_escape(f))
        .cloned()
        .collect()
}

/// Arguments for a `latexmk` build of `file_name` with `engine`. This is the
/// single source of truth for the latexmk invocation, and it deliberately omits
/// any shell-escape flag — compiling untrusted `.tex` must never let document
/// macros run shell commands (guarded by `compile_args_never_enable_shell_escape`).
///
/// `out_dir`, when set, becomes latexmk's `-outdir=<dir>` so artefacts (incl. the
/// PDF) land there. `extra` carries already-filtered user flags (#54).
///
/// `fmt_key`, when set, is a cached-preamble format name from
/// {@link ensure_doc_fmt}: the engine command is overridden to load that dump
/// (`-pdflatex=pdflatex -fmt=<key> %O %S`), which is what skips re-reading the
/// whole preamble on every recompile. The key is a fixed `doc-…` charset — never
/// a path — because latexmk re-splits this string on whitespace before running
/// it; the *directory* the key resolves in travels separately, via `TEXFORMATS`
/// ({@link texformats_search_path}). Placed before `extra`, so a user-supplied
/// `-pdflatex=` still wins (latexmk: last one counts).
fn latexmk_args(
    engine: Option<&str>,
    file_name: &str,
    out_dir: Option<&str>,
    extra: &[String],
    fmt_key: Option<&str>,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        latexmk_flag(engine).to_string(),
        "-interaction=nonstopmode".to_string(),
        // Always emit SyncTeX data so the viewer can map between PDF positions
        // and source lines (forward/reverse search). Harmless when unused.
        "-synctex=1".to_string(),
        // Print errors as `file:line: message` so the viewer can parse error
        // locations and offer jump-to-error (vs. the default `l.NNN` form whose
        // file has to be inferred from log parenthesis nesting). latexmk passes
        // this through to the engine.
        "-file-line-error".to_string(),
    ];
    if let Some(key) = fmt_key {
        args.push(format!("-pdflatex=pdflatex -fmt={key} %O %S"));
    }
    if let Some(dir) = out_dir {
        args.push(format!("-outdir={dir}"));
    }
    args.extend_from_slice(extra);
    args.push(NO_SHELL_ESCAPE.to_string());
    args.push(file_name.to_string());
    args
}

/// Arguments for driving a TeX engine directly on `file_name` (the no-latexmk
/// path). Same shell-escape invariant as `latexmk_args`. `out_dir` maps to the
/// engine's `-output-directory=<dir>`; `extra` carries filtered user flags.
fn engine_args(file_name: &str, out_dir: Option<&str>, extra: &[String]) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-interaction=nonstopmode".to_string(),
        "-halt-on-error".to_string(),
        // Emit SyncTeX data for forward/reverse search (see latexmk_args).
        "-synctex=1".to_string(),
        // `file:line: message` error format for jump-to-error (see latexmk_args).
        "-file-line-error".to_string(),
    ];
    if let Some(dir) = out_dir {
        args.push(format!("-output-directory={dir}"));
    }
    args.extend_from_slice(extra);
    args.push(NO_SHELL_ESCAPE.to_string());
    args.push(file_name.to_string());
    args
}

/// Scan a build log for evidence that shell-escape (`\write18`) was active in an
/// *unrestricted* way: either explicitly enabled (not the safe "restricted"
/// default that only allows a fixed whitelist) or an external command actually
/// executed. Used to warn when a system config enabled it despite our args.
fn log_shows_shell_escape(log: &str) -> bool {
    log.lines().any(|line| {
        let l = line.to_ascii_lowercase();
        (l.contains("write18 enabled") && !l.contains("restricted"))
            || (l.contains("runsystem(") && l.contains("executed"))
    })
}

// ── latexmk exited non-zero: the document's fault, or the driver's? ──────────
//
// `latexmk` returns a non-zero status for a whole class of things that are not
// errors *in the document*: an unresolved reference with `$warnings_as_errors`
// set in a `latexmkrc`, `$max_repeat` reached, a `bibtex`/`biber` rule that
// failed, a missing `.bib`. In every one of those the engine still typeset the
// document and wrote a PDF — but Tabtivity used to report the build as failed,
// withhold the fresh PDF, and (with no `file:line:` error to quote) title the
// card with latexmk's trailing advisory, "Use the -f option to force complete
// processing…". A configuration complaint shown as a compilation error.
//
// The discriminator is the log, not the exit code: TeX announces its own errors
// as `!` lines and — under the `-file-line-error` Tabtivity always passes — as
// `file:line: message`. Neither appears when only the driver is unhappy.

/// True when the log carries an error the *engine* raised: a `-file-line-error`
/// location line, or TeX's own `!` marker (`! Undefined control sequence`,
/// `! LaTeX Error: …`, `! Emergency stop`). Driver-level latexmk complaints have
/// neither, which is what lets a build be forgiven its exit status.
fn log_has_tex_error(log: &str) -> bool {
    log.lines().any(|raw| {
        let line = raw.trim_end();
        if line.starts_with("! ") || line == "!" {
            return true;
        }
        // `file:line: message` — the file part is non-greedy so the first
        // `:<digits>: ` wins, mirroring the frontend's `FILE_LINE_ERROR`.
        let mut rest = line;
        while let Some(colon) = rest.find(':') {
            let after = &rest[colon + 1..];
            let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !digits.is_empty() && after[digits.len()..].starts_with(": ") && colon > 0 {
                return true;
            }
            rest = after;
        }
        false
    })
}

/// latexmk lines that say what it is *doing*, not what went wrong. Quoting one
/// of these as the reason a build failed is the bug this list exists to avoid.
const LATEXMK_NOISE: &[&str] = &[
    "This is Latexmk",
    "Use the -f option",
    "Nothing to do",
    "All targets",
    "Examining",
    "Run number",
    "applying rule",
    "Changing directory",
    "Undoing directory change",
    "Log file says",
    "Found input file",
    "Found bibliography file",
    "Calling",
    "Getting log file",
    "Rules after",
    "Doing checks",
    "Not bothering",
    "Non-existent destination",
    "Summary of warnings",
];

/// Extract latexmk's own explanation of a non-zero exit: the indented
/// `Collected error summary` block plus any `Latexmk: …` line that names a
/// cause. Returns `None` when latexmk said nothing beyond its progress chatter.
fn latexmk_summary(log: &str) -> Option<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |msg: &str| {
        let msg = msg.trim();
        if !msg.is_empty() && !out.iter().any(|s| s == msg) {
            out.push(msg.to_string());
        }
    };
    let mut in_collected = false;
    for raw in log.lines() {
        let line = raw.trim_end();
        let text = line.trim_start();
        if text.starts_with("Collected error summary") {
            in_collected = true;
            continue;
        }
        if in_collected {
            // The block is indented; the first unindented line closes it.
            if line.starts_with(' ') || line.starts_with('\t') {
                // "Refer to 'main.log' for details" points at a file the user
                // already has in the log panel below.
                if !text.starts_with("Refer to ") {
                    push(text);
                }
                continue;
            }
            in_collected = false;
        }
        if let Some(rest) = text.strip_prefix("Latexmk: ") {
            if !LATEXMK_NOISE.iter().any(|n| rest.starts_with(n)) {
                push(rest);
            }
        }
    }
    if out.is_empty() {
        return None;
    }
    // Four lines is the whole of a normal summary; more than that is the log,
    // and the log has its own panel.
    out.truncate(4);
    Some(out.join("; "))
}

/// The log line for a build stopped at its ceiling ({@link RUN_TIMEOUT}), local
/// or on the host.
fn stuck_note(bin: &str, timeout: std::time::Duration) -> String {
    format!(
        "\n! {app} stopped {bin} after {} seconds — the build appears to be stuck.\n",
        timeout.as_secs(),
        app = crate::brand::DISPLAY
    )
}

/// Modification time of the PDF, or `None` when it does not exist. Compared
/// across a run to tell a PDF this build wrote from one left by an earlier one:
/// forgiving a non-zero exit status is only safe when the output is actually new.
fn pdf_stamp(pdf: &Path) -> Option<std::time::SystemTime> {
    fs::metadata(pdf).ok().and_then(|m| m.modified().ok())
}

/// Whether the PDF is there and is not the one `before` ({@link pdf_stamp}, taken
/// ahead of the build) saw: this run wrote it.
fn pdf_is_fresh(pdf: &Path, before: Option<std::time::SystemTime>) -> bool {
    let now = pdf_stamp(pdf);
    now.is_some() && now != before
}

/// Whether a build counts as a success, for both the latexmk and the direct
/// path. `run_ok` is the *last* build command's exit status.
///
/// A clean exit is judged by the PDF alone, and deliberately does not ask
/// whether it is new: an up-to-date no-op writes nothing and is still a success
/// (the UI names it separately, `compileWasNoop`).
///
/// A non-zero exit is forgiven only when this run wrote a PDF *and* the engine
/// raised no error of its own — the driver objecting to something around the
/// document (warnings as errors, a bibliography rule, an unresolved reference)
/// rather than the document failing to typeset. Both halves matter: without the
/// freshness check an earlier build's PDF would be passed off as this one's.
fn build_succeeded(run_ok: bool, pdf_exists: bool, pdf_fresh: bool, doc_errors: bool) -> bool {
    if run_ok {
        pdf_exists
    } else {
        pdf_fresh && !doc_errors
    }
}

// ── Precompiled document preambles (full compiles) ───────────────────────────
//
// The hover preview's biggest win — dumping the preamble into a `.fmt` via
// `mylatexformat` and loading the dump instead of re-reading fifty packages —
// applied to the *full* compile. On a large document nearly all of a routine
// recompile's engine time is the preamble: the body's pages typeset in a
// fraction of it, and latexmk's dependency machinery cannot help because the
// engine re-loads every package on every pass regardless. With the dump, a
// body edit costs (roughly) only the body's own typesetting.
//
// Same constraints as the preview cache, for the same measured reasons:
// pdflatex only (`mylatexformat` is documented-unreliable under LuaTeX/XeTeX
// font loading — a cached build with the wrong fonts is worse than a slow
// one), an age bound because the dump freezes whatever the preamble's inputs
// held at build time, and a `.bad` marker so a preamble that *cannot* be
// dumped (packages doing real work at `\begin{document}` exist) costs one
// failed attempt per age window, not one per compile.
//
// What the preview cannot get wrong but a full build can — the preamble's own
// local files changing under the dump — is keyed for: {@link doc_fmt_key}
// content-hashes every `\input`/`\usepackage`/`\documentclass` target that
// resolves to a file in the document's folder, so editing `macros.tex` or a
// local `.sty` mints a new key and rebuilds the dump. (TeX-tree packages are
// not hashed; those change on a distribution upgrade, which the age bound and
// the "made by different version" retry already cover.)
//
// Every failure degrades to today's plain compile: a format that will not
// build is marked `.bad` and skipped, a format that will not *load* is
// discarded and the run repeated without it (see the retry in
// `compile_tex_blocking`), so the fast path can never make a document fail
// that would have built before.

/// Where the full-compile preamble formats live: `<state_dir>/tex-fmt`.
/// Separate from the preview cache — different producers, one sweep rule.
fn doc_fmt_root() -> std::path::PathBuf {
    crate::storage::state_dir().join("tex-fmt")
}

/// How long one preamble dump may take. Longer than the preview's ceiling —
/// nobody is holding a pointer still, and a TikZ-heavy preamble can genuinely
/// take a minute — but far under {@link RUN_TIMEOUT}: a dump slower than this
/// would eat the very time it exists to save.
const DOC_FMT_BUILD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// Everything before `\begin{document}`, or `None` for a file that has no body
/// marker at all (a fragment — nothing to split, nothing to dump) or whose
/// preamble is implausibly huge (a generated file; hashing it per compile would
/// cost more than the dump saves).
fn doc_preamble_head(text: &str) -> Option<&str> {
    const MAX_HEAD: usize = 1024 * 1024;
    let i = text.find("\\begin{document}")?;
    if i > MAX_HEAD {
        return None;
    }
    Some(&text[..i])
}

/// Candidate *local* files the preamble reads, as names relative to the
/// document's folder: `\input{macros}` → `macros.tex`, `\usepackage{a,b}` →
/// `a.sty`+`b.sty`, `\documentclass{x}` → `x.cls`. Pure — the caller decides
/// which of them actually exist beside the document; a name that resolves only
/// in the TeX tree simply won't. Bounded, so a pathological preamble cannot
/// turn key derivation into a filesystem scan.
fn preamble_local_dep_names(head: &str) -> Vec<String> {
    const MAX_DEPS: usize = 64;
    let mut out: Vec<String> = Vec::new();
    let bytes = head.as_bytes();
    let mut i = 0;
    while i < bytes.len() && out.len() < MAX_DEPS {
        if bytes[i] != b'\\' {
            i += 1;
            continue;
        }
        let mut j = i + 1;
        while j < bytes.len() && (bytes[j] as char).is_ascii_alphabetic() {
            j += 1;
        }
        let cmd = &head[i + 1..j];
        let ext = match cmd {
            "input" => Some("tex"),
            "usepackage" | "RequirePackage" => Some("sty"),
            "documentclass" | "LoadClass" => Some("cls"),
            _ => None,
        };
        let Some(ext) = ext else {
            i = j.max(i + 1);
            continue;
        };
        // Skip an optional `[...]` argument between the command and its brace.
        let mut k = j;
        while k < bytes.len() && (bytes[k] as char).is_ascii_whitespace() {
            k += 1;
        }
        if k < bytes.len() && bytes[k] == b'[' {
            match head[k..].find(']') {
                Some(close) => k += close + 1,
                None => {
                    i = j.max(i + 1);
                    continue;
                }
            }
        }
        if k < bytes.len() && bytes[k] == b'{' {
            if let Some(close) = head[k + 1..].find('}') {
                for arg in head[k + 1..k + 1 + close].split(',') {
                    let arg = arg.trim();
                    if arg.is_empty() || out.len() >= MAX_DEPS {
                        continue;
                    }
                    if Path::new(arg).extension().is_some() {
                        out.push(arg.to_string());
                    } else {
                        out.push(format!("{arg}.{ext}"));
                    }
                }
                i = k + 1 + close + 1;
                continue;
            }
        }
        i = j.max(i + 1);
    }
    out
}

/// The cache key (and jobname, and file stem) for one document's preamble
/// format: engine + the preamble text + the content of every preamble
/// dependency that resolves to a file in `dir`. The local-dep hashing is what
/// the preview key doesn't need and a full build does: the dump freezes
/// `\input{macros}` / a local `.sty` at build time, and a *build* rendered
/// against stale macros is a wrong PDF, not a wrong hover card.
fn doc_fmt_key(engine: &str, head: &str, dir: &Path) -> String {
    let mut h = fnv64(head);
    for name in preamble_local_dep_names(head) {
        let p = dir.join(&name);
        // `is_file` first: a name like `article.sty` that only resolves in the
        // TeX tree simply isn't here, and that absence must not be an error.
        if p.is_file() {
            if let Ok(bytes) = fs::read(&p) {
                h = h.rotate_left(7) ^ fnv64(&name);
                h = h.rotate_left(7) ^ fnv64_bytes(&bytes);
            }
        }
    }
    format!("doc-{engine}-{h:016x}-{}", head.len())
}

/// The `TEXFORMATS` value pointing the engine's format search at the document
/// cache. The trailing separator is load-bearing: an empty element in a
/// kpathsea path means "insert the compile-time default here", so the engine
/// still finds everything it normally would.
fn texformats_search_path() -> String {
    let sep = if cfg!(windows) { ';' } else { ':' };
    format!("{}{sep}", doc_fmt_root().display())
}

/// The precompiled format for this document's preamble, building it if need be
/// — or `None`, in which case the caller compiles the old way and loses nothing
/// but the speedup. Returns the *key* (resolved via `TEXFORMATS` /
/// {@link doc_fmt_root}), not a path — see {@link latexmk_args} for why.
///
/// The dump is `mylatexformat` driven over the **document itself** (its
/// documented usage: everything up to `\begin{document}` is frozen, and later
/// `-fmt` runs of the same file skip that whole stretch). Run exactly like a
/// compile — the document's dir as cwd so relative `\input`s resolve — with
/// artefacts to a scratch dir and the finished format renamed into the cache,
/// so a compile racing this one never sees a half-written file.
fn ensure_doc_fmt(dir: &Path, src: &Path, head: &str) -> Option<String> {
    if !mylatexformat_available(dir) {
        return None;
    }
    let root = doc_fmt_root();
    let key = doc_fmt_key("pdflatex", head, dir);
    let fmt = root.join(format!("{key}.fmt"));
    // Freshness checked at reuse, not only by the sweep — the sweep runs on
    // cache misses, so a format reused continuously would otherwise never age
    // out ({@link ensure_preview_fmt} has the same rule for the same reason).
    if let Ok(meta) = fmt.metadata() {
        let fresh = meta
            .modified()
            .ok()
            .and_then(|m| std::time::SystemTime::now().duration_since(m).ok())
            .map(|age| age <= PREVIEW_FMT_MAX_AGE)
            .unwrap_or(true);
        if fresh {
            return Some(key);
        }
        let _ = fs::remove_file(&fmt);
    }
    if root.join(format!("{key}.bad")).is_file() {
        return None;
    }
    fs::create_dir_all(&root).ok()?;
    sweep_preview_fmts(&root, std::time::SystemTime::now());

    let scratch = make_preview_scratch().ok()?;
    // SECURITY: a fixed argument list — no user flags reach a format build, so
    // it can no more enable shell-escape than the compile itself can.
    let args = vec![
        "-ini".to_string(),
        "-interaction=nonstopmode".to_string(),
        NO_SHELL_ESCAPE.to_string(),
        format!("-output-directory={}", scratch.display()),
        format!("-jobname={key}"),
        "&pdflatex".to_string(),
        "mylatexformat.ltx".to_string(),
        src.to_string_lossy().into_owned(),
    ];
    // A spawn failure is the machine's problem, not this preamble's: no marker.
    let built = match run_in_within(dir, "pdflatex", &args, DOC_FMT_BUILD_TIMEOUT) {
        Ok(b) => b,
        Err(_) => {
            let _ = fs::remove_dir_all(&scratch);
            return None;
        }
    };
    let out_fmt = scratch.join(format!("{key}.fmt"));
    let ok = built.ok && out_fmt.is_file() && fs::rename(&out_fmt, &fmt).is_ok();
    let _ = fs::remove_dir_all(&scratch);
    if ok {
        Some(key)
    } else {
        let _ = fs::write(root.join(format!("{key}.bad")), b"");
        None
    }
}

/// Did this compile die on the *format* — dead dump, engine upgraded under it,
/// or the format not found at all — rather than on the document? Decides
/// whether a failed fmt run is retried without the format. The not-found shape
/// is the one the preview can never hit (it passes a path; the full compile
/// resolves a key through `TEXFORMATS`, which an engine is free to ignore).
fn compile_log_is_format_error(log: &str) -> bool {
    preview_log_is_format_error(log) || log.contains("find the format file")
}

/// Drop a format the engine rejected. A dump that would not *load* ("made by
/// different version", corruption) is only deleted — a rebuild fixes those. A
/// format the engine could not *find* is a search-path problem a rebuild
/// cannot fix (an engine that ignores `TEXFORMATS`), so it also gets the
/// `.bad` marker: the next compiles inside the age window go straight to the
/// plain path instead of paying a doomed run each.
fn discard_doc_fmt(key: &str, log: &str) {
    let root = doc_fmt_root();
    let _ = fs::remove_file(root.join(format!("{key}.fmt")));
    if log.contains("find the format file") {
        let _ = fs::write(root.join(format!("{key}.bad")), b"");
    }
}

/// Compile a `.tex`.
///
/// **`async` and off the UI thread, deliberately.** A *synchronous* Tauri command
/// runs on the main thread (see the note at `commands/credentials.rs`), so this
/// used to freeze the entire window for the duration of `latexmk` — which the
/// {@link RUN_TIMEOUT} above bounds at ten minutes. Every deck TeX-figure add,
/// every Recompile and every starter-deck generation paid that (TODO V #105).
/// `spawn_blocking` keeps the body's blocking process I/O legal on the async
/// runtime while the webview stays live.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn compile_tex(
    path: String,
    engine: Option<String>,
    out_dir: Option<String>,
    extra_flags: Option<Vec<String>>,
    // The deck's TeX figures (threat recheck gap 23, D3): the source's own
    // folder must not be a link (`own_folder_unlinked`).
    own_folder_unlinked: Option<bool>,
) -> Result<TexCompileResult, String> {
    app_core::rt::try_blocking("compile", move || {
        if own_folder_unlinked.unwrap_or(false) {
            own_folder_unlinked_check(Path::new(&path))?;
        }
        compile_tex_blocking(path, engine, out_dir, extra_flags, None)
    })
    .await
}

/// A build nobody pressed a button for: Mark up found sources newer than the
/// PDF, and an agent may have written them (gap 124). The whole run is inside
/// `scope`'s fence, so the document reads what that scope's agents read, and no
/// `latexmkrc` runs on the host. Refused where there is no fence, where the
/// source lies outside the scope's folders, or without latexmk; the Rebuild
/// button then asks for [`compile_tex`].
///
/// A command of its own, not a flag on `compile_tex`: a backend that predates
/// it refuses the call, where it would have ignored the flag and built unfenced.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn compile_tex_fenced(
    scope: String,
    path: String,
    engine: Option<String>,
    out_dir: Option<String>,
    extra_flags: Option<Vec<String>>,
) -> Result<TexCompileResult, String> {
    app_core::rt::try_blocking("compile", move || compile_tex_blocking(path, engine, out_dir, extra_flags, Some(&scope))).await
}

/// Whether `src` (canonical) lies in a folder the fence of `scope` binds.
fn in_fence_roots(src: &Path, roots: Option<Vec<std::path::PathBuf>>) -> bool {
    roots.is_some_and(|roots| roots.iter().any(|r| canonical(r).is_ok_and(|r| src.starts_with(r))))
}

/// Compile a remote project's `.tex` on its host: `path` is the HOST path (a
/// file read from the Remote side, or any file of a host-pinned project), which
/// `compile_tex` cannot open here. Runs latexmk there over the pooled
/// ControlMaster and waits for it, like a local build (`tex/host.rs` has the
/// script); no tab opens. The PDF is reported by its host path. A project's
/// `latexmkrc` runs on the host as the login, where its agents already run —
/// nothing of the project runs on this machine. Pressed by a person, so the
/// dial is user-initiated; the frontend asks first on an HPC-tagged host.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn compile_tex_host(
    project_id: String,
    path: String,
    engine: Option<String>,
) -> Result<TexCompileResult, String> {
    app_core::rt::try_blocking("compile", move || {
        let target = crate::services::remote::remote_target_for(&project_id)
            .ok_or_else(|| "not a remote project: its files build on this machine".to_string())?;
        let root = target.spec.remote_path.clone();
        let tex = host::host_tex(&root, &path)?;
        let script = host::host_build_script(&root, &tex, engine.as_deref());
        let _dial = crate::services::ssh_common::user_dial(&target.spec.user, &target.spec.host, target.spec.port);
        // The host's own `timeout` stops the build at the ceiling; this one only
        // frees the worker if the connection itself stalls.
        let out = crate::services::ssh_exec::run_remote_script_within(
            &target.spec,
            &script,
            RUN_TIMEOUT + std::time::Duration::from_secs(60),
        )?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        host::read_host_build(&tex, engine.as_deref(), &stdout, &stderr).ok_or_else(|| {
            let why = stderr.trim();
            if why.is_empty() {
                "the build on the host did not finish".to_string()
            } else {
                format!("the build on the host did not run: {why}")
            }
        })
    })
    .await
}

/// A deck figure's `.tex` may be compiled only when neither it nor its own
/// folder is a link (and its name has no `~`, a Windows 8.3 alias): a
/// figure folder pointed at a box sibling would compile, and write the PDF,
/// aux and log files, there. The compile itself then runs by path, so a
/// swap in the moment between this check and the engine's first open is a
/// residual; the PNG the deck writes afterwards goes through
/// `fs::Confined::WriteOwnFolder`, which holds handles.
fn own_folder_unlinked_check(path: &Path) -> Result<(), String> {
    let link = || format!("'{}' or its folder is a link; the figure was not compiled", path.display());
    if path.file_name().is_some_and(|n| n.to_string_lossy().contains('~')) {
        return Err(format!("'{}' has a `~` in its name; the figure was not compiled", path.display()));
    }
    let folder = path.parent().ok_or_else(link)?;
    let plain = |p: &Path, dir: bool| {
        fs::symlink_metadata(p).is_ok_and(|m| !m.file_type().is_symlink() && if dir { m.is_dir() } else { m.is_file() })
    };
    if !plain(path, false) || !plain(folder, true) {
        return Err(link());
    }
    // A Windows link-type reparse point (junction) reads as a folder above.
    let grand = folder.parent().ok_or_else(link)?;
    let (Ok(real), Ok(real_grand)) = (folder.canonicalize(), grand.canonicalize()) else {
        return Err(link());
    };
    let same_name = match (folder.file_name(), real.file_name()) {
        (Some(a), Some(b)) if cfg!(windows) => a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()),
        (Some(a), Some(b)) => a == b,
        _ => false,
    };
    if same_name && real.parent() == Some(real_grand.as_path()) {
        Ok(())
    } else {
        Err(link())
    }
}

/// `fs::canonicalize` without Windows' verbatim `\\?\` prefix
/// (`paths::without_verbatim_prefix`): every canonical path here becomes
/// latexmk's cwd and `-outdir`, a format build's paths, the include and root
/// lists and the `pdf_path` the UI opens, and none of those expects the
/// verbatim spelling (2442i). The only canonicalising in this module; a path
/// only the verbatim form can name keeps it.
fn canonical(path: impl AsRef<Path>) -> std::io::Result<std::path::PathBuf> {
    fs::canonicalize(path).map(crate::paths::without_verbatim_prefix)
}

fn compile_tex_blocking(
    path: String,
    engine: Option<String>,
    out_dir: Option<String>,
    extra_flags: Option<Vec<String>>,
    // The scope whose fence the build runs in ([`compile_tex_fenced`]).
    fence: Option<&str>,
) -> Result<TexCompileResult, String> {
    let src = canonical(&path).map_err(|e| format!("canonicalize {path}: {e}"))?;
    if !src.extension().is_some_and(|e| e.eq_ignore_ascii_case("tex")) {
        return Err(format!("not a .tex file: {}", src.display()));
    }
    let dir = src
        .parent()
        .ok_or_else(|| "source file has no parent directory".to_string())?;
    let file_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "invalid file name".to_string())?;
    let stem = src
        .file_stem()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "invalid file name".to_string())?
        .to_string();

    if let Some(scope) = fence {
        let root_scope = scope == crate::services::agent_fence::ROOT_SCOPE;
        if !in_fence_roots(&src, crate::services::agent_fence::roots_for_scope((!root_scope).then_some(scope), false)) {
            return Err("the document is outside the project's sandbox; build it with Rebuild".to_string());
        }
    }

    let cap = detect_capability();
    if !cap.available {
        return Err("no TeX engine found on PATH".to_string());
    }
    if fence.is_some() && !cap.latexmk {
        return Err("no latexmk for an automatic build; build it with Rebuild".to_string());
    }

    // Resolve the optional output directory: a relative path is taken against the
    // source's directory, an absolute one is used as-is. Created if missing so the
    // engine can write into it. The PDF then lands there (not beside the source),
    // so `pdf_path` points into it.
    let out_path = match out_dir.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) => {
            // `join` keeps an absolute `d` as it is.
            let abs = dir.join(d);
            // A fenced build leaves it to latexmk, inside the fence.
            if fence.is_none() {
                fs::create_dir_all(&abs).map_err(|e| format!("create output dir {}: {e}", abs.display()))?;
            }
            Some(abs)
        }
        None => None,
    };
    // The string form passed to the engine/latexmk flags.
    let out_arg = out_path.as_ref().map(|p| p.to_string_lossy().into_owned());
    // Where the build's files land: the output dir if one was given, else
    // beside the source.
    let build_dir = out_path.as_deref().unwrap_or(dir);

    // SECURITY: filter user-supplied flags so none can enable shell-escape.
    let extra = filter_extra_flags(&extra_flags.unwrap_or_default());

    // Only honour an explicitly requested engine we actually have; otherwise run
    // what the document asks for, else the first installed engine (see
    // {@link auto_engine}). Resolved here rather than left to latexmk, whose
    // default is pdflatex whether or not it is installed.
    let engine = engine
        .filter(|e| cap.engines.iter().any(|g| g == e))
        .or_else(|| auto_engine(&src, &cap.engines));
    let pdf = build_dir.join(format!("{stem}.pdf"));
    let mut log = String::new();

    // The cached-preamble fast path (see the "Precompiled document preambles"
    // section): pdflatex only — the engine `mylatexformat` is reliable under —
    // and only for a file with a `\begin{document}` to split at. `None` on any
    // other engine, a missing `mylatexformat`, or a preamble that cannot be
    // dumped: the compile then runs exactly as before.
    let wants_pdflatex = matches!(engine.as_deref(), None | Some("pdflatex"))
        && cap.engines.iter().any(|e| e == "pdflatex");
    let mut fmt_key: Option<String> = None;
    // Never for a fenced build: the dump runs the preamble on the host.
    if wants_pdflatex && fence.is_none() {
        if let Ok(text) = fs::read_to_string(&src) {
            if let Some(head) = doc_preamble_head(&text) {
                fmt_key = ensure_doc_fmt(dir, &src, head);
            }
        }
    }

    if cap.latexmk {
        // latexmk executes a `latexmkrc`/`.latexmkrc` in its working directory
        // as Perl — project content, so ask once (`services::exec_trust`).
        // Inside the fence it is the agent's own authority and asks nothing.
        if fence.is_none() {
            crate::services::exec_trust::require(crate::services::exec_trust::TrustKind::Latexmkrc, dir)?;
        }
        let flag = latexmk_flag(engine.as_deref());
        // Taken before the build so a PDF this run wrote can be told from one an
        // earlier run left behind (see {@link pdf_stamp}).
        let pdf_before = pdf_stamp(&pdf);
        let run_latexmk = |fmt: Option<&str>| -> Result<RunOut, String> {
            let args = latexmk_args(engine.as_deref(), file_name, out_arg.as_deref(), &extra, fmt);
            if let Some(scope) = fence {
                return run_in_fence(scope, dir, "latexmk", &args, RUN_TIMEOUT);
            }
            let envs: Vec<(String, String)> = match fmt {
                // The key resolves in the cache dir via TEXFORMATS; latexmk
                // passes its environment through to the engine.
                Some(_) => vec![("TEXFORMATS".to_string(), texformats_search_path())],
                None => Vec::new(),
            };
            run_in_within_env(dir, "latexmk", &args, RUN_TIMEOUT, &envs)
        };
        let mut used_fmt = fmt_key.is_some();
        let mut out = run_latexmk(fmt_key.as_deref())?;
        // A format the engine rejected must cost one retry, not the build: drop
        // it and compile the old way. A document's own error is NOT this case
        // and gets no second run — doubling every typo's feedback loop would
        // cost more than the cache saves ({@link compile_log_is_format_error}).
        if used_fmt && !(out.ok && pdf.exists()) && compile_log_is_format_error(&out.text) {
            if let Some(key) = fmt_key.as_deref() {
                discard_doc_fmt(key, &out.text);
            }
            log.push_str(&out.text);
            out = run_latexmk(None)?;
            used_fmt = false;
        }
        // Read off the FINAL run, not the accumulated log: a format attempt that
        // was discarded and retried above must not lend its errors to the run
        // that replaced it.
        let doc_errors = log_has_tex_error(&out.text);
        let driver_note = if out.ok {
            None
        } else {
            latexmk_summary(&out.text)
        };
        log.push_str(&out.text);
        // `driver_note` carries latexmk's reason whichever way this lands, so a
        // forgiven build still says what latexmk was unhappy about.
        let success = build_succeeded(out.ok, pdf.exists(), pdf_is_fresh(&pdf, pdf_before), doc_errors);
        if success && fence.is_none() {
            // Record this file as the build root for every .tex it pulls in, so
            // pressing Compile in a child later redirects here (resolve_tex_root).
            record_root_mappings(&src);
        }
        return Ok(TexCompileResult {
            success,
            pdf_path: pdf.exists().then(|| pdf.to_string_lossy().into_owned()),
            engine: if used_fmt {
                format!("latexmk {flag} +preamble-cache")
            } else {
                format!("latexmk {flag}")
            },
            shell_escape: log_shows_shell_escape(&log),
            log: tail(&log),
            driver_note,
        });
    }

    // No latexmk: drive the engine directly. First pass, then a bibtex pass when
    // the aux shows citations, then reruns to settle references / ToC.
    let eng = engine.unwrap_or_else(|| cap.engines[0].clone());
    // The fast path only fires when pdflatex is what actually runs; `fmt_key`
    // was resolved for pdflatex above and is None otherwise.
    let fmt_key = fmt_key.filter(|_| eng == "pdflatex");
    let build_args = |fmt: Option<&str>| -> Vec<String> {
        let mut a = engine_args(file_name, out_arg.as_deref(), &extra);
        if let Some(key) = fmt {
            // The direct spawn takes argv, so the absolute path form is safe
            // here (no latexmk re-splitting the string on whitespace).
            a.insert(
                0,
                format!("-fmt={}", doc_fmt_root().join(format!("{key}.fmt")).display()),
            );
        }
        a
    };
    let mut used_fmt = fmt_key.is_some();
    let mut engine_args = build_args(fmt_key.as_deref());
    // Taken before any pass runs: this path used to answer `pdf.exists()`, which
    // hands back an earlier build's PDF as this build's output whenever the
    // engine bailed out. See {@link build_succeeded}.
    let pdf_before = pdf_stamp(&pdf);

    let mut first = run_in(dir, &eng, &engine_args)?;
    // Same retry rule as the latexmk path: only a *format* failure earns a
    // second run, and the reruns below then stay on the plain arguments too.
    if used_fmt && !first.ok && compile_log_is_format_error(&first.text) {
        if let Some(key) = fmt_key.as_deref() {
            discard_doc_fmt(key, &first.text);
        }
        log.push_str(&first.text);
        engine_args = build_args(None);
        used_fmt = false;
        first = run_in(dir, &eng, &engine_args)?;
    }
    // The verdict is the LAST pass's, not the first's: the reruns below are what
    // finally wrote the PDF, and a first pass that stumbled on a reference the
    // second resolves is not a failed build.
    let mut last_ok = first.ok;
    let mut doc_errors = log_has_tex_error(&first.text);
    log.push_str(&first.text);

    let aux = build_dir.join(format!("{stem}.aux"));
    let mut pass = |log: &mut String| -> Result<(), String> {
        let out = run_in(dir, &eng, &engine_args)?;
        last_ok = out.ok;
        doc_errors = log_has_tex_error(&out.text);
        log.push_str(&out.text);
        Ok(())
    };
    if cap.bibtex && aux_needs_bibtex(&aux) {
        // bibtex resolves its aux relative to its own CWD, so it runs where the
        // aux was written.
        let bib = run_in(build_dir, "bibtex", std::slice::from_ref(&stem))?;
        log.push_str(&bib.text);
        for _ in 0..2 {
            pass(&mut log)?;
        }
    } else {
        // One extra pass resolves cross-references / table of contents.
        pass(&mut log)?;
    }

    let success = build_succeeded(last_ok, pdf.exists(), pdf_is_fresh(&pdf, pdf_before), doc_errors);
    if success {
        record_root_mappings(&src);
    }
    Ok(TexCompileResult {
        success,
        pdf_path: pdf.exists().then(|| pdf.to_string_lossy().into_owned()),
        engine: if used_fmt {
            format!("{eng} +preamble-cache")
        } else {
            eng
        },
        shell_escape: log_shows_shell_escape(&log),
        log: tail(&log),
        // Nothing to explain: there is no driver between Tabtivity and the engine,
        // so a failure here is the engine's own and the log already says it —
        // except why latexmk was passed over, when it was (2442m).
        driver_note: cap.latexmk_needs_perl.then(|| MIKTEX_PERL_NOTE.to_string()),
    })
}

// ── Snippet hover preview ────────────────────────────────────────────────────
//
// The TeX editor's hover preview (#tex-hover-preview): rest the pointer on a
// `$…$`, a `\[…\]` or an `equation`/`align`/`tikzpicture` body and Tabtivity
// typesets *that fragment alone* and shows the result over the source. It is the
// same question a full Compile answers, asked about two lines instead of forty
// pages — so it is deliberately NOT the same code path:
//
//  - **The engine directly, one pass.** A fragment has no bibliography, no table
//    of contents and no cross-references to settle, so `latexmk`'s dependency
//    machinery (and its reruns) is pure latency here. `compile_tex` keeps it; this
//    does not.
//  - **Bounded by {@link PREVIEW_TIMEOUT}, not `RUN_TIMEOUT`.** A preview that
//    arrives ten minutes later is not a preview.
//  - **Nothing is written where the document lives.** The wrapper `.tex` and every
//    artefact go to a scratch dir under the state dir, which is removed before the
//    call returns; the compile's *working directory* is the document's own folder
//    so a preamble's `\usepackage{mystyle}` / `\input{macros}` still resolve.
//    That split is what makes a preview of a real paper's macros work at all
//    without leaving a single `.aux` beside the paper.
//  - **The PDF comes back as bytes, not as a path.** The frontend rasterizes it
//    with pdf.js, and the confined file commands (`commands/fs.rs`) do not — and
//    must not — reach into the state dir to read one.
//  - **The preamble is precompiled into a format file and reused.** Almost all
//    of an uncached hover's engine time goes to re-loading the same preamble —
//    the fragment itself typesets in milliseconds — so on pdflatex the preamble
//    is dumped once into a `.fmt` (via `mylatexformat`, the same trick AUCTeX's
//    preview-latex uses) and every later snippet under that preamble loads the
//    dump instead of compiling fifty packages again. See {@link ensure_preview_fmt}.

/// How long one preview pass may run. Short on purpose: the reader is holding a
/// pointer still, waiting. A document whose preamble genuinely takes longer than
/// this to load is one the preview cannot serve, and saying so beats hanging.
const PREVIEW_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(25);

/// Largest snippet body we will typeset. A hover preview is a fragment; anything
/// past this is a document, and the Compile button is the tool for those.
const MAX_PREVIEW_BODY: usize = 32 * 1024;

/// Largest preamble we will copy into the wrapper. Generous — a real paper's
/// preamble with fifty `\newcommand`s is a few KB — and only here so a
/// pathological file cannot turn each hover into a megabyte of IPC and I/O.
const MAX_PREVIEW_PREAMBLE: usize = 256 * 1024;

/// Scratch dirs older than this are leftovers from a crash (the happy path
/// removes its own before returning) and are swept on the next preview.
const PREVIEW_SCRATCH_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(3600);

/// How many precompiled preamble formats to keep. A format is a few MB and a
/// writing session touches a handful of documents; the count is a cap on disk,
/// not a working-set tuning knob.
const PREVIEW_FMT_MAX: usize = 16;

/// How old a format may get before it is rebuilt. The bound is *correctness*,
/// not disk: the dump froze whatever a preamble's relative `\input{macros}`
/// contained at build time, and the key only hashes the preamble text — the same
/// blind spot the frontend's render cache has. An hour keeps that staleness in
/// the same league as a session's, at the cost of one preamble compile per hour
/// per document.
const PREVIEW_FMT_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(3600);

/// Outcome of `tex_preview_snippet`.
#[derive(Debug, Clone, Serialize)]
pub struct TexPreviewResult {
    /// True when a PDF was produced.
    pub success: bool,
    /// Tail of the build log — shown in the hover card when the snippet does not
    /// typeset, so a stray `\frac{1}{}` reads as an error and not as a hang.
    pub log: String,
    /// The one-page PDF, base64, when the build produced one. Bytes rather than a
    /// path because the file lives in the state dir, which the confined viewer
    /// file commands cannot read (and must not learn to).
    pub pdf_b64: Option<String>,
    /// True when the document's own preamble could not typeset the snippet and
    /// the minimal standalone fallback did — the preview is then honest about
    /// being rendered without the author's macros.
    pub fallback: bool,
}

/// Is this fragment a **float** — a `figure`/`table` (or its starred form)?
///
/// It decides how the fragment is wrapped, and getting it wrong is a hard error
/// rather than a bad-looking preview: `\begin{figure}` demands outer par mode,
/// and `\begin{preview}` has already put TeX in a box, so a float wrapped like
/// every other snippet fails with `! LaTeX Error: Not in outer par mode.` and
/// produces nothing. Floats are previewed through `preview.sty`'s own `floats`
/// option instead (see {@link preview_document}).
///
/// **Exactly these four names**, measured rather than assumed: the option's body
/// fixes up `\endfigure`, `\endtable` and their starred twins by name and snarfs
/// LaTeX's `@float`/`@dblfloat`. A `wrapfigure` is not a `\@float` at all and
/// yields "No pages of output"; a `float`-package custom float (which is what
/// `algorithm` is) redefines `\end@float` past what the option patches and dies
/// with "Extra }, or forgotten \endgroup". Both were tried; neither is offered.
fn body_is_float(body: &str) -> bool {
    let b = body.trim_start();
    ["\\begin{figure}", "\\begin{figure*}", "\\begin{table}", "\\begin{table*}"]
        .iter()
        .any(|p| b.starts_with(p))
}

/// Everything before `\begin{document}` — the preamble, whatever the caller sent.
/// Defensive: the frontend already slices this, and a whole document handed in by
/// mistake must not become a wrapper with two `\begin{document}`s.
fn preamble_head(preamble: &str) -> &str {
    match preamble.find("\\begin{document}") {
        Some(i) => &preamble[..i],
        None => preamble,
    }
}

/// The wrapper document for a snippet: the author's own preamble, the `preview`
/// package, and the fragment inside a `preview` environment.
///
/// `preview` with `[active,tightpage]` is what crops the page down to the
/// fragment's own ink — the same mechanism AUCTeX's preview-latex uses — so the
/// hover card gets a formula and not a formula adrift on A4. Wrapping the body in
/// an explicit `\begin{preview}` rather than using the package's `displaymath` /
/// `textmath` options means one wrapper serves every snippet kind: inline math, a
/// display, an `align`, a `tikzpicture`, a `tabular`.
///
/// A preamble that already loads `preview` is left alone — loading it twice with
/// different options is an option clash, i.e. a preview that fails for a document
/// that was *more* prepared for previewing than most. Pure / unit-tested.
fn preview_document(preamble: &str, body: &str) -> String {
    let head = preamble_head(preamble).trim_end();
    let is_float = body_is_float(body);
    let mut out = String::with_capacity(head.len() + body.len() + 256);
    // A child `.tex` has no preamble of its own; give it a plausible one rather
    // than handing the engine a document with no class at all.
    if !head.contains("\\documentclass") {
        out.push_str("\\documentclass[12pt]{article}\n");
    }
    out.push_str(head);
    out.push('\n');
    if !head.contains("{preview}") {
        out.push_str(if is_float {
            "\\usepackage[active,tightpage,floats]{preview}\n"
        } else {
            "\\usepackage[active,tightpage]{preview}\n"
        });
    }
    out.push_str("\\begin{document}\n");
    if is_float {
        // A float is NOT wrapped: `floats` makes the `figure`/`table` environment
        // itself the preview, and wrapping it would be the outer-par-mode error
        // {@link body_is_float} exists to avoid.
        out.push_str(body);
        out.push('\n');
    } else {
        out.push_str("\\begin{preview}\n");
        out.push_str(body);
        out.push_str("\n\\end{preview}\n");
    }
    out.push_str("\\end{document}\n");
    out
}

/// The fallback wrapper: `standalone` plus the AMS math packages, and none of the
/// author's preamble. Used only when the real one could not be loaded — a missing
/// `.sty`, a `preview.sty` this TeX install does not ship — so a formula still
/// previews in a document whose macros the fragment happens not to use. Pure.
fn fallback_preview_document(body: &str) -> String {
    // A float cannot live in `standalone` for the reason it cannot live inside
    // `\begin{preview}` — it needs outer par mode and a class with a float
    // mechanism — so its fallback is a plain `article` driven by the same `floats`
    // option, minus the author's preamble.
    if body_is_float(body) {
        return format!(
            "\\documentclass[12pt]{{article}}\n\
             \\usepackage{{amsmath,amssymb,amsfonts}}\n\
             \\usepackage{{graphicx}}\n\
             \\usepackage[active,tightpage,floats]{{preview}}\n\
             \\begin{{document}}\n{body}\n\\end{{document}}\n"
        );
    }
    format!(
        "\\documentclass[preview,border=4pt]{{standalone}}\n\
         \\usepackage{{amsmath,amssymb,amsfonts}}\n\
         \\usepackage{{graphicx}}\n\
         \\begin{{document}}\n{body}\n\\end{{document}}\n"
    )
}

/// Is this failure the *preamble's* rather than the snippet's — i.e. worth a
/// second pass without the author's preamble?
///
/// The distinction matters because the fallback is a whole extra engine run on
/// every hover that trips it. A snippet with a real typo (`\frac{1}{`) must fail
/// once and report; a document whose `preview.sty` is not installed, or whose
/// preamble pulls a `.sty` living somewhere this compile cannot see, is worth
/// retrying without it. Pure / unit-tested.
fn preview_needs_fallback(log: &str) -> bool {
    let l = log.to_ascii_lowercase();
    // "Not in outer par mode" is a *preamble* failure here, not the fragment's:
    // it means a float could not be given `preview`'s `floats` option, which
    // happens exactly when the document's own preamble already loaded the package
    // (an option cannot be added to a package that is loaded). The fallback drops
    // that preamble and sets the option itself.
    l.contains("not in outer par mode")
        || l.contains("preview.sty")
        || l.contains("option clash")
        || l.contains("unknown option")
        || ((l.contains(".sty") || l.contains(".cls") || l.contains("\\usepackage"))
            && (l.contains("not found") || l.contains("file not found")))
}

/// The preview scratch root: `<state_dir>/tex-preview`.
fn preview_scratch_root() -> std::path::PathBuf {
    crate::storage::state_dir().join("tex-preview")
}

/// Delete scratch dirs left behind by a crashed or killed run. The happy path
/// removes its own, so anything older than {@link PREVIEW_SCRATCH_MAX_AGE} is a
/// leftover. Every failure here is silent: a scratch dir that could not be tidied
/// is not a reason a preview should not render.
///
/// `now` is a parameter so the age rule can be tested without reaching for a
/// crate that can backdate a directory's mtime.
fn sweep_preview_scratch(root: &Path, now: std::time::SystemTime) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_dir() {
            continue;
        }
        // The format cache lives under the same root but is not run scratch: it
        // is *supposed* to outlive the run that built it, and has its own sweep
        // ({@link sweep_preview_fmts}) with its own age rule.
        if entry.file_name() == "fmt" {
            continue;
        }
        let stale = meta
            .modified()
            .ok()
            .and_then(|m| now.duration_since(m).ok())
            .map(|age| age > PREVIEW_SCRATCH_MAX_AGE)
            .unwrap_or(false);
        if stale {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// A fresh scratch dir for one preview run, under the swept root.
fn make_preview_scratch() -> Result<std::path::PathBuf, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);

    let root = preview_scratch_root();
    fs::create_dir_all(&root).map_err(|e| format!("create {}: {e}", root.display()))?;
    sweep_preview_scratch(&root, std::time::SystemTime::now());
    let dir = root.join(format!(
        "{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    Ok(dir)
}

// ── Precompiled preamble formats ─────────────────────────────────────────────

/// Where the preamble formats live: `<state_dir>/tex-preview/fmt`.
fn preview_fmt_root() -> std::path::PathBuf {
    preview_scratch_root().join("fmt")
}

/// FNV-1a, 64 bit. A cache key, not a security hash — same reasoning as the
/// frontend's `texPreviewKey`, and like it the key below also carries the input
/// length, which no cheap hash can be made to collide with by accident.
fn fnv64(s: &str) -> u64 {
    fnv64_bytes(s.as_bytes())
}

/// {@link fnv64} over raw bytes — the document-format key hashes local `.sty`/
/// `.tex` dependency *files*, which need not be UTF-8.
fn fnv64_bytes(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// The cache key (and jobname, and file stem) for one preamble format: engine +
/// the wrapper's whole head — everything {@link preview_document} put before
/// `\begin{document}`, which is the exact text the dump freezes. Hashing the
/// *wrapper* head rather than the caller's preamble is deliberate: the head also
/// encodes the injected `\documentclass` and which `preview` option line was
/// chosen (`floats` for a figure/table), so a float and a formula under one
/// preamble get the two different formats they need. Pure / unit-tested.
fn preview_fmt_key(engine: &str, wrapper: &str) -> String {
    let head = match wrapper.find("\\begin{document}") {
        Some(i) => &wrapper[..i],
        None => wrapper,
    };
    format!("{engine}-{:016x}-{}", fnv64(head), head.len())
}

/// Is `mylatexformat.ltx` installed? Probed once per app run — it is a TeX Live
/// / MiKTeX package that either is or is not there, and a `kpsewhich` per hover
/// would be a process spawn spent re-learning the same answer.
fn mylatexformat_available(cwd: &Path) -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        run_in_within(
            cwd,
            "kpsewhich",
            &["mylatexformat.ltx"],
            std::time::Duration::from_secs(10),
        )
        .map(|o| o.ok && !o.text.trim().is_empty())
        .unwrap_or(false)
    })
}

/// Drop format-cache files that are too old to trust ({@link PREVIEW_FMT_MAX_AGE})
/// and, past {@link PREVIEW_FMT_MAX} survivors, the oldest of the rest. Applies
/// to everything in the dir — the `.bad` markers age out on the same clock,
/// which is also what gives a preamble whose format build failed transiently
/// (a timeout, a package being installed) its retry. Silent like the scratch
/// sweep: an untidied cache is not a reason a preview should not render.
fn sweep_preview_fmts(root: &Path, now: std::time::SystemTime) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut files: Vec<(std::path::PathBuf, std::time::SystemTime)> = Vec::new();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        let stale = now
            .duration_since(modified)
            .map(|age| age > PREVIEW_FMT_MAX_AGE)
            .unwrap_or(false);
        if stale {
            let _ = fs::remove_file(entry.path());
        } else {
            files.push((entry.path(), modified));
        }
    }
    if files.len() > PREVIEW_FMT_MAX {
        files.sort_by_key(|(_, m)| *m);
        for (path, _) in &files[..files.len() - PREVIEW_FMT_MAX] {
            let _ = fs::remove_file(path);
        }
    }
}

/// The precompiled format for this wrapper's preamble, building it if need be —
/// or `None`, in which case the caller compiles the old way and loses nothing
/// but the speedup.
///
/// pdflatex only, measured rather than assumed: `mylatexformat` documents itself
/// as unreliable under LuaTeX (fonts loaded by `luaotfload` do not survive a
/// dump) and XeTeX has the same problem via `fontspec`, so on those engines a
/// "cached" preview could silently render with the wrong fonts — worse than
/// slow. A failed build writes a `.bad` marker beside where the format would
/// live, so a preamble that *cannot* be dumped (packages doing real work at
/// `\begin{document}` exist) costs one failed attempt per
/// {@link PREVIEW_FMT_MAX_AGE}, not one per hover.
///
/// The build itself is `pdflatex -ini &pdflatex mylatexformat.ltx <wrapper>`,
/// run exactly like a preview pass (document's dir as cwd so the preamble's
/// relative `\input`s resolve, artefacts to the scratch dir) with the finished
/// format renamed into the cache — rename, so a preview racing this one never
/// sees a half-written file. Loading the dump also *skips* the wrapper's
/// preamble lines on the later run; that is `mylatexformat`'s contract, not an
/// assumption.
fn ensure_preview_fmt(
    cwd: &Path,
    engine: &str,
    wrapper: &str,
    scratch: &Path,
    tex: &Path,
    out_arg: &str,
) -> Option<std::path::PathBuf> {
    if engine != "pdflatex" || !mylatexformat_available(cwd) {
        return None;
    }
    let root = preview_fmt_root();
    let key = preview_fmt_key(engine, wrapper);
    let fmt = root.join(format!("{key}.fmt"));
    // The age bound is checked here, at reuse, not only by the sweep — the sweep
    // runs on cache *misses*, so a format reused continuously would otherwise
    // never age out and its frozen `\input{macros}` would go stale forever.
    if let Ok(meta) = fmt.metadata() {
        let fresh = meta
            .modified()
            .ok()
            .and_then(|m| std::time::SystemTime::now().duration_since(m).ok())
            .map(|age| age <= PREVIEW_FMT_MAX_AGE)
            .unwrap_or(true);
        if fresh {
            return Some(fmt);
        }
        let _ = fs::remove_file(&fmt);
    }
    if root.join(format!("{key}.bad")).is_file() {
        return None;
    }
    fs::create_dir_all(&root).ok()?;
    sweep_preview_fmts(&root, std::time::SystemTime::now());

    fs::write(tex, wrapper).ok()?;
    // SECURITY: a fixed argument list — no user flags reach a format build, so
    // it can no more enable shell-escape than the preview pass can.
    let args = vec![
        "-ini".to_string(),
        "-interaction=nonstopmode".to_string(),
        NO_SHELL_ESCAPE.to_string(),
        format!("-output-directory={out_arg}"),
        format!("-jobname={key}"),
        format!("&{engine}"),
        "mylatexformat.ltx".to_string(),
        // By name, not path: found in `-output-directory` first ({@link
        // preview_main_file}).
        preview_main_file(tex),
    ];
    // A spawn failure is the machine's problem, not this preamble's: no marker.
    let built = run_in_within_env(cwd, engine, &args, PREVIEW_TIMEOUT, &preview_env(scratch)).ok()?;
    let out_fmt = scratch.join(format!("{key}.fmt"));
    if built.ok && out_fmt.is_file() && fs::rename(&out_fmt, &fmt).is_ok() {
        return Some(fmt);
    }
    let _ = fs::write(root.join(format!("{key}.bad")), b"");
    None
}

/// Did this run die loading the *format itself* — a cache corrupted on disk, or
/// a dump left behind by a since-upgraded engine ("format made by different
/// version") — rather than typesetting the snippet? That distinction decides
/// whether a failed fmt run is retried without the format (and the format
/// discarded) or reported as the snippet's own error, no second run. Pure /
/// unit-tested.
fn preview_log_is_format_error(log: &str) -> bool {
    log.contains("Fatal format file error") || log.contains("made by different")
}

/// Typeset one snippet for the editor's hover preview.
///
/// `dir` is the document's own folder — the *working directory* of the run, so a
/// preamble's relative `\input`/`\usepackage` still resolves — and nothing is
/// written there: the wrapper and every artefact live in a scratch dir that is
/// removed before this returns. See the section comment above for the rest.
///
/// `async` for the same reason `compile_tex` is: a synchronous command runs on
/// the main thread, and a preview must never be able to freeze the window.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tex_preview_snippet(
    dir: String,
    preamble: String,
    body: String,
    engine: Option<String>,
) -> Result<TexPreviewResult, String> {
    app_core::rt::try_blocking("preview", move || preview_snippet_blocking(dir, preamble, body, engine))
        .await
}

fn preview_snippet_blocking(
    dir: String,
    preamble: String,
    body: String,
    engine: Option<String>,
) -> Result<TexPreviewResult, String> {
    if body.trim().is_empty() {
        return Err("empty snippet".to_string());
    }
    if body.len() > MAX_PREVIEW_BODY {
        return Err(format!(
            "snippet too large to preview ({} bytes; limit {MAX_PREVIEW_BODY})",
            body.len()
        ));
    }
    if preamble.len() > MAX_PREVIEW_PREAMBLE {
        return Err(format!(
            "preamble too large to preview ({} bytes; limit {MAX_PREVIEW_PREAMBLE})",
            preamble.len()
        ));
    }
    let cwd = canonical(&dir).map_err(|e| format!("canonicalize {dir}: {e}"))?;
    if !cwd.is_dir() {
        return Err(format!("not a directory: {}", cwd.display()));
    }

    let cap = detect_capability();
    // latexmk alone cannot serve this path: the preview runs the engine itself.
    // No engine chosen: the one the preamble asks for, as a build would pick —
    // except LuaTeX, which a hover never runs ({@link preview_engine}).
    let (eng, body_only) = match preview_engine(engine, || detect_engine_hint(&preamble, &cwd), &cap.engines)? {
        PreviewPlan::Preamble(eng) => (eng, false),
        PreviewPlan::BodyOnly(eng) => (eng, true),
    };

    let scratch = make_preview_scratch()?;
    let stem = concat!(crate::app_slug!(), "-preview");
    let tex = scratch.join(format!("{stem}.tex"));
    let pdf = scratch.join(format!("{stem}.pdf"));
    let out_arg = scratch.to_string_lossy().into_owned();

    // One pass per attempt: a fragment has nothing to settle over a rerun.
    let run = |source: &str, fmt: Option<&Path>| -> Result<String, String> {
        let _ = fs::remove_file(&pdf);
        fs::write(&tex, source).map_err(|e| format!("write {}: {e}", tex.display()))?;
        // SECURITY: the same argument builder the full compile uses, so a preview
        // can no more enable shell-escape than a build can (no `extra` flags are
        // accepted here at all).
        let mut args = engine_args(&preview_main_file(&tex), Some(&out_arg), &[]);
        // …minus SyncTeX: nothing forward-searches into a hover card, and a
        // `.synctex.gz` written and thrown away per hover is pure latency.
        args.retain(|a| a != "-synctex=1");
        if let Some(f) = fmt {
            args.insert(0, format!("-fmt={}", f.display()));
        }
        let out = run_in_within_env(&cwd, &eng, &args, PREVIEW_TIMEOUT, &preview_env(&scratch))?;
        Ok(out.text)
    };

    if body_only {
        // A LuaLaTeX preamble: straight to the body-only document, no format
        // dump and no run of the preamble under an engine it was not made for.
        let result = run(&fallback_preview_document(&body), None);
        let pdf_b64 = fs::read(&pdf)
            .ok()
            .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes));
        let _ = fs::remove_dir_all(&scratch);
        let log = result?;
        return Ok(TexPreviewResult {
            success: pdf_b64.is_some(),
            log: tail(&log),
            fallback: pdf_b64.is_some(),
            pdf_b64,
        });
    }

    let wrapper = preview_document(&preamble, &body);
    let fmt = ensure_preview_fmt(&cwd, &eng, &wrapper, &scratch, &tex, &out_arg);
    let first = run(&wrapper, fmt.as_deref());
    let mut fallback = false;
    let mut log = match first {
        Ok(text) => text,
        Err(e) => {
            let _ = fs::remove_dir_all(&scratch);
            return Err(e);
        }
    };
    // A cached format that no longer *loads* — corrupted on disk, or the engine
    // was upgraded under it — must cost one retry, not the preview: discard it
    // and compile the old way. A snippet's own error is NOT this case and gets
    // no second run (see {@link preview_log_is_format_error}).
    if !pdf.exists() && fmt.is_some() && preview_log_is_format_error(&log) {
        if let Some(f) = &fmt {
            let _ = fs::remove_file(f);
        }
        match run(&wrapper, None) {
            Ok(text) => log = text,
            Err(e) => {
                let _ = fs::remove_dir_all(&scratch);
                return Err(e);
            }
        }
    }
    if !pdf.exists() && preview_needs_fallback(&log) {
        // Keep the FIRST log: it names what went wrong with the real preamble,
        // which is what the reader can act on. The fallback's own output only
        // matters if it, too, fails to produce anything.
        match run(&fallback_preview_document(&body), None) {
            Ok(text) => {
                if pdf.exists() {
                    fallback = true;
                } else {
                    log = text;
                }
            }
            Err(e) => {
                let _ = fs::remove_dir_all(&scratch);
                return Err(e);
            }
        }
    }

    let pdf_b64 = fs::read(&pdf)
        .ok()
        .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes));
    let _ = fs::remove_dir_all(&scratch);
    Ok(TexPreviewResult {
        success: pdf_b64.is_some(),
        log: tail(&log),
        pdf_b64,
        fallback,
    })
}

// ── Font discovery ───────────────────────────────────────────────────────────
//
// The deck's type picker (TODO V #120). A Beamer plate is typeset in Computer
// Modern / Latin Modern, so with the standard-14 faces alone *every* layer
// caption sat in Helvetica on top of it — and a non-Latin talk was impossible,
// since those faces are WinAnsi-encoded.
//
// Deliberately a plain directory walk rather than fontconfig: the picker needs a
// **file path**, because the frontend embeds the bytes (the same bytes it
// measures with — see `deck/fonts.ts`), and `fc-list` is one more optional tool
// to depend on for a list this can produce itself.

/// One font file the deck can embed.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FontFile {
    /// Absolute path — the key the frontend measures and embeds by.
    pub path: String,
    /// A human label: the file stem with separators normalised.
    pub name: String,
}

/// Font-file extensions pdf-lib's fontkit can actually embed. `.pfb`/`.otc` and
/// bitmap formats are excluded rather than offered and then failing at export.
const FONT_EXTS: &[&str] = &["ttf", "otf", "ttc", "woff", "woff2"];

/// Directories to walk, per platform. A user directory first so a font the user
/// installed themselves outranks a system copy of the same family in the list.
fn font_dirs() -> Vec<std::path::PathBuf> {
    let mut out: Vec<std::path::PathBuf> = Vec::new();
    // The crate's own resolver, not a new dependency — it already encodes the
    // per-OS rules (and the tests' overrides) every other path here goes through.
    let home = crate::paths::home_dir();
    #[cfg(target_os = "linux")]
    {
        out.push(home.join(".local/share/fonts"));
        out.push(home.join(".fonts"));
    }
    #[cfg(target_os = "macos")]
    out.push(home.join("Library/Fonts"));
    #[cfg(target_os = "windows")]
    out.extend(windows_font_dirs(
        &home,
        std::env::var_os("LOCALAPPDATA").as_deref(),
        std::env::var_os("WINDIR").or_else(|| std::env::var_os("SystemRoot")).as_deref(),
    ));
    let _ = &home;
    #[cfg(target_os = "linux")]
    {
        out.push("/usr/share/fonts".into());
        out.push("/usr/local/share/fonts".into());
    }
    #[cfg(target_os = "macos")]
    {
        out.push("/Library/Fonts".into());
        out.push("/System/Library/Fonts".into());
    }
    out
}

/// Windows' font folders, the user's first: `%LOCALAPPDATA%\Microsoft\Windows\Fonts`
/// (under the profile when the variable is unset) and `%WINDIR%\Fonts` — not a
/// `C:\Windows` literal, which misses a Windows installed on another drive
/// (2442m). Pure, so every OS runs its test.
#[cfg(any(target_os = "windows", test))]
fn windows_font_dirs(
    home: &Path,
    local_appdata: Option<&std::ffi::OsStr>,
    windir: Option<&std::ffi::OsStr>,
) -> Vec<std::path::PathBuf> {
    let local = local_appdata
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join("AppData").join("Local"));
    let windir = windir
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"));
    vec![local.join("Microsoft").join("Windows").join("Fonts"), windir.join("Fonts")]
}

/// Turn a font file's stem into something a picker can show: `LiberationSerif-BoldItalic`
/// → `Liberation Serif Bold Italic`.
pub fn font_display_name(stem: &str) -> String {
    let spaced = stem.replace(['-', '_'], " ");
    let mut out = String::with_capacity(spaced.len() + 4);
    let mut prev_lower = false;
    for ch in spaced.chars() {
        // Split camel case, but never inside a run of capitals (an acronym).
        if prev_lower && ch.is_uppercase() {
            out.push(' ');
        }
        prev_lower = ch.is_lowercase() || ch.is_ascii_digit();
        out.push(ch);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn collect_fonts(dir: &Path, depth: u32, out: &mut Vec<FontFile>) {
    // Font trees are shallow (`/usr/share/fonts/truetype/<family>/`), and an
    // unbounded walk of a symlinked home directory is how a "list the fonts" call
    // turns into a filesystem scan.
    if depth > 3 || out.len() > 4000 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        // `metadata` follows symlinks; a font directory that links to itself
        // would otherwise recurse until the depth cap, needlessly.
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            collect_fonts(&path, depth + 1, out);
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !FONT_EXTS.contains(&ext.as_str()) {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        out.push(FontFile {
            name: font_display_name(stem),
            path: path.to_string_lossy().into_owned(),
        });
    }
}

/// Every embeddable font file on this machine, deduplicated by path and sorted
/// by display name. Never an error: a missing directory is simply one fewer
/// place to look.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_fonts() -> Result<Vec<FontFile>, String> {
    app_core::rt::try_blocking("font scan failed", || {
        let mut out: Vec<FontFile> = Vec::new();
        for dir in font_dirs() {
            collect_fonts(&dir, 0, &mut out);
        }
        out.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then(a.path.cmp(&b.path))
        });
        out.dedup_by(|a, b| a.path == b.path);
        Ok(out)
    })
    .await
}

// ── Subtex → main-tex root mapping ───────────────────────────────────────────

/// Commands that pull another `.tex` into the document. Matches the file-include
/// subset of the frontend's `TEX_REF_COMMANDS` (`src/components/files/tex.ts`).
const INCLUDE_COMMANDS: &[&str] = &["input", "include", "subfile", "subfileinclude"];

/// Path of the persisted child→root map.
fn tex_roots_path() -> std::path::PathBuf {
    crate::storage::state_dir().join("tex_roots.json")
}

/// Extract the `.tex` files directly included by `source` text. `\input{a}` →
/// `a.tex`; an explicit extension is kept. Relative paths stay relative (the
/// caller resolves them against the including file's directory).
fn parse_includes(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = source.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            i += 1;
            continue;
        }
        // Read the command name after the backslash.
        let mut j = i + 1;
        while j < bytes.len() && (bytes[j] as char).is_ascii_alphabetic() {
            j += 1;
        }
        let cmd = &source[i + 1..j];
        if INCLUDE_COMMANDS.contains(&cmd) && j < bytes.len() && bytes[j] == b'{' {
            // Read the brace argument.
            if let Some(close) = source[j + 1..].find('}') {
                let arg = source[j + 1..j + 1 + close].trim().to_string();
                if !arg.is_empty() {
                    let with_ext = if Path::new(&arg).extension().is_some() {
                        arg
                    } else {
                        format!("{arg}.tex")
                    };
                    out.push(with_ext);
                }
                i = j + 1 + close + 1;
                continue;
            }
        }
        i = j.max(i + 1);
    }
    out
}

/// Recursively collect every `.tex` file reachable from `root` via include
/// commands, as canonicalized absolute paths (excluding `root` itself). Bounded
/// by a visited set and a depth cap so a cyclic `\input` can't loop forever.
fn scan_tex_includes(root: &Path) -> Vec<std::path::PathBuf> {
    fn walk(
        file: &Path,
        depth: usize,
        seen: &mut std::collections::HashSet<std::path::PathBuf>,
        out: &mut Vec<std::path::PathBuf>,
    ) {
        if depth > 32 {
            return;
        }
        let Ok(text) = fs::read_to_string(file) else {
            return;
        };
        let dir = file.parent().unwrap_or_else(|| Path::new("."));
        for rel in parse_includes(&text) {
            let p = Path::new(&rel);
            let abs = if p.is_absolute() {
                p.to_path_buf()
            } else {
                dir.join(p)
            };
            let abs = canonical(&abs).unwrap_or(abs);
            if seen.insert(abs.clone()) {
                out.push(abs.clone());
                walk(&abs, depth + 1, seen, out);
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    let root = canonical(root).unwrap_or_else(|_| root.to_path_buf());
    seen.insert(root.clone());
    let mut out = Vec::new();
    walk(&root, 0, &mut seen, &mut out);
    out
}

/// After a successful compile, persist `child → root` for every `.tex` `root`
/// includes, so a later Compile in a child builds `root` instead of the
/// fragment. Best-effort: failures to read/write the map are ignored.
fn record_root_mappings(root: &Path) {
    record_root_mappings_in(&tex_roots_path(), root);
}

fn record_root_mappings_in(path: &Path, root: &Path) {
    let root_abs = canonical(root).unwrap_or_else(|_| root.to_path_buf());
    let children = scan_tex_includes(&root_abs);
    if children.is_empty() {
        return;
    }
    let root_str = root_abs.to_string_lossy().into_owned();
    // Drop stale entries that pointed at this root but are no longer included.
    let child_set: std::collections::HashSet<String> = children
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    // A map that does not parse is left as it is, not replaced by this root's.
    let _ = crate::storage::patch_private_json(
        path,
        std::collections::HashMap::new(),
        |map: &mut std::collections::HashMap<String, String>| {
            map.retain(|child, mapped_root| *mapped_root != root_str || child_set.contains(child));
            for child in &child_set {
                map.insert(child.clone(), root_str.clone());
            }
            Ok(())
        },
    );
}

/// Read the `% !TEX root = …` magic comment from the head of `source`, resolved
/// against `dir`. Matches the de-facto editor convention (TeXShop/TeXstudio/…).
fn magic_root(source: &str, dir: &Path) -> Option<std::path::PathBuf> {
    for raw in source.lines().take(20) {
        let l = raw.trim_start();
        if !l.starts_with('%') {
            continue;
        }
        let body = l.trim_start_matches('%').trim();
        // Case-insensitive "!TEX root =" / "!TEX root:".
        let lower = body.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("!tex root") {
            let rest = rest.trim_start();
            let rest = rest.strip_prefix('=').or_else(|| rest.strip_prefix(':'))?;
            // Map back to the original-cased slice for the path value.
            let val = &body[body.len() - rest.len()..];
            let val = val.trim();
            if val.is_empty() {
                return None;
            }
            let p = Path::new(val);
            let abs = if p.is_absolute() {
                p.to_path_buf()
            } else {
                dir.join(p)
            };
            return Some(canonical(&abs).unwrap_or(abs));
        }
    }
    None
}

/// Resolve the file that should actually be compiled for `path`:
///   1. an explicit `% !TEX root = …` magic comment, else
///   2. the stored child→root map (if the root still exists and still includes
///      this child), else
///   3. `path` itself.
///
/// Off the main thread: for a child file, step 2 re-reads the root's whole
/// include tree, and a reverse-search click asks more than once.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn resolve_tex_root(path: String) -> Result<String, String> {
    app_core::rt::try_blocking("resolve_tex_root", move || resolve_tex_root_blocking(path)).await
}

fn resolve_tex_root_blocking(path: String) -> Result<String, String> {
    let src = canonical(&path).unwrap_or_else(|_| Path::new(&path).to_path_buf());
    let dir = src.parent().unwrap_or_else(|| Path::new("."));

    // 1. Magic comment wins.
    if let Ok(text) = fs::read_to_string(&src) {
        if let Some(root) = magic_root(&text, dir) {
            if root.exists() {
                return Ok(root.to_string_lossy().into_owned());
            }
        }
    }

    // 2. Stored map, verified.
    let src_str = src.to_string_lossy().into_owned();
    if let Ok(map) =
        crate::storage::read_json::<std::collections::HashMap<String, String>>(&tex_roots_path())
    {
        if let Some(root) = map.get(&src_str) {
            let root_path = Path::new(root);
            if root_path.exists()
                && scan_tex_includes(root_path)
                    .iter()
                    .any(|c| c.to_string_lossy() == *src_str)
            {
                return Ok(root.clone());
            }
        }
    }

    // 3. It is its own root.
    Ok(src_str)
}

mod host;

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests;
