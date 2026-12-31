import { env, waitUntil } from "cloudflare:workers";

import { clearedHostCookie, CSRF_COOKIE } from "./cookies.server";
import { clearedSessionCookie, revokeSessionInCookie } from "./sessions.server";
import { bytesFromBase64Url } from "./tokens.server";
import { createWorkOSClient } from "./workos.server";

/**
 * Signs this browser out: revokes its session and, in the background, the WorkOS session it started. Returns the
 * cookies that clear the session and rotate the CSRF token.
 */
export async function signOutThisBrowser(request: Request): Promise<string[]> {
  const workosSessionId = await revokeSessionInCookie(request);
  if (workosSessionId) revokeWorkOSSessionInBackground(workosSessionId);
  return [clearedSessionCookie, clearedHostCookie(CSRF_COOKIE)];
}

/**
 * Ends the WorkOS session a sign-in started, after the response, if WorkOS still has it. Best-effort: we never refresh
 * WorkOS sessions, so it has usually expired already (PLAN 1.3).
 */
export function revokeWorkOSSessionInBackground(sessionId: string): void {
  const revoke = async () => createWorkOSClient(env).userManagement.revokeSession({ sessionId });
  waitUntil(
    revoke().catch((error: unknown) => {
      console.warn("Couldn't revoke the WorkOS session (it has usually expired already)", describeError(error));
    }),
  );
}

/** An error's kind, status and code, never its message, which can carry a person's email address. */
export function describeError(error: unknown): { name: string; status?: unknown; code?: unknown } {
  if (!(error instanceof Error)) return { name: typeof error };
  return {
    name: error.name,
    status: "status" in error ? error.status : undefined,
    code: "code" in error ? error.code : "error" in error ? error.error : undefined,
  };
}

/** The WorkOS session ID (`sid`) in the access token WorkOS just gave us over TLS, so no signature check is needed. */
export function workosSessionIdFrom(accessToken: string): string | null {
  try {
    const parts = accessToken.split(".");
    if (parts.length !== 3 || !parts[1]) return null;
    const payload = bytesFromBase64Url(parts[1]);
    if (!payload) return null;
    const claims: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
    return typeof claims === "object" && claims !== null && "sid" in claims && typeof claims.sid === "string"
      ? claims.sid
      : null;
  } catch {
    return null;
  }
}
