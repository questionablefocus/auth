/** A `Set-Cookie` header, read as a browser reads it: attribute names in lower case, valueless ones as "". */
export interface SetCookie {
  name: string;
  value: string;
  attributes: Map<string, string>;
}

export function parseSetCookie(setCookie: string): SetCookie {
  const [pair = "", ...attributes] = setCookie.split(";");
  const [name = "", ...value] = pair.trim().split("=");
  return {
    name,
    value: value.join("="),
    attributes: new Map(
      attributes.map((attribute) => {
        const [attributeName = "", ...attributeValue] = attribute.trim().split("=");
        return [attributeName.toLowerCase(), attributeValue.join("=")];
      }),
    ),
  };
}

/** Whether a browser forgets the cookie at once: a `Max-Age` of zero or less, or an `Expires` in the past. */
function clears({ attributes }: SetCookie): boolean {
  const maxAge = attributes.get("max-age");
  if (maxAge !== undefined) return Number(maxAge) <= 0;
  const expires = attributes.get("expires");
  return expires !== undefined && Date.parse(expires) <= Date.now();
}

/** A browser's cookies for one site: it keeps what `Set-Cookie` headers set, and forgets what they clear. */
export class CookieJar {
  readonly #cookies = new Map<string, string>();

  /** The `Cookie` header the browser sends, if it holds any. */
  header(): string | undefined {
    if (this.#cookies.size === 0) return undefined;
    return Array.from(this.#cookies, ([name, value]) => `${name}=${value}`).join("; ");
  }

  get(name: string): string | undefined {
    return this.#cookies.get(name);
  }

  set(name: string, value: string): void {
    this.#cookies.set(name, value);
  }

  /** Another jar holding the same cookies, which changes separately from now on. */
  copy(): CookieJar {
    const copy = new CookieJar();
    for (const [name, value] of this.#cookies) copy.set(name, value);
    return copy;
  }

  accept(setCookies: string[]): void {
    for (const cookie of setCookies.map(parseSetCookie)) {
      if (clears(cookie)) this.#cookies.delete(cookie.name);
      else this.#cookies.set(cookie.name, cookie.value);
    }
  }
}
