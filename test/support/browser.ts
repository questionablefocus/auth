import { exports } from "cloudflare:workers";

/** The origin Worker tests send requests to. The WorkOS emulator may redirect back to it (test/global-setup.ts). */
export const TEST_ORIGIN = "https://auth.test";

/**
 * One person's browser, talking to the auth service: it keeps the cookies the service sets and sends them back,
 * and doesn't follow redirects, so tests can see where each response sends it.
 */
export class TestBrowser {
  readonly #cookies = new Map<string, string>();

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
    if (this.#cookies.size > 0) {
      headers.set("Cookie", Array.from(this.#cookies, ([name, value]) => `${name}=${value}`).join("; "));
    }
    const response = await exports.default.fetch(new URL(pathOrUrl, TEST_ORIGIN), {
      ...init,
      headers,
      redirect: "manual",
    });
    this.#keepCookies(response);
    return response;
  }

  #keepCookies(response: Response): void {
    for (const setCookie of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = setCookie.split(";");
      const [name = "", ...value] = pair.trim().split("=");
      const expired = attributes.some((attribute) => attribute.trim().toLowerCase() === "max-age=0");
      if (expired) this.#cookies.delete(name);
      else this.#cookies.set(name, value.join("="));
    }
  }
}

/** The value of the hidden form field `name` on a page. */
export async function hiddenFieldValue(page: Response, name: string): Promise<string> {
  let value: string | null = null;
  await new HTMLRewriter()
    .on(`input[type="hidden"][name="${name}"]`, {
      element(input) {
        value ??= input.getAttribute("value");
      },
    })
    .transform(page)
    .text();
  if (value === null) throw new Error(`The page has no hidden "${name}" field`);
  return value;
}

/** A page's text, as a reader sees it. */
export async function pageText(page: Response): Promise<string> {
  let text = "";
  await new HTMLRewriter()
    .on("main", {
      text(chunk) {
        text += chunk.text;
      },
    })
    .on("main *", {
      element() {
        text += " ";
      },
    })
    .transform(page)
    .text();
  return text
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll(/\s+/g, " ")
    .trim();
}
