/* global URL */
// Runs docs/promo/snapshot.test.tsx only: the promo's real-UI snapshots, not a test.
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: new URL("../..", import.meta.url).pathname,
  plugins: [react()],
  test: {
    globals: true,
    environment: "jsdom",
    css: false,
    setupFiles: ["./src/test-setup.ts"],
    include: ["docs/promo/snapshot.test.tsx"],
    testTimeout: 60000,
    fileParallelism: false,
  },
});
