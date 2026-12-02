import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    restoreMocks: true,
    // Git worktrees can live in .worktrees/ or .claude/worktrees/ and carry
    // their own src/test; without this, `npm test` runs every other branch's
    // tests too.
    exclude: [...configDefaults.exclude, ".worktrees/**", ".claude/worktrees/**"],
  },
});
