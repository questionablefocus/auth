import { env } from "cloudflare:workers";
import { data } from "react-router";

/** Rate-limit window in seconds (matches `wrangler.jsonc` `period`). */
const RATE_LIMIT_WINDOW_SECONDS = 60;

/** Headers for every 429: when the sender may try again. */
export const RATE_LIMITED_HEADERS = { "Retry-After": String(RATE_LIMIT_WINDOW_SECONDS) };

/**
 * The rate limit each endpoint counts against (PLAN 1.4). Browser sign-in endpoints get `SIGN_IN_REQUESTS`; the
 * endpoints app servers call get the higher `APP_SERVER_REQUESTS`, since an app refreshes and checks tokens far more
 * often than a person starts signing in.
 */
const RATE_LIMITER_FOR = {
  "sign-in": "SIGN_IN_REQUESTS",
  authorize: "SIGN_IN_REQUESTS",
  callback: "SIGN_IN_REQUESTS",
  "check-email": "SIGN_IN_REQUESTS",
  "sign-out": "SIGN_IN_REQUESTS",
  token: "APP_SERVER_REQUESTS",
  revoke: "APP_SERVER_REQUESTS",
  userinfo: "APP_SERVER_REQUESTS",
} as const satisfies Record<string, "SIGN_IN_REQUESTS" | "APP_SERVER_REQUESTS">;

export type RateLimitedEndpoint = keyof typeof RATE_LIMITER_FOR;

/**
 * Whether the request's sender is still within this minute's requests to `endpoint`, counted separately for each
 * endpoint. Social-only sign-in leaves nothing to guess, so the limits only blunt floods (each starting a sign-in
 * writes to D1, for example).
 */
export async function isWithinRateLimit(request: Request, endpoint: RateLimitedEndpoint): Promise<boolean> {
  const sender = senderOf(request.headers.get("CF-Connecting-IP"));
  const { success } = await env[RATE_LIMITER_FOR[endpoint]].limit({ key: `${endpoint}:${sender}` });
  return success;
}

/** For pages: refuses the request (429) once its sender is over the limit. */
export async function requireWithinRateLimit(request: Request, endpoint: RateLimitedEndpoint): Promise<void> {
  if (!(await isWithinRateLimit(request, endpoint))) {
    throw data("Too many sign-in requests from here just now. Try again in a minute.", {
      status: 429,
      headers: RATE_LIMITED_HEADERS,
    });
  }
}

/**
 * Who sent a request, for counting: an IPv4 address (including IPv4-mapped IPv6 addresses in dotted or hex form), or
 * an IPv6 address's /64 network, since anyone with one IPv6 address normally has the whole /64 to rotate through.
 */
function senderOf(address: string | null): string {
  const cleaned = address?.trim().replace(/%.*$/, "");
  if (!cleaned) return "unknown";
  if (!cleaned.includes(":")) return cleaned;
  const groups = ipv6Groups(cleaned);
  if (!groups) return cleaned.toLowerCase();
  const [high = 0, low = 0] = groups.slice(6);
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}

/**
 * An IPv6 address's eight 16-bit groups, or null if malformed. The URL parser normalizes it first (case, leading
 * zeros, a dotted IPv4 tail), leaving only hex groups and at most one `::` to expand.
 */
function ipv6Groups(address: string): number[] | null {
  let normalized: string;
  try {
    normalized = new URL(`http://[${address}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head = "", tail] = normalized.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? [] : Array.from({ length: 8 - headGroups.length - tailGroups.length }, () => "0");
  return [...headGroups, ...zeros, ...tailGroups].map((group) => Number.parseInt(group, 16));
}
