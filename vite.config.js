import glsl from "vite-plugin-glsl";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/",
  publicDir: "../public/",
  base: "./",

  plugins: [
    glsl(),
  ],

  server: {
    host: true,
    port: 5173,
  },

  build: {
    outDir: "../dist",
    emptyOutDir: true,
    sourcemap: true,
    target: "esnext",
  },
});