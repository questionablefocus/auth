/**
 * A fake auth service for apps' tests, so they needn't run the real one and the WorkOS emulator. It serves the same
 * endpoints at the same paths (discovery, JWKS, `/authorize`, `/token`, `/revoke`, `/sign-out`), signs ID tokens with
 * a key it makes for itself, and signs in a test person without asking. A `fetch` handler of Web APIs only, so it runs
 * in Node (see `./node.ts`, for Playwright and Vitest's global setup) or in a Worker. Never deploy it: anyone can sign
 * in as anyone.
 */

export interface FakeIssuerApp {
  clientId: string;
  clientSecret: string;
  /** The app's callback URLs, matched exactly, as the auth service's registry does. */
  redirectUris: string[];
}

/** Someone the fake issuer signs in. */
export interface TestPerson {
  email: string;
  /** Defaults to a ULID-shaped ID made from the email, so the same person always gets the same account. */
  accountId?: string;
  name?: string | null;
  picture?: string | null;
  emailVerified?: boolean;
}

export interface FakeIssuerOptions {
  /** The origin it's reached at, such as `http://localhost:4199`: the `issuer` the client is given. */
  issuer: string;
  apps: FakeIssuerApp[];
  /** Who `/authorize` signs in, unless its `login_hint` names someone else (by email). */
  person?: TestPerson;
}

export interface FakeIssuer {
  readonly issuer: string;
  fetch(request: Request): Promise<Response>;
  /** Ends every session, as "Sign out of all apps" does: apps find out at their next refresh. */
  signOutEverywhere(): void;
}

const DEFAULT_PERSON: TestPerson = { email: "test-person@example.com", name: "Test Person" };
const TOKEN_LIFETIME_SECONDS = 300;
const CODE_LIFETIME_MS = 60_000;
/** Like the auth service, a refresh token just replaced still works for 30 seconds, for concurrent refreshes. */
const REFRESH_GRACE_MS = 30_000;

interface IssuedCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string | null;
  person: Required<TestPerson>;
  expiresAt: number;
}

interface IssuedRefreshToken {
  clientId: string;
  person: Required<TestPerson>;
  replacedBy?: { token: string; at: number };
}

export function createFakeIssuer(options: FakeIssuerOptions): FakeIssuer {
  const issuer = new URL(options.issuer).origin;
  const apps = new Map(options.apps.map((app) => [app.clientId, app]));
  const codes = new Map<string, IssuedCode>();
  const refreshTokens = new Map<string, IssuedRefreshToken>();
  let signingKey: Promise<SigningKey> | undefined;
  const key = () => (signingKey ??= newSigningKey());

  async function authorize(url: URL): Promise<Response> {
    const query = url.searchParams;
    const app = apps.get(query.get("client_id") ?? "");
    const redirectUri = query.get("redirect_uri") ?? "";
    if (!app || !app.redirectUris.includes(redirectUri)) {
      return new Response("This sign-in link isn't right: unknown app or callback", { status: 400 });
    }
    const back = new URL(redirectUri);
    back.searchParams.set("state", query.get("state") ?? "");
    const codeChallenge = query.get("code_challenge");
    if (query.get("response_type") !== "code" || query.get("code_challenge_method") !== "S256" || !codeChallenge) {
      back.searchParams.set("error", "invalid_request");
      return redirect(back.href);
    }
    const code = randomToken();
    codes.set(code, {
      clientId: app.clientId,
      redirectUri,
      codeChallenge,
      nonce: query.get("nonce"),
      person: await completePerson(query.has("login_hint") ? { email: query.get("login_hint") ?? "" } : options.person),
      expiresAt: Date.now() + CODE_LIFETIME_MS,
    });
    back.searchParams.set("code", code);
    return redirect(back.href);
  }

  async function token(request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    const app = authenticatedApp(request, form);
    if (!app) return oauthError("invalid_client", 401);
    if (form.get("grant_type") === "authorization_code") {
      const code = form.get("code") ?? "";
      const issued = codes.get(code);
      codes.delete(code);
      const verifier = form.get("code_verifier") ?? "";
      if (
        !issued ||
        issued.expiresAt < Date.now() ||
        issued.clientId !== app.clientId ||
        issued.redirectUri !== form.get("redirect_uri") ||
        issued.codeChallenge !== (await sha256Base64Url(verifier))
      ) {
        return oauthError("invalid_grant");
      }
      return tokens(app.clientId, issued.person, issued.nonce, newRefreshToken(app.clientId, issued.person));
    }
    if (form.get("grant_type") === "refresh_token") {
      const presented = form.get("refresh_token") ?? "";
      const issued = refreshTokens.get(presented);
      if (!issued || issued.clientId !== app.clientId) return oauthError("invalid_grant");
      if (issued.replacedBy) {
        if (Date.now() - issued.replacedBy.at > REFRESH_GRACE_MS) return oauthError("invalid_grant");
        return tokens(app.clientId, issued.person, null, issued.replacedBy.token);
      }
      const replacement = newRefreshToken(app.clientId, issued.person);
      issued.replacedBy = { token: replacement, at: Date.now() };
      return tokens(app.clientId, issued.person, null, replacement);
    }
    return oauthError("unsupported_grant_type");
  }

  async function revoke(request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    const app = authenticatedApp(request, form);
    if (!app) return oauthError("invalid_client", 401);
    const issued = refreshTokens.get(form.get("token") ?? "");
    if (issued?.clientId === app.clientId) {
      refreshTokens.delete(form.get("token") ?? "");
      if (issued.replacedBy) refreshTokens.delete(issued.replacedBy.token);
    }
    return new Response(null, { status: 200 });
  }

  /** Signs out of every app straight away (the real one asks first), and goes back to the app's home page. */
  function signOut(url: URL): Response {
    const app = apps.get(url.searchParams.get("client_id") ?? "");
    const back = url.searchParams.get("post_logout_redirect_uri") ?? "";
    const homePages = app?.redirectUris.map((redirectUri) => new URL("/", redirectUri).href) ?? [];
    if (!homePages.includes(back)) return new Response("This sign-out link isn't right", { status: 400 });
    refreshTokens.clear();
    const destination = new URL(back);
    if (url.searchParams.has("state")) destination.searchParams.set("state", url.searchParams.get("state") ?? "");
    return redirect(destination.href);
  }

  /** The app named and authenticated by HTTP Basic (RFC 6749 2.3.1) or by `client_id` and `client_secret` in the form. */
  function authenticatedApp(request: Request, form: URLSearchParams): FakeIssuerApp | null {
    const basic = request.headers.get("Authorization")?.match(/^Basic ([A-Za-z0-9+/=]+)$/i)?.[1];
    const [clientId, clientSecret] = basic
      ? atob(basic)
          .split(":")
          .map((part) => decodeURIComponent(part.replaceAll("+", " ")))
      : [form.get("client_id"), form.get("client_secret")];
    const app = apps.get(clientId ?? "");
    return app && app.clientSecret === clientSecret ? app : null;
  }

  function newRefreshToken(clientId: string, person: Required<TestPerson>): string {
    const refreshToken = randomToken();
    refreshTokens.set(refreshToken, { clientId, person });
    return refreshToken;
  }

  async function tokens(clientId: string, person: Required<TestPerson>, nonce: string | null, refreshToken: string) {
    const now = Math.floor(Date.now() / 1000);
    const idToken = await signJwt(await key(), {
      iss: issuer,
      sub: person.accountId,
      aud: clientId,
      iat: now,
      exp: now + TOKEN_LIFETIME_SECONDS,
      email: person.email,
      email_verified: person.emailVerified,
      ...(person.name === null ? {} : { name: person.name }),
      ...(person.picture === null ? {} : { picture: person.picture }),
      ...(nonce === null ? {} : { nonce }),
    });
    return Response.json(
      {
        access_token: randomToken(),
        token_type: "Bearer",
        expires_in: TOKEN_LIFETIME_SECONDS,
        id_token: idToken,
        refresh_token: refreshToken,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  return {
    issuer,
    signOutEverywhere: () => refreshTokens.clear(),
    async fetch(request) {
      const url = new URL(request.url);
      const route = `${request.method} ${url.pathname}`;
      if (route === "GET /.well-known/openid-configuration") return Response.json(discovery(issuer));
      if (route === "GET /.well-known/jwks.json") return Response.json({ keys: [(await key()).publicJwk] });
      if (route === "GET /authorize") return authorize(url);
      if (route === "POST /token") return token(request);
      if (route === "POST /revoke") return revoke(request);
      if (route === "GET /sign-out") return signOut(url);
      return new Response("Not found", { status: 404 });
    },
  };
}

function discovery(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    revocation_endpoint: `${issuer}/revoke`,
    end_session_endpoint: `${issuer}/sign-out`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    id_token_signing_alg_values_supported: ["ES256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
    subject_types_supported: ["public"],
    scopes_supported: ["openid", "email", "profile"],
  };
}

async function completePerson(person: TestPerson = DEFAULT_PERSON): Promise<Required<TestPerson>> {
  return {
    email: person.email,
    accountId: person.accountId ?? (await ulidShapedIdFor(person.email)),
    name: person.name ?? null,
    picture: person.picture ?? null,
    emailVerified: person.emailVerified ?? true,
  };
}

/** 26 Crockford base32 characters from the email's hash, shaped like the auth service's ULID account IDs. */
async function ulidShapedIdFor(email: string): Promise<string> {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email)));
  // The first character carries only 3 bits in a ULID, so it's 0–7.
  return Array.from(hash.slice(0, 26), (byte, index) => alphabet[index === 0 ? byte % 8 : byte % 32]).join("");
}

interface SigningKey {
  privateKey: CryptoKey;
  publicJwk: JsonWebKey & { kid: string };
}

async function newSigningKey(): Promise<SigningKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateKey: pair.privateKey, publicJwk: { kty, crv, x, y, alg: "ES256", use: "sig", kid: randomToken() } };
}

async function signJwt(key: SigningKey, payload: Record<string, unknown>): Promise<string> {
  const header = { alg: "ES256", typ: "JWT", kid: key.publicJwk.kid };
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64Url(new Uint8Array(signature))}`;
}

function oauthError(error: string, status = 400): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location } });
}

function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256Base64Url(text: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

function base64UrlJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
