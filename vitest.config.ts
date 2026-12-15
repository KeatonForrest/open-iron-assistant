import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { buildWidgets } from "./scripts/build-widgets.mjs";

export default defineConfig(async () => {
  // The Worker imports the widgets' HTML from a generated module (MCP Apps spike).
  await buildWidgets();
  // Tests start from an empty local D1; the setup file applies these migrations.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            PUBLIC_ORIGIN: "http://localhost",
            GOOGLE_CLIENT_ID: "test-google-client.apps.googleusercontent.com",
            GOOGLE_CLIENT_SECRET: "test-google-secret",
            ALLOWED_EMAILS: "Founder@Example.com",
            ALLOWLIST_KEY: "test-allowlist-key-not-secret",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
