import { defineConfig, devices } from "@playwright/test";

// Not Vite's default preview port, so it doesn't collide with the sibling projects (hiking 4173, dailies 4180) running
// locally, and not on the Fetch spec's blocked ports (4190 is), which Miniflare refuses. Set PLAYWRIGHT_PORT to run each
// worktree's tests against its own server, since a server already on the port is reused.
const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 4182);
// Not `pnpm dev:workos`'s 4100, so the tests get their own emulator. PLAYWRIGHT_WORKOS_PORT works like PLAYWRIGHT_PORT.
const WORKOS_EMULATOR_PORT = Number(process.env.PLAYWRIGHT_WORKOS_PORT ?? 4183);
const WORKOS_EMULATOR_URL = `http://localhost:${WORKOS_EMULATOR_PORT}`;
const isCI = Boolean(process.env.CI);

/** The app's WorkOS settings under test: the emulator's API key, any client ID, and the emulator's URL. */
const APP_ENV_FOR_THE_EMULATOR = {
  WORKOS_API_KEY: "sk_test_default",
  WORKOS_CLIENT_ID: "client_emulator",
  WORKOS_API_URL: WORKOS_EMULATOR_URL,
};
/**
 * The build copies a local .dev.vars into build/server, where `vite preview` reads it. Replacing that copy points the
 * app at the test emulator, whatever a developer's .dev.vars says.
 */
const writeAppEnvForTheEmulator = `printf '%s\\n' ${Object.entries(APP_ENV_FOR_THE_EMULATOR)
  .map(([name, value]) => `'${name}=${value}'`)
  .join(" ")} > build/server/.dev.vars`;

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
      command: `pnpm build && ${writeAppEnvForTheEmulator} && pnpm exec vite preview --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: !isCI,
      timeout: 120_000,
    },
  ],
});
