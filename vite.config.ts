import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import { sites } from "./build/sites-vite-plugin";

export default defineConfig({
  base: "/",
  server: { port: 5173 },
  build: { target: "es2022" },
  plugins: [
    sites(),
    cloudflare({
      viteEnvironment: { name: "server" },
      config: {
        main: "./worker/index.ts",
        compatibility_date: "2026-05-22",
        assets: {
          binding: "ASSETS",
          not_found_handling: "single-page-application",
          run_worker_first: true,
        },
        durable_objects: {
          bindings: [{ name: "FRIEND_ROOMS", class_name: "FriendRoom" }],
        },
        migrations: [{ tag: "friend-rooms-v1", new_sqlite_classes: ["FriendRoom"] }],
      },
    }),
  ],
});
