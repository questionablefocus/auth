import { env } from "cloudflare:workers";

import { appEnvironmentFrom, findApp, type RegisteredApp } from "~/apps";

import { oauthErrorResponse } from "./oauth-errors.server";
import { isWithinRateLimit, RATE_LIMITED_HEADERS, type RateLimitedEndpoint } from "./rate-limits.server";
import { tokensMatch } from "./tokens.server";

/** How an app's server authenticates to /token and /revoke, as discovery advertises. */
export const CLIENT_AUTHENTICATION_METHODS = ["client_secret_basic", "client_secret_post"];

type AppServerEndpoint = Extract<RateLimitedEndpoint, "token" | "revoke">;

/**
 * Answers a request from an app's server to /token or /revoke: a POST, within the rate limit, whose body is a form
 * naming each parameter once (RFC 6749 3.2), from a registered app that authenticates. Then `respond` decides.
 */
export async function respondToAppServer(
  request: Request,
  endpoint: AppServerEndpoint,
  respond: (form: URLSearchParams, app: RegisteredApp) => Promise<Response>,
): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed();
  if (!(await isWithinRateLimit(request, endpoint))) {
    return oauthErrorResponse(
      "invalid_request",
      "Too many requests from here just now. Try again in a minute.",
      429,
      RATE_LIMITED_HEADERS,
    );
  }
  const form = await singleValuedForm(request);
  if (!form) {
    return oauthErrorResponse("invalid_request", "Send each parameter once, as application/x-www-form-urlencoded");
  }
  const client = await authenticateClient(request, form);
  return "refusal" in client ? client.refusal : respond(form, client.app);
}

export function methodNotAllowed(): Response {
  return oauthErrorResponse("invalid_request", "Use POST", 405, { Allow: "POST" });
}

async function singleValuedForm(request: Request): Promise<URLSearchParams | null> {
  const mediaType = request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/x-www-form-urlencoded") return null;
  try {
    const form = new URLSearchParams(await request.text());
    const names = [...form.keys()];
    return new Set(names).size === names.length ? form : null;
  } catch {
    return null;
  }
}

/**
 * The registered app making the request, authenticated by its client secret: HTTP Basic (`client_secret_basic`) or
 * `client_id` and `client_secret` in the form (`client_secret_post`), not both. An app whose secret isn't set here
 * can't authenticate at all.
 */
async function authenticateClient(
  request: Request,
  form: URLSearchParams,
): Promise<{ app: RegisteredApp } | { refusal: Response }> {
  const credentials = clientCredentialsOf(request, form);
  if (credentials.outcome === "conflicting") {
    return { refusal: oauthErrorResponse("invalid_request", "Authenticate the client one way, naming one client") };
  }
  const app =
    credentials.outcome === "found" ? findApp(credentials.clientId, appEnvironmentFrom(env.APP_ENVIRONMENT)) : null;
  if (credentials.outcome === "missing" || !app)
    return { refusal: oauthErrorResponse("invalid_client", "Unknown client", 401) };
  const expectedSecret = env[app.clientSecretName];
  if (!expectedSecret) {
    console.error(`${app.clientSecretName} isn't set, so ${app.id} can't sign in`);
    return { refusal: oauthErrorResponse("server_error", `${app.name} can't sign in yet`, 503) };
  }
  if (!(await tokensMatch(expectedSecret, credentials.clientSecret))) {
    return { refusal: oauthErrorResponse("invalid_client", "Client authentication failed", 401) };
  }
  return { app };
}

type ClientCredentials =
  | { outcome: "found"; clientId: string; clientSecret: string }
  | { outcome: "missing" }
  | { outcome: "conflicting" };

function clientCredentialsOf(request: Request, form: URLSearchParams): ClientCredentials {
  const authHeader = request.headers.get("Authorization");
  const clientId = form.get("client_id");
  const clientSecret = form.get("client_secret");
  if (authHeader !== null) {
    if (clientSecret !== null) return { outcome: "conflicting" };
    const basic = basicCredentialsOf(authHeader);
    if (!basic) return { outcome: "missing" };
    if (clientId !== null && clientId !== basic.clientId) return { outcome: "conflicting" };
    return { outcome: "found", ...basic };
  }
  return clientId !== null && clientSecret !== null
    ? { outcome: "found", clientId, clientSecret }
    : { outcome: "missing" };
}

/** RFC 6749 2.3.1: the client ID and secret, each form-urlencoded, as HTTP Basic credentials. */
function basicCredentialsOf(authorization: string): { clientId: string; clientSecret: string } | null {
  const encoded = authorization.match(/^Basic +([A-Za-z0-9+/=]+)$/i)?.[1];
  if (!encoded) return null;
  try {
    const [id, ...secret] = atob(encoded).split(":");
    return id && secret.length > 0 ? { clientId: formDecoded(id), clientSecret: formDecoded(secret.join(":")) } : null;
  } catch {
    return null;
  }
}

function formDecoded(value: string): string {
  return decodeURIComponent(value.replaceAll("+", " "));
}
