import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/server.ts"],
  format: ["esm"],
  dts: false,
  shims: true,
  splitting: true,
  clean: true,
  minify: true,
  sourcemap: true,
  publicDir: "src/assets",
  banner: {
    js: "#!/usr/bin/env node",
  },
});
