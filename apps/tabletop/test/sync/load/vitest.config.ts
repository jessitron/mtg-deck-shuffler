import { defineConfig } from "vitest/config";

/** The load run isn't a test the suite runs: `load.sh` starts it. */
export default defineConfig({
  root: import.meta.dirname,
  test: { include: ["load.run.ts"], testTimeout: 60 * 60_000, disableConsoleIntercept: true },
});
