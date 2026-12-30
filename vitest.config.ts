import path from "node:path";

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig, defineProject } from "vitest/config";

/** Without it the client would quietly use the real WorkOS API. test/global-setup.ts provides it. */
function requireEmulatorUrl(url: string | undefined): string {
  if (!url) throw new Error("No WorkOS emulator URL: is test/global-setup.ts still in test.globalSetup?");
  return url;
}

type WorkOSBindings = (inject: (key: "workosEmulatorUrl") => string | undefined) => Record<string, string>;

/** Stands in for WorkOS having an outage: every request the Worker makes fails with WorkOS's own error text. */
async function workosOutage(): Promise<Response> {
  return Response.json({ message: "WorkOS internal outage details" }, { status: 503 });
}

/**
 * A set of Worker tests, run against the built Worker (`pnpm build` first) so they exercise the same server bundle
 * and generated config that gets deployed, with the WorkOS settings given. They're set here so a local .dev.vars
 * (copied into the build) never points tests at real WorkOS.
 */
function workerTests(
  name: string,
  include: string[],
  workosBindings: WorkOSBindings,
  outboundService?: (request: Request) => Promise<Response>,
) {
  return defineProject({
    plugins: [
      cloudflareTest(async ({ inject }) => ({
        wrangler: { configPath: "./build/server/wrangler.json" },
        remoteBindings: false,
        miniflare: {
          bindings: {
            CORE_DB_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations/core")),
            ...workosBindings(inject),
          },
          outboundService,
        },
      })),
    ],
    resolve: { tsconfigPaths: true },
    test: { name, include, setupFiles: ["test/support/apply-migrations.ts"] },
  });
}

export default defineConfig({
  test: {
    globalSetup: ["test/global-setup.ts"],
    projects: [
      workerTests("worker", ["test/*.test.ts"], (inject) => ({
        WORKOS_API_KEY: "sk_test_default",
        WORKOS_CLIENT_ID: "client_emulator",
        WORKOS_API_URL: requireEmulatorUrl(inject("workosEmulatorUrl")),
      })),
      // Production until WorkOS production is set up (PLAN A5): no API key.
      workerTests("workos-not-configured", ["test/workos-not-configured/*.test.ts"], () => ({
        WORKOS_API_KEY: "",
        WORKOS_CLIENT_ID: "client_emulator",
        WORKOS_API_URL: "",
      })),
      workerTests(
        "workos-unavailable",
        ["test/workos-unavailable/*.test.ts"],
        () => ({
          WORKOS_API_KEY: "sk_test_default",
          WORKOS_CLIENT_ID: "client_emulator",
          WORKOS_API_URL: "https://workos.test",
        }),
        workosOutage,
      ),
    ],
  },
});
