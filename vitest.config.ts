import path from "node:path";

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const FAKE_APP_CLIENT_SECRET = "fake-app-secret-for-tests-only-never-deployed";
const TEST_SIGNING_KEYS = {
  keys: [
    {
      kty: "EC",
      crv: "P-256",
      x: "AeJGeuKiFEdxbntpKDD2goYhh7diX-nB9Pu5qvK79uc",
      y: "QePD5LbNXPDYiEC2uHPC5r-XtzIKp7PXpifSd4es7t4",
      d: "veeiBW-5g-Bh7Lb5uZOApU5_x6qUxgzpk77L5oh1vrI",
      kid: "test-2026-12-a",
      alg: "ES256",
    },
    {
      kty: "EC",
      crv: "P-256",
      x: "gtJvtMLO2vm41ypc3lJ2HVbHinVBflPlzXjbPj2doHQ",
      y: "auIqe6xu5AhAb8ANmqBP4uP_e9Z7VaJJWbE1WNBqCo0",
      d: "TlGLj9gLZrA4WeIsAE_-AimSilod4t-eve5yH1MRJmI",
      kid: "test-2026-12-b",
      alg: "ES256",
    },
  ],
};

/**
 * Lower rate limits than wrangler.jsonc's (60 and 600 a minute), so a test reaches one in a few dozen requests. The
 * namespace IDs are wrangler.jsonc's; only the limits differ.
 */
const TEST_RATE_LIMITS = { signInRequests: 20, appServerRequests: 30 };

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
        ratelimits: {
          SIGN_IN_REQUESTS: { namespace_id: "3001", simple: { limit: TEST_RATE_LIMITS.signInRequests, period: 60 } },
          APP_SERVER_REQUESTS: {
            namespace_id: "3003",
            simple: { limit: TEST_RATE_LIMITS.appServerRequests, period: 60 },
          },
        },
        bindings: {
          // The development app registry, with the fake apps the tests sign in to. Tests of production switch it.
          APP_ENVIRONMENT: "development",
          // The fake app's client secret, and two ID-token signing keys (the first signs, both are published). Made for
          // the tests and used nowhere else.
          FAKE_APP_CLIENT_SECRET: FAKE_APP_CLIENT_SECRET,
          ID_TOKEN_SIGNING_KEYS: JSON.stringify(TEST_SIGNING_KEYS),
          CORE_DB_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations/core")),
          // Set here so a local .dev.vars (copied into the build) never leaks real WorkOS or app secrets into tests.
          WORKOS_API_KEY: "sk_test_default",
          WORKOS_CLIENT_ID: "client_emulator",
          WORKOS_API_URL: requireEmulatorUrl(inject("workosEmulatorUrl")),
          HIKING_CLIENT_SECRET: "",
          DAILIES_CLIENT_SECRET: "",
        },
      },
    })),
  ],
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts", "test/fake-issuer-setup.ts"],
    setupFiles: ["test/support/apply-migrations.ts"],
    provide: { rateLimits: TEST_RATE_LIMITS },
  },
});
