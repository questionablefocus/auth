import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";

/**
 * Playwright's `test`, with each test's browser sending its own IP address (from the documentation range), so the
 * sign-in rate limits count each person separately, as they do in production and the Worker tests, rather than every
 * test sharing localhost's allowance. The local Worker reads `CF-Connecting-IP` from the request.
 */
export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, provide) => {
    await provide({ ...extraHTTPHeaders, "CF-Connecting-IP": randomDocumentationAddress() });
  },
});

/** A random IPv6 address in 2001:db8::/32, the range reserved for documentation. */
function randomDocumentationAddress(): string {
  const groups = Array.from(crypto.getRandomValues(new Uint16Array(6)), (group) => group.toString(16));
  return `2001:db8:${groups.join(":")}`;
}
