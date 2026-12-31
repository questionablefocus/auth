import { exports } from "cloudflare:workers";
import { describe, expect, inject, it } from "vitest";

import { randomDocumentationAddress, TEST_ORIGIN } from "./support/browser";
import { waitForTimeInThisRateLimitMinute } from "./support/rate-limits";

/** The tests' limits (vitest.config.ts): browser sign-in endpoints get one, the endpoints app servers call another. */
const { signInRequests, appServerRequests } = inject("rateLimits");

type Route = [method: string, path: string];

/** Each rate-limited endpoint, its limit, and every route that counts against it. */
const RATE_LIMITED_ENDPOINTS: { endpoint: string; limit: number; routes: [Route, ...Route[]] }[] = [
  {
    endpoint: "authorize",
    limit: signInRequests,
    routes: [
      ["GET", "/authorize"],
      ["POST", "/authorize"],
    ],
  },
  { endpoint: "sign-in", limit: signInRequests, routes: [["POST", "/sign-in"]] },
  { endpoint: "callback", limit: signInRequests, routes: [["GET", "/callback/workos"]] },
  { endpoint: "check-email", limit: signInRequests, routes: [["POST", "/check-email"]] },
  // The dashboard's "Sign out of <app>" posts to the account page.
  {
    endpoint: "sign-out",
    limit: signInRequests,
    routes: [
      ["POST", "/sign-out"],
      ["POST", "/?index"],
    ],
  },
  { endpoint: "token", limit: appServerRequests, routes: [["POST", "/token"]] },
  { endpoint: "revoke", limit: appServerRequests, routes: [["POST", "/revoke"]] },
  {
    endpoint: "userinfo",
    limit: appServerRequests,
    routes: [
      ["GET", "/userinfo"],
      ["POST", "/userinfo"],
    ],
  },
];

describe("rate limits", () => {
  it.each(RATE_LIMITED_ENDPOINTS)(
    "refuse a sender's requests to $endpoint over the minute's limit, counting each sender and endpoint separately",
    async ({ endpoint, limit, routes }) => {
      await waitForTimeInThisRateLimitMinute();
      const sender = randomDocumentationAddress();
      const allowed = await Promise.all(
        Array.from({ length: limit }, async (_, index) => send(sender, routes[index % routes.length] ?? routes[0])),
      );

      const refused = await Promise.all(routes.map(async (route) => send(sender, route)));
      const otherEndpoints = RATE_LIMITED_ENDPOINTS.filter((other) => other.endpoint !== endpoint);
      const toOtherEndpoints = await Promise.all(otherEndpoints.map(async (other) => send(sender, other.routes[0])));
      const fromAnotherSender = await send(randomDocumentationAddress(), routes[0]);

      expect(statuses(allowed)).not.toContain(429);
      expect(statuses(refused)).toEqual(routes.map(() => 429));
      for (const response of refused) expect(response.headers.get("Retry-After")).toBe("60");
      expect(statuses(toOtherEndpoints)).not.toContain(429);
      expect(fromAnotherSender.status).not.toBe(429);
    },
  );

  it("count an IPv6 /64 network as one sender across case, leading zeros and zone suffixes", async () => {
    await waitForTimeInThisRateLimitMinute();
    await useUpTheAuthorizeLimit("2001:0DB8:0001:0002:3:4:5:6%eth0");

    expect((await send("2001:db8:1:2::9", ["GET", "/authorize"])).status).toBe(429);
  });

  it("count dotted and hex IPv4-mapped IPv6 addresses as the same IPv4 sender", async () => {
    await waitForTimeInThisRateLimitMinute();
    await useUpTheAuthorizeLimit("192.0.2.50");

    const dottedMapped = await send("::ffff:192.0.2.50", ["GET", "/authorize"]);
    const hexMapped = await send("::ffff:c000:0232", ["GET", "/authorize"]);

    expect([dottedMapped.status, hexMapped.status]).toEqual([429, 429]);
  });
});

/** A bare request from `sender`'s IP address: no cookies, form or credentials, which the limit is checked before. */
async function send(sender: string, [method, path]: Route): Promise<Response> {
  return exports.default.fetch(`${TEST_ORIGIN}${path}`, {
    method,
    headers: { "CF-Connecting-IP": sender },
    redirect: "manual",
  });
}

function statuses(responses: Response[]): number[] {
  return responses.map((response) => response.status);
}

async function useUpTheAuthorizeLimit(sender: string): Promise<void> {
  const responses = await Promise.all(
    Array.from({ length: signInRequests }, async () => send(sender, ["GET", "/authorize"])),
  );
  expect(statuses(responses)).not.toContain(429);
}
