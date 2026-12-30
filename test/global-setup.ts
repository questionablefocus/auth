import { createEmulator } from "@workos/emulate";
import type { TestProject } from "vitest/node";

/** The host Worker tests send requests to, so WorkOS may redirect back to it (as to `https://auth.test/callback/workos`). */
const TEST_ORIGIN_HOST = "auth.test";

/**
 * Starts one WorkOS emulator for the whole test run, shared by every test file. It's never emptied: each test seeds
 * its own uniquely named users (test/support/workos-emulator.ts), so tests mustn't assert on what else it holds.
 */
export default async function startWorkOSEmulator(project: TestProject) {
  const emulator = await createEmulator({
    port: 0,
    allowedRedirectHosts: [TEST_ORIGIN_HOST],
    // Every test shares the emulator's one API key, so its default budget of 1,000 requests a minute would make a
    // growing suite flaky.
    requestsPerMinute: 1_000_000,
  });
  project.provide("workosEmulatorUrl", emulator.url);
  return () => emulator.close();
}
