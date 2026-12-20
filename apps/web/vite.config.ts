import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { licenses } from "./licenses";
import { isSpanishChunk, spanishParts } from "../../scripts/spanishParts.mjs";

// In development the API runs separately (`npm run dev:api` on :8787) and Vite proxies to it. In
// production the server (apps/api/src/server.ts) serves both from one origin.
const API = process.env.CREWTAVO_API_URL ?? "http://localhost:8787";

/**
 * Libraries in their own files: they change less often than the app, so browsers keep them cached
 * across deploys, and they download in parallel with the app's own code. Matched by package name.
 */
const VENDOR_CHUNKS: Record<string, RegExp> = {
  // With React, the small helpers both the charts and Base UI's menus and tooltips use: in the charts'
  // file (a library is put with the first that needs it), every page would download the charts too.
  react: /^(react|react-dom|scheduler|react-router|react-router-dom|@remix-run\/router|@tanstack\/[^/]+|use-sync-external-store|react-is|reselect|clsx)$/,
  supabase: /^@supabase\//,
  charts: /^(recharts|victory-vendor|d3-[^/]+|internmap|@reduxjs\/toolkit|react-redux|redux|redux-thunk|immer|decimal\.js-light|es-toolkit|eventemitter3|tiny-invariant)$/,
};

function vendorChunk(id: string): string | undefined {
  const name = id.match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
  if (!name) return undefined;
  return Object.keys(VENDOR_CHUNKS).find((chunk) => VENDOR_CHUNKS[chunk]!.test(name));
}

/**
 * The stylesheets src/routes.tsx imports for their styles alone, so they stay in the first
 * stylesheet, ahead of the app's own, as they were before their screens downloaded on their own.
 * Vite drops a CSS module nothing reads from, so these are marked as kept; a build that doesn't come
 * across one of them (renamed, say) stops and says so.
 */
const FIRST_STYLES = [
  "features/auth/auth.module.css",
  "features/legal/legal.module.css",
  "features/settings/WebAddressSettings.module.css",
  "features/home/Home.module.css",
  "features/settings/Prefs.module.css",
  "features/home/WorkflowStrip.module.css",
];

function firstStyles(): Plugin {
  const seen = new Set<string>();
  const kept = (id: string) => FIRST_STYLES.find((file) => id.split("?")[0]!.endsWith(`/src/${file}`));
  return {
    name: "crewtavo:first-styles",
    apply: "build",
    transform: {
      order: "post",
      handler(code, id) {
        const file = kept(id);
        if (!file) return null;
        seen.add(file);
        return { code, map: null, moduleSideEffects: "no-treeshake" };
      },
    },
    buildEnd(error) {
      const missing = FIRST_STYLES.filter((file) => !seen.has(file));
      if (!error && missing.length) this.error(`Not found to keep in the first stylesheet: ${missing.join(", ")} (vite.config.ts FIRST_STYLES)`);
    },
  };
}

export default defineConfig({
  // licenses.txt: the open-source packages in the build and their licenses, which the minified files don't carry.
  // spanishParts: the Spanish lines, a file for the app's first screen and files for each screen's
  // own (scripts/spanishParts.mjs, lib/spanish.ts), named "es-…".
  plugins: [react(), licenses(), firstStyles(), spanishParts()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // The spreadsheet grid's formula worker is several modules in one worker: only ES module workers
  // code-split, and Safari 15 (the app's floor) already has them.
  worker: { format: "es" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    // The Word editor (features/files/DocxEdit.tsx) loads its text shaper with a top-level await.
    // The app already needs Safari 17+ for its popover menus, so this costs no one.
    target: ["es2022", "chrome89", "edge89", "firefox89", "safari15"],
    rollupOptions: {
      output: {
        manualChunks: vendorChunk,
        chunkFileNames: (chunk) => (isSpanishChunk(chunk.moduleIds) ? "assets/es-[hash].js" : "assets/[name]-[hash].js"),
      },
    },
  },
  // laz-perf (Measure's lidar pitch) is CommonJS and only loaded on demand: bundle it up front so the
  // dev server doesn't stop to do it the first time someone asks. The Word editor's fonts are files it
  // finds next to itself, so the dev server serves that package as it is.
  optimizeDeps: { include: ["laz-perf"], exclude: ["@docx-editor.dev/fonts"], esbuildOptions: { target: "es2022" } },
  server: {
    port: 5173,
    proxy: {
      "^/(api|mcp|\\.well-known)(/|$)": { target: API, changeOrigin: true },
      // Website analytics: the script for the business's website and its page views.
      "^/v(\\.js)?$": { target: API, changeOrigin: true },
      // Website forms: the address the business's own form sends to, and its thank-you page.
      "^/f/": { target: API, changeOrigin: true },
      // Pointed at a whole instance (CREWTAVO_API_URL=http://localhost:8260), whose Auth, data and files
      // answer on its own address: with the regular API they're Supabase's, and never asked for here.
      "^/(auth|rest|storage)/v1(/|$)": { target: API, changeOrigin: true },
    },
  },
});
