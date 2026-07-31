import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID = "00000000-0000-4000-8000-000000000000";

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
        d1_databases: hostingConfig.d1 ? [{
          binding: hostingConfig.d1,
          database_name: "global-nations-friend-rooms",
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        }] : [],
      },
    }),
  ],
});
