// Flat ESLint config — the frontend half of the mechanical quality gate
// (TODO group Y #163). `cargo clippy` / `cargo fmt --check` cover the backend.
//
// Deliberately narrow. The rules here are the ones that catch *defects* — a
// bad hook dependency, a `case` that falls through, a promise nobody awaits —
// not the ones that relitigate formatting or style, which no one is currently
// getting wrong. A gate that is green on the day it lands is a gate that stays
// on; one that lands with 400 pre-existing violations gets `--no-verify`'d into
// irrelevance within a week.
//
// Type-aware linting (`projectService`) is off on purpose: it roughly triples
// the run time on ~200k lines, and `npm run build` already runs `tsc`, which is
// the same type information reaching the same conclusions.

import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

// Selectors for the guard rules below (esquery). `listen(` straight from
// `@tauri-apps/api/event` is a leak in a component unless the unlisten is
// owned by `subscribeTauri`/`useTauriListener` (late-resolving `listen` and
// StrictMode double-mount are handled there once). `reg` is the one-line local
// wrapper `const reg = (f) => unsubs.push(subscribeTauri(f))` in CenterPanel and
// DetachedCenterPanel.
const LISTEN_SYNTAX = [
  {
    selector:
      "CallExpression[callee.name='listen']:not(CallExpression[callee.name=/^(subscribeTauri|useTauriListener|reg)$/] CallExpression[callee.name='listen'])",
    message:
      'A component subscribes through subscribeTauri()/useTauriListener() (src/hooks/useTauriListener.ts), not a bare listen().',
  },
]
// Hand-rolled leaf/parent splitting breaks on Windows paths: use basename/dirname (src/lib/paths.ts).
const PATH_SYNTAX = [
  {
    selector: "CallExpression[callee.property.name='pop'][callee.object.callee.property.name='split'][callee.object.arguments.0.value='/']",
    message: 'Use basename() from src/lib/paths.ts, not .split("/").pop().',
  },
  {
    selector: "CallExpression[callee.property.name='lastIndexOf'][arguments.0.value='/']",
    message: 'Use basename()/dirname() from src/lib/paths.ts, not lastIndexOf("/").',
  },
]
// Each OS draws these from its own symbol or emoji font: another weight,
// baseline and, for two of them, colour. Chrome reads Icon.tsx instead; text
// stays only inside content (docs/context/desktop_ui_system.md, ChromeGlyphs.test.ts).
const GLYPH_SYNTAX = [
  {
    selector: "JSXText[value=/^\\s*([✕✖×✓✔‹›●○✎✉⟳↻▶⠿⎇⚙☑⋯◷▭▦]|🗓|🧠)\\s*$/u]",
    message: 'Draw a chrome mark from common/icons/Icon.tsx, not a text glyph.',
  },
]
// No link opens without its exact address on screen and the user's yes:
// everything goes through src/lib/externalLinks.ts (openExternalUrl asks,
// openShownUrl only from a surface that already showed the URL).
const OPEN_URL_SYNTAX = [
  {
    selector: "CallExpression[callee.name='invoke'][arguments.0.value='open_external_url']",
    message:
      'Open links through openExternalUrl() (asks, showing the exact address) or openShownUrl() (src/lib/externalLinks.ts), never a bare open_external_url.',
  },
]
const GUARD_SYNTAX = [...LISTEN_SYNTAX, ...PATH_SYNTAX, ...OPEN_URL_SYNTAX]

export default tseslint.config(
  {
    // Build output, deps, and the Rust side. Vite/Tauri config files are
    // linted — they are real code that can break a build.
    //
    // `target/**` holds Rust build artifacts, including generated Tauri API
    // shims; `.eldrun/**` is the sandbox's runtime scratch (KWin scripts and
    // the like). Both are machine-written, both are gitignored, and between
    // them they accounted for 253 of the 307 findings on the first run.
    ignores: [
      'dist/**',
      'mobile-dist/**',
      'web-dist/**',
      'node_modules/**',
      'src-tauri/**',
      'target/**',
      // The Android probe app: throwaway pages its WebView loads, a test
      // server, and Gradle's build output.
      'android/**',
      '.eldrun/**',
      '.tabtivity/**',
      // Agent worktrees: full checkouts, each linted from its own root.
      '.claude/**',
      // Scratch (gitignored): scripts/verify-cli's probe homes hold the JS
      // runtimes the CLIs unpack, 193k findings on the first round there.
      'tmp/**',
      'coverage/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      // --- Hooks: the highest-yield React rules there are. -----------------
      ...reactHooks.configs.recommended.rules,
      // exhaustive-deps is advisory, not a gate: plenty of the deliberate
      // omissions in this codebase (mount-only effects, refs held across
      // renders) are correct, and it cannot tell those from mistakes.
      'react-hooks/exhaustive-deps': 'warn',

      // --- Defect-shaped rules. --------------------------------------------
      'no-fallthrough': 'error',
      'no-constant-binary-expression': 'error',
      'no-self-compare': 'error',
      'no-unreachable-loop': 'error',
      'no-template-curly-in-string': 'error',
      '@typescript-eslint/no-unused-expressions': 'error',
      '@typescript-eslint/no-misused-new': 'error',

      // --- Escape hatches: allowed, but each one has to be argued for. -----
      // Both stay at `warn`: 5 `@ts-ignore` and 7 `: any` across the frontend
      // is the discipline this gate exists to preserve, and neither is a bug
      // on its own. If the counts start climbing, promote these to `error`.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/ban-ts-comment': [
        'warn',
        { 'ts-ignore': 'allow-with-description', minimumDescriptionLength: 10 },
      ],

      // Unused *variables* are worth catching; unused function parameters are
      // routinely load-bearing for signature shape (callbacks, event handlers).
      // The `_` prefix is the documented opt-out.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'none',
          varsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
        },
      ],

      // Empty blocks are usually a swallowed error; an empty `catch` with a
      // comment explaining why is the legitimate case, and stays legal.
      'no-empty': ['error', { allowEmptyCatch: true }],

      // `let x; installCallback(() => x); x = value;` is the standard shape for
      // handing a not-yet-rendered element to a mock — the read is deferred, so
      // it cannot be a `const`, but ESLint counts one assignment and asks.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],

      // --- Rules deliberately off, with the reason. -------------------------
      // Terminal and markdown code matches control characters on purpose: ANSI
      // escapes (\x1b, \x07) in the agent-prompt and prompt-count parsers, NUL
      // sentinels in the markdown pipeline. All 8 hits were intentional.
      'no-control-regex': 'off',
      // `no-unmodified-loop-condition` cannot see mutation through a method,
      // so `while (cur <= end) { …; cur.setDate(cur.getDate() + 1) }` reads to
      // it as an infinite loop. Two false positives here, no true ones.
      'no-unmodified-loop-condition': 'off',
      // Aliasing `this` is how a nested non-arrow function (a Proxy trap, a
      // prototype-style mock) reaches its enclosing instance. Only `self`.
      '@typescript-eslint/no-this-alias': ['error', { allowedNames: ['self'] }],
    },
  },
  {
    // --- Guard rules (code screen 2026-10-25, section G): the classes of bug
    // the screen found by hand, kept from coming back. Components only; the
    // stores and `lib/` own the module-singleton listeners and the path helpers.
    files: ['src/components/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    rules: {
      // The plugin's `confirm`/`ask`/`message` draw a native box that the
      // themed shell cannot style or the browser client reproduce: ask through
      // `useDialogs()` (`PromptDialogs`). `open`/`save` (pickers) stay fine.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@tauri-apps/plugin-dialog',
              importNames: ['confirm', 'ask', 'message'],
              message: 'Ask through useDialogs() (PromptDialogs), not a native dialog.',
            },
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...GUARD_SYNTAX, ...GLYPH_SYNTAX],
    },
  },
  {
    // Glyphs that stay text: the name of a choice (the approval strip's ✓, the
    // pen bar's ⋯) or inside content a test reads (a branch fact, a Reader row).
    files: [
      'src/components/embed/pdf/PdfMarkupBar.tsx',
      'src/components/layout/RootReviewStrip.tsx',
      'src/components/terminal/ReaderEarlierChat.tsx',
      'src/components/terminal/ReaderQuestions.tsx',
      'src/components/terminal/ReaderTurn.tsx',
      'src/components/terminal/TerminalReaderFacts.tsx',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...GUARD_SYNTAX],
    },
  },
  {
    // The rest of the frontend: the one door to the browser is externalLinks.ts.
    files: ['src/*.{ts,tsx}', 'src/lib/**/*.{ts,tsx}', 'src/stores/**/*.{ts,tsx}', 'src/hooks/**/*.{ts,tsx}', 'src/web/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'src/lib/externalLinks.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...OPEN_URL_SYNTAX],
    },
  },
  {
    // Layering (code screen section G, after S3): `lib/` and `stores/` are the
    // layers the components build on, so they never import a component. A
    // module both need goes in `lib/`; a component-only piece stays out of it.
    files: ['src/lib/**/*.{ts,tsx}', 'src/stores/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)components/',
              message: 'src/lib and src/stores may not import src/components: move the module into src/lib (or src/hooks), not the other way round.',
            },
          ],
        },
      ],
    },
  },
  {
    // The one leftover: the print preview is an imperative DOM modal that mounts
    // the shared <PageStrip> (a React component) into its own box via
    // `mountPageStrip`. Moving or rewriting it was judged not worth the risk
    // (see mountPageStrip's header); do not add to this list.
    files: ['src/lib/viewers/print.ts'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    // The quit path runs with no React tree left to host a PromptDialogs
    // dialog: the VPN-still-active notice is deliberately a native message.
    files: ['src/components/layout/AppShell.tsx'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    // Raw `listen(` leftover, not a component lifecycle: detachedDropTargets
    // resolves its own `listening` promise (D3 handoff). FileViewerPane's one
    // (`listenSourceJump`) is disabled on its line, so the guard holds for the
    // rest of that file.
    files: ['src/components/tabs/detachedDropTargets.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...PATH_SYNTAX, ...OPEN_URL_SYNTAX],
    },
  },
  {
    // Path splitting reviewed one by one: each is a project-relative or
    // remote-POSIX path (the `basename`/`dirname` helpers treat `\` as a
    // separator too) or keeps a trailing separator the helper trims.
    files: [
      'src/components/projects/useRemoteBrowse.ts',
      'src/components/projects/ProjectPill.tsx',
      'src/components/embed/deck/deckAssets.ts',
      'src/components/embed/ImageAnnotator.tsx',
      'src/components/tabs/TabHoverCard.tsx',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...LISTEN_SYNTAX, ...OPEN_URL_SYNTAX],
    },
  },
  {
    // Tests reach for `any` and non-null assertions to build fixtures cheaply;
    // that is the right trade in a test and the wrong one in `src/`.
    files: ['**/*.test.{ts,tsx}', '**/__tests__/**', 'src/test/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
)
