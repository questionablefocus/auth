import path from "node:path";

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/** Without it the client would quietly use the real WorkOS API. test/global-setup.ts provides it. */
function requireEmulatorUrl(url: string | undefined): string {
  if (!url) throw new Error("No WorkOS emulator URL: is test/global-setup.ts still in test.globalSetup?");
  return url;
}

// Tests run against the built Worker (`pnpm build` first), so they exercise
// the same server bundle and generated config that gets deployed.
export default defineConfig({
  plugins: [
    cloudflareTest(async ({ inject }) => ({
      wrangler: { configPath: "./build/server/wrangler.json" },
      remoteBindings: false,
      miniflare: {
        bindings: {
          // The development app registry, with the fake apps the tests sign in to. Tests of production switch it.
          APP_ENVIRONMENT: "development",
          CORE_DB_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations/core")),
          // Set here so a local .dev.vars (copied into the build) never points tests at real WorkOS.
          WORKOS_API_KEY: "sk_test_default",
          WORKOS_CLIENT_ID: "client_emulator",
          WORKOS_API_URL: requireEmulatorUrl(inject("workosEmulatorUrl")),
        },
      },
    })),
  ],
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    setupFiles: ["test/support/apply-migrations.ts"],
  },
});
