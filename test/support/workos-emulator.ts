import type { CreateUserOptions, User } from "@workos-inc/node";
import { env } from "cloudflare:workers";
import { inject } from "vitest";

import { createWorkOSClient } from "~/lib/workos.server";

/** Empties the WorkOS emulator, so each test starts with no users. test/support/setup.ts runs it before every test. */
export async function resetWorkOSEmulator(): Promise<void> {
  const response = await fetch(inject("workosEmulatorResetUrl"), { method: "POST" });
  if (!response.ok) throw new Error(`Couldn't reset the WorkOS emulator: HTTP ${response.status}`);
}

/** Adds a user to the WorkOS emulator, as if they had signed up already. */
export function seedWorkOSUser(user: CreateUserOptions): Promise<User> {
  return createWorkOSClient(env).userManagement.createUser(user);
}
