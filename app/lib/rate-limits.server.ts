import { env } from "cloudflare:workers";
import { data } from "react-router";

/** Rate-limit window in seconds (matches `wrangler.jsonc` `period`), sent as `Retry-After` on 429s. */
export const RATE_LIMIT_WINDOW_SECONDS = 60;

type BrowserSignInEndpoint = "sign-in" | "authorize" | "callback" | "check-email" | "sign-out";
type AppServerRateLimitEndpoint = "token" | "revoke" | "userinfo";

/** The sign-in and app-server endpoints, each limited separately per sender (PLAN 1.4). */
type SignInEndpoint = BrowserSignInEndpoint | AppServerRateLimitEndpoint;

const APP_SERVER_ENDPOINTS: ReadonlySet<SignInEndpoint> = new Set(["token", "revoke", "userinfo"]);
const IPV6_GROUP_PATTERN = /^[0-9a-fA-F]{1,4}$/;
const IPV4_OCTET_PATTERN = /^(0|[1-9]\d{0,2})$/;

/**
 * Whether the request's sender is still within this minute's requests to `endpoint`. Social-only sign-in leaves
 * nothing to guess, so the limit only blunts floods (each starting a sign-in writes to D1, for example).
 */
export async function isWithinSignInRateLimit(request: Request, endpoint: SignInEndpoint): Promise<boolean> {
  const sender = senderOf(request.headers.get("CF-Connecting-IP"));
  const limiter = APP_SERVER_ENDPOINTS.has(endpoint) ? env.APP_SERVER_REQUESTS : env.SIGN_IN_REQUESTS;
  const { success } = await limiter.limit({ key: `${endpoint}:${sender}` });
  return success;
}

/** For pages: refuses the request (429) once its sender is over the limit. */
export async function requireWithinSignInRateLimit(request: Request, endpoint: SignInEndpoint): Promise<void> {
  if (!(await isWithinSignInRateLimit(request, endpoint))) {
    throw data("Too many sign-in requests from here just now. Try again in a minute.", {
      status: 429,
      headers: { "Retry-After": String(RATE_LIMIT_WINDOW_SECONDS) },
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
  const groups = expandedIpv6(cleaned);
  if (!groups) return cleaned.toLowerCase();
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`;
  }
  return `${[g0, g1, g2, g3].map((group) => group.toString(16)).join(":")}::/64`;
}

type Ipv6Groups = [number, number, number, number, number, number, number, number];

/** An IPv6 address's eight 16-bit groups, with `::` and any embedded IPv4 tail expanded, or null if malformed. */
function expandedIpv6(address: string): Ipv6Groups | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const [headText = "", tailText] = halves;
  const head = parseIpv6Groups(headText, tailText === undefined);
  if (!head) return null;
  if (tailText === undefined) return asEightGroups(head);
  const tail = parseIpv6Groups(tailText, true);
  if (!tail || head.length + tail.length >= 8) return null;
  const zeros = Array.from({ length: 8 - head.length - tail.length }, () => 0);
  return asEightGroups([...head, ...zeros, ...tail]);
}

function parseIpv6Groups(segment: string, allowIpv4Tail: boolean): number[] | null {
  if (!segment) return [];
  const parts = segment.split(":");
  const groups: number[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part === undefined) return null;
    const isLast = index === parts.length - 1;
    if (allowIpv4Tail && isLast && part.includes(".")) {
      const ipv4Groups = parseIpv4ToGroups(part);
      if (!ipv4Groups) return null;
      groups.push(...ipv4Groups);
      continue;
    }
    if (!IPV6_GROUP_PATTERN.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function parseIpv4ToGroups(address: string): [number, number] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!IPV4_OCTET_PATTERN.test(part)) return null;
    const octet = Number.parseInt(part, 10);
    if (octet > 255) return null;
    octets.push(octet);
  }
  const [o0, o1, o2, o3] = octets;
  if (o0 === undefined || o1 === undefined || o2 === undefined || o3 === undefined) return null;
  return [(o0 << 8) | o1, (o2 << 8) | o3];
}

function asEightGroups(groups: number[]): Ipv6Groups | null {
  if (groups.length !== 8) return null;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (
    g0 === undefined ||
    g1 === undefined ||
    g2 === undefined ||
    g3 === undefined ||
    g4 === undefined ||
    g5 === undefined ||
    g6 === undefined ||
    g7 === undefined
  ) {
    return null;
  }
  return [g0, g1, g2, g3, g4, g5, g6, g7];
}
