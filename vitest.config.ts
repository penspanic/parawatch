import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // absolute: apps/desktop runs its own tests from its folder and finds this config by walking up
    setupFiles: [path.join(import.meta.dirname, "tests", "setup.ts")],
  },
});
