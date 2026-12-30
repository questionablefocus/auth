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

  accept(setCookies: string[]): void {
    for (const setCookie of setCookies) {
      const [pair = "", ...attributes] = setCookie.split(";");
      const [name = "", ...value] = pair.trim().split("=");
      const expired = attributes.some((attribute) => attribute.trim().toLowerCase() === "max-age=0");
      if (expired) this.#cookies.delete(name);
      else this.#cookies.set(name, value.join("="));
    }
  }
}
