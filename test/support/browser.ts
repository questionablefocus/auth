import { exports } from "cloudflare:workers";

import { CookieJar } from "./cookie-jar";
import { attributesOf, textOf } from "./html";

/** The origin Worker tests send requests to. The WorkOS emulator may redirect back to it (test/global-setup.ts). */
export const TEST_ORIGIN = "https://auth.test";

/**
 * One person's browser, talking to the auth service: it keeps the cookies the service sets and sends them back,
 * and doesn't follow redirects, so tests can see where each response sends it. Each browser has its own IP address
 * (from the documentation range), so rate limits count each person separately, as they do in production.
 */
export class TestBrowser {
  #cookies = new CookieJar();

  /** The browser's IP address, as Cloudflare reports it to the Worker. */
  constructor(readonly ipAddress = randomDocumentationAddress()) {}

  /** Another browser, with its own IP address, holding a copy of this one's cookies, as someone replaying them would. */
  clone(): TestBrowser {
    const copy = new TestBrowser();
    copy.#cookies = this.#cookies.copy();
    return copy;
  }

  async get(pathOrUrl: string): Promise<Response> {
    return this.#send(pathOrUrl, { method: "GET" });
  }

  /** Submits a form, as a page on this site would unless `headers` say otherwise. */
  async post(path: string, fields: Record<string, string>, headers?: HeadersInit): Promise<Response> {
    const postHeaders = new Headers(headers);
    if (!postHeaders.has("Sec-Fetch-Site")) postHeaders.set("Sec-Fetch-Site", "same-origin");
    return this.#send(path, { method: "POST", body: new URLSearchParams(fields), headers: postHeaders });
  }

  async #send(pathOrUrl: string, init: RequestInit): Promise<Response> {
    const url = new URL(pathOrUrl, TEST_ORIGIN);
    // Its cookies are the service's, so they must never go anywhere else.
    if (url.origin !== TEST_ORIGIN) throw new Error(`A TestBrowser only talks to ${TEST_ORIGIN}, not ${url.origin}`);
    const headers = new Headers(init.headers);
    headers.set("CF-Connecting-IP", this.ipAddress);
    const cookies = this.#cookies.header();
    if (cookies) headers.set("Cookie", cookies);
    const response = await exports.default.fetch(url, { ...init, headers, redirect: "manual" });
    this.acceptCookies(response.headers.getSetCookie());
    return response;
  }

  /** Keeps cookies as if the service had just sent these `Set-Cookie` headers. */
  acceptCookies(setCookies: string[]): void {
    this.#cookies.accept(setCookies);
  }
}

/**
 * A random IPv6 address in 2001:db8::/32, the range reserved for documentation, so it's a sender of its own to the
 * rate limits (which count an IPv6 /64 as one). Random rather than counted, since each test file counts afresh.
 */
export function randomDocumentationAddress(): string {
  const groups = Array.from(crypto.getRandomValues(new Uint16Array(6)), (group) => group.toString(16));
  return `2001:db8:${groups.join(":")}`;
}

/** The value of the hidden form field `name` on a page. */
export async function hiddenFieldValue(page: Response, name: string): Promise<string> {
  const [value] = await attributesOf(await page.text(), `input[type="hidden"][name="${name}"]`, "value");
  if (typeof value !== "string") throw new Error(`The page has no hidden "${name}" field`);
  return value;
}

/** A page's text, as a reader sees it. */
export async function pageText(page: Response): Promise<string> {
  return textOf(await page.text(), "main");
}
