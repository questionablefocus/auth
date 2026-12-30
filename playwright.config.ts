import { defineConfig, devices } from "@playwright/test";

// Not Vite's default preview port, so it doesn't collide with the sibling projects (hiking 4173, dailies 4180) running
// locally, and not on the Fetch spec's blocked ports (4190 is), which Miniflare refuses. Set PLAYWRIGHT_PORT to run each
// worktree's tests against its own server, since a server already on the port is reused.
const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 4182);
// The next port, so each worktree's tests get their own emulator too, and never `pnpm dev:workos`'s 4100.
const WORKOS_EMULATOR_PORT = Number(process.env.PLAYWRIGHT_WORKOS_PORT ?? PORT + 1);
const WORKOS_EMULATOR_URL = `http://localhost:${WORKOS_EMULATOR_PORT}`;
const isCI = Boolean(process.env.CI);
// For the tests' own calls to the emulator (e2e/support/workos-emulator.ts). Playwright's workers load this file too.
process.env.WORKOS_EMULATOR_URL = WORKOS_EMULATOR_URL;

/**
 * The build copies a local .dev.vars into build/server, where `vite preview` reads it. Replacing that copy with the
 * emulator defaults, and this emulator's URL (the last value wins), points the app at the test emulator whatever a
 * developer's .dev.vars says.
 */
const pointAppAtTheEmulator = `cp .dev.vars.example build/server/.dev.vars && echo 'WORKOS_API_URL=${WORKOS_EMULATOR_URL}' >> build/server/.dev.vars`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      // Interactive, so the provider step is a sign-in page the tests fill in, as in workos-emulate.config.yaml.
      command: `pnpm exec workos-emulate --interactive --port ${WORKOS_EMULATOR_PORT} --seed workos-emulate.config.yaml`,
      url: `${WORKOS_EMULATOR_URL}/health`,
      reuseExistingServer: !isCI,
      timeout: 30_000,
    },
    {
      command: `pnpm build && ${pointAppAtTheEmulator} && pnpm db:migrate:local && pnpm exec vite preview --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: !isCI,
      timeout: 120_000,
    },
  ],
});
