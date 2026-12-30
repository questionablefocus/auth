import type { CreateUserOptions, User } from "@workos-inc/node";
import { env } from "cloudflare:workers";

import { createWorkOSClient } from "~/lib/workos.server";

/**
 * Adds a user to the shared WorkOS emulator, as if they had signed up already. Their email gets a unique suffix
 * (ada-<uuid>@example.com), so tests running in parallel never see each other's users.
 */
export function seedWorkOSUser({ email, ...user }: CreateUserOptions): Promise<User> {
  const [name, domain] = email.split("@");
  return createWorkOSClient(env).userManagement.createUser({
    ...user,
    email: `${name}-${crypto.randomUUID()}@${domain}`,
  });
}
