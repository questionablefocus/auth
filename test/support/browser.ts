import { exports } from "cloudflare:workers";

import { attributesOf, textOf } from "./html";

/** The origin Worker tests send requests to. The WorkOS emulator may redirect back to it (test/global-setup.ts). */
export const TEST_ORIGIN = "https://auth.test";

/**
 * One person's browser, talking to the auth service: it keeps the cookies the service sets and sends them back,
 * and doesn't follow redirects, so tests can see where each response sends it. Each browser has its own IP address
 * (from the documentation range), so rate limits count each person separately, as they do in production.
 */
export class TestBrowser {
  readonly #cookies = new Map<string, string>();

  /** The browser's IP address, as Cloudflare reports it to the Worker. */
  constructor(readonly ipAddress = randomDocumentationAddress()) {}

  async get(pathOrUrl: string): Promise<Response> {
    return this.#send(pathOrUrl, { method: "GET" });
  }

  /** Submits a form, as a page on this site would unless `headers` say otherwise. */
  async post(path: string, fields: Record<string, string>, headers?: HeadersInit): Promise<Response> {
    return this.#send(path, { method: "POST", body: new URLSearchParams(fields), headers });
  }

  cookie(name: string): string | undefined {
    return this.#cookies.get(name);
  }

  /** Puts a cookie in the browser, as if the service had set it earlier. */
  setCookie(name: string, value: string): void {
    this.#cookies.set(name, value);
  }

  async #send(pathOrUrl: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("CF-Connecting-IP", this.ipAddress);
    if (this.#cookies.size > 0) {
      headers.set("Cookie", Array.from(this.#cookies, ([name, value]) => `${name}=${value}`).join("; "));
    }
    const response = await exports.default.fetch(new URL(pathOrUrl, TEST_ORIGIN), {
      ...init,
      headers,
      redirect: "manual",
    });
    this.acceptCookies(response.headers.getSetCookie());
    return response;
  }

  /** Keeps cookies as if the service had just sent these `Set-Cookie` headers. */
  acceptCookies(setCookies: string[]): void {
    for (const setCookie of setCookies) {
      const [pair = "", ...attributes] = setCookie.split(";");
      const [name = "", ...value] = pair.trim().split("=");
      const expired = attributes.some((attribute) => attribute.trim().toLowerCase() === "max-age=0");
      if (expired) this.#cookies.delete(name);
      else this.#cookies.set(name, value.join("="));
    }
  }
}

/** A random IPv6 address in 2001:db8::/32, the range reserved for documentation. */
function randomDocumentationAddress(): string {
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
