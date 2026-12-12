import { defineConfig } from "vite";

export default defineConfig({
  // The deploy page reads the Gno source from the repo's gno folder.
  server: { fs: { allow: [".."] } },
  build: { target: "es2020", chunkSizeWarningLimit: 900 },
});
