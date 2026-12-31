import { env } from "cloudflare:workers";
import { data } from "react-router";

/** The sign-in endpoints, each limited separately per sender (PLAN 1.4). */
type SignInEndpoint =
  | "sign-in"
  | "sign-out"
  | "authorize"
  | "callback"
  | "check-email"
  | "token"
  | "revoke"
  | "userinfo";

/**
 * Whether the request's sender is still within this minute's requests to `endpoint`. Social-only sign-in leaves
 * nothing to guess, so the limit only blunts floods (each starting a sign-in writes to D1, for example).
 */
export async function isWithinSignInRateLimit(request: Request, endpoint: SignInEndpoint): Promise<boolean> {
  const sender = senderOf(request.headers.get("CF-Connecting-IP"));
  const { success } = await env.SIGN_IN_REQUESTS.limit({ key: `${endpoint}:${sender}` });
  return success;
}

/** For pages: refuses the request (429) once its sender is over the limit. */
export async function requireWithinSignInRateLimit(request: Request, endpoint: SignInEndpoint): Promise<void> {
  if (!(await isWithinSignInRateLimit(request, endpoint))) {
    throw data("Too many sign-in requests from here just now. Try again in a minute.", { status: 429 });
  }
}

/**
 * Who sent a request, for counting: an IPv4 address, or an IPv6 address's /64 network, since anyone with one IPv6
 * address normally has the whole /64 to rotate through.
 */
function senderOf(address: string | null): string {
  if (!address) return "unknown";
  // IPv4, including an IPv4-mapped IPv6 address (::ffff:192.0.2.1), counts as itself.
  if (!address.includes(":") || address.includes(".")) return address;
  return `${expandedIpv6(address).slice(0, 4).join(":")}::/64`;
}

/** An IPv6 address's eight groups, with `::` expanded. */
function expandedIpv6(address: string): string[] {
  const [head = "", tail] = address.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? [] : Array.from({ length: 8 - headGroups.length - tailGroups.length }, () => "0");
  return [...headGroups, ...zeros, ...tailGroups];
}
