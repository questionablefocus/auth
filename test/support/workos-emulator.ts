import { type CreateUserOptions, type UpdateUserOptions, type User, WorkOS } from "@workos-inc/node";
import { inject } from "vitest";

/**
 * The tests' own client for the shared WorkOS emulator, as an admin would use the WorkOS API: separate from the
 * Worker's client, and with the emulator's key, so tests that change the Worker's WorkOS settings don't change it.
 */
const emulator = emulatorClient(new URL(inject("workosEmulatorUrl")));

function emulatorClient(url: URL): WorkOS {
  return new WorkOS({
    apiKey: "sk_test_default",
    clientId: "client_emulator",
    apiHostname: url.hostname,
    port: Number(url.port),
    https: url.protocol === "https:",
  });
}

/**
 * Adds a user to the shared WorkOS emulator, as if they had signed up already. Their email gets a unique suffix
 * (ada-<uuid>@example.com), so tests running in parallel never see each other's users.
 */
export function seedWorkOSUser({ email, ...user }: CreateUserOptions): Promise<User> {
  const [name, domain] = email.split("@");
  return emulator.userManagement.createUser({ ...user, email: `${name}-${crypto.randomUUID()}@${domain}` });
}

/** Changes the person's details at WorkOS, as if they had changed them at their provider. */
export async function updateWorkOSUser(changes: UpdateUserOptions): Promise<void> {
  await emulator.userManagement.updateUser(changes);
}

/**
 * Deletes the person's WorkOS user and creates a new one with the same email and name, as when someone deletes their
 * account at WorkOS and signs up again. Returns the new user.
 */
export async function recreateWorkOSUser(user: User): Promise<User> {
  await emulator.userManagement.deleteUser(user.id);
  return emulator.userManagement.createUser({
    email: user.email,
    firstName: user.firstName ?? undefined,
    lastName: user.lastName ?? undefined,
  });
}

/** The person's WorkOS sessions that haven't ended. */
export async function activeWorkOSSessionsOf(user: User) {
  const sessions = await emulator.userManagement.listSessions(user.id);
  return sessions.data.filter((session) => session.status === "active");
}

/**
 * The emulator's real refusal of a password sign-in by a user whose email isn't verified yet: an
 * `email_verification_required` error, with the code it emailed them.
 */
export async function emailVerificationRequiredFor(email: string, password: string) {
  const refusal = await emulator.userManagement.authenticateWithPassword({ email, password }).then(
    () => {
      throw new Error("The emulator signed in an unverified user without emailing a code");
    },
    (error: unknown) => error,
  );
  const { rawData } = refusal as { rawData?: { code?: string; email_verification_id?: string } };
  if (rawData?.code !== "email_verification_required" || !rawData.email_verification_id) throw refusal;
  const { code } = await emulator.userManagement.getEmailVerification(rawData.email_verification_id);
  return { refusal, code };
}
