import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: "jsdom",
    css: false,
    setupFiles: ["./src/test-setup.ts"],
    // Collect only this tree's own sources. Full checkouts nest inside the
    // repo — `target/freeze-tree` (package-dev.sh --head), agent worktrees
    // under `.claude/worktrees/` — and a run must never test another tree:
    // an agent working in one of those runs `npm test` from its own root.
    include: ["{src,mobile-web,shared,scripts}/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
    // The full suite runs heavy viewer renders + real-timer polls across many
    // parallel forks; the 5s default test timeout is too tight under that load
    // and trips otherwise-passing tests. Give them headroom.
    testTimeout: 20000,
    hookTimeout: 20000,
    // At most 8 workers (the default is one per core but one: 23 on a
    // 24-core desktop). Each jsdom worker holds a lot of memory, and a run
    // from an agent tab shares the machine with the window it tests; CI
    // runners have fewer cores, so this changes nothing there.
    maxWorkers: 8,
    // vitest 5's default, written out: every mock's call history is cleared
    // before each test, so a test asserts only on calls it caused. A
    // module-load call has to be captured at the top of the file.
    clearMocks: true,
    // Off: the cache lives in node_modules, which the freeze tree and
    // hardlinked agent worktrees share, and showed no wall-time gain here.
    // Explicit because vitest 5.0.4 turns it on by default.
    fsModuleCache: false,
  },
});
