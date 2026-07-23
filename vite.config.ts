import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  base: command === "build" ? "/Global-Nations/" : "/",
  server: { port: 5173 },
  build: { target: "es2022" },
}));
