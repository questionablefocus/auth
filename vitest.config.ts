import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run against the built Worker (`pnpm build` first), so they exercise
// the same server bundle and generated config that gets deployed.
export default defineConfig({
  plugins: [
    cloudflareTest(({ inject }) => ({
      wrangler: { configPath: "./build/server/wrangler.json" },
      remoteBindings: false,
      miniflare: {
        // Set here so a local .dev.vars (copied into the build) never points tests at real WorkOS.
        bindings: {
          WORKOS_API_KEY: "sk_test_default",
          WORKOS_CLIENT_ID: "client_emulator",
          WORKOS_API_URL: inject("workosEmulatorUrl"),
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
    setupFiles: ["test/support/setup.ts"],
    // Every file shares the one WorkOS emulator, and each test empties it first, so files take turns.
    fileParallelism: false,
  },
});
