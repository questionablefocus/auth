import { env } from "cloudflare:workers";
import { data } from "react-router";

/** The sign-in endpoints a browser calls, each limited separately per IP address (PLAN 1.4). */
type SignInEndpoint = "authorize" | "callback" | "check-email";

/**
 * Refuses the request (429) once this IP address has made too many requests to `endpoint` this minute. Social-only
 * sign-in leaves nothing to guess, so the limit only blunts floods.
 */
export async function requireWithinSignInRateLimit(request: Request, endpoint: SignInEndpoint): Promise<void> {
  const address = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const { success } = await env.SIGN_IN_REQUESTS.limit({ key: `${endpoint}:${address}` });
  if (!success) throw data("Too many sign-in requests from here just now. Try again in a minute.", { status: 429 });
}
