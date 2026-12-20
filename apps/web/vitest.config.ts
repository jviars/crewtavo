import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";
import { spanishParts } from "../../scripts/spanishParts.mjs";

// Unit tests for pure logic (no React plugin or dev-server proxy needed). The Spanish lines load all
// at once, as on the development server (scripts/spanishParts.mjs).
export default defineConfig({
  plugins: [spanishParts()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: ["test/**/*.test.ts"] },
});
