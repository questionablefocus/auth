import { defineConfig, devices } from "@playwright/test";

// Not Vite's default preview port, so it doesn't collide with the sibling projects (hiking 4173, dailies 4180) running
// locally, and not on the Fetch spec's blocked ports (4190 is), which Miniflare refuses. Set PLAYWRIGHT_PORT to run each
// worktree's tests against its own server, since a server already on the port is reused.
const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 4182);
const isCI = Boolean(process.env.CI);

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
  webServer: {
    command: `pnpm preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: !isCI,
    timeout: 120_000,
  },
});
