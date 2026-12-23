/**
 * Per-file-type native-viewer preferences (#48). Keys are snake_case to match
 * the Rust `ViewerPref` serde serialization so settings.json round-trips. Keyed
 * by a viewer-type id (see VIEWER_PREF_TYPES in fileUtils).
 */
/**
 * Completion-length mode for local autocomplete (#45 modes), mirroring the Rust
 * `CompletionMode`: how much the model is asked to complete at the caret.
 *  - `"sentence"` — finish the current word/sentence/line (default).
 *  - `"block"` — finish the current code block / paragraph (multi-line).
 *  - `"scope"` — complete the whole enclosing function or scope.
 */
export type AutocompleteMode = "sentence" | "block" | "scope";
/** When an editor asks for a suggestion: after a typing pause, or only on request. */
export type AutocompleteTrigger = "auto" | "manual";

/**
 * Category of an editor proofreading issue. Drives the underline colour in the
 * editor overlay; the dictionary spell check only ever reports `"spelling"`.
 *  - `"spelling"` — a misspelled word / typo (red).
 *  - `"grammar"` — a grammar or punctuation mistake (blue).
 *  - `"style"` — a style/wording suggestion (green).
 */
export type GrammarCategory = "spelling" | "grammar" | "style";

/**
 * One proofreading issue returned by the dictionary spell check (`spell_check`),
 * mirroring the Rust `GrammarIssue`. `bad` is the exact offending substring (the frontend
 * locates it in the draft to draw the underline); `line` is its 1-based line in
 * the checked text, used as a disambiguation hint when resolving the range.
 */
export interface GrammarIssue {
  line: number;
  bad: string;
  suggestion: string;
  category: GrammarCategory;
  message: string;
}

export interface ViewerPref {
  /** Whether this native viewer is used at all. Absent/true → render in-app;
   *  false → the type opts out and its files open in the external default app. */
  enabled?: boolean;
  /** Whether Ctrl+Space local autocomplete is enabled for this type (#45). */
  autocomplete?: boolean;
  /** Default completion-length mode for this type (#45 modes). Cycled live
   *  in-editor with Shift+Tab while a suggestion is showing; absent → "sentence". */
  autocomplete_mode?: AutocompleteMode;
  /** Whether the dictionary (Hunspell) spell check is enabled for this type.
   *  Needs no model — deterministic, milliseconds, offline. Default OFF: red
   *  underlines nobody asked for are noise in a code editor. */
  spell_check?: boolean;
  /** Whether the TeX editor typesets the snippet under the pointer and shows it
   *  in a hover card (#tex-hover-preview). Read only for the `"tex"` entry, and
   *  absent means ON — the opposite default to the two toggles above, which are
   *  opt-in because they call a model. */
  hover_preview?: boolean;
  /** Editor font size in px for this type's in-app code editor. Adjusted from
   *  the viewer's A−/A+ controls (or Ctrl +/−/0); unset falls back to 12px. */
  font_size?: number;
}
