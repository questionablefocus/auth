import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { createEmulator, type Emulator } from "@workos/emulate";
import type { TestProject } from "vitest/node";

/** The host Worker tests send requests to, so WorkOS may redirect back to it (as to `https://auth.test/callback/workos`). */
const TEST_ORIGIN_HOST = "auth.test";

/** Starts one WorkOS emulator, holding nothing, for the whole test run. test/support/setup.ts empties it before each test. */
export default async function startWorkOSEmulator(project: TestProject) {
  const emulator = await createEmulator({
    port: 0,
    allowedRedirectHosts: [TEST_ORIGIN_HOST],
    // Every test shares the emulator's one API key, so its default budget of 1,000 requests a minute would make a
    // growing suite flaky.
    requestsPerMinute: 1_000_000,
  });
  const resetServer = await startResetServer(emulator);

  project.provide("workosEmulatorUrl", emulator.url);
  project.provide("workosEmulatorResetUrl", `http://localhost:${(resetServer.address() as AddressInfo).port}/reset`);

  return async () => {
    await new Promise((resolve) => resetServer.close(resolve));
    await emulator.close();
  };
}

function startResetServer(emulator: Emulator): Promise<Server> {
  const server = createServer((request, response) => {
    if (request.method === "POST" && request.url === "/reset") {
      resetWithoutWarning(emulator);
      response.writeHead(204).end();
    } else {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, "localhost", () => resolve(server)));
}

/**
 * `reset()` warns, every time, that the emulator stops emitting `authentication.*` webhook events after a reset.
 * Nothing here receives WorkOS webhooks yet. When something does, its tests need a fresh emulator instead.
 */
function resetWithoutWarning(emulator: Emulator): void {
  const warn = console.warn;
  console.warn = () => {};
  try {
    emulator.reset();
  } finally {
    console.warn = warn;
  }
}
