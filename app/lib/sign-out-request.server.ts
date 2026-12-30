import { env } from "cloudflare:workers";

import { appEnvironmentFrom, findApp, isRegisteredUrl } from "~/apps";

import { callbackRedirect } from "./authorize-request.server";

/** Generous for a random `state`, as at /authorize. */
const MOST_STATE_LENGTH = 512;
const SIGN_OUT_PARAMETERS = ["client_id", "post_logout_redirect_uri", "state", "id_token_hint"] as const;

/**
 * Where a /sign-out request (OIDC RP-initiated logout) returns the person once they've signed out of all apps: the app's
 * `post_logout_redirect_uri`, with its `state`, if it's registered for that app (`client_id`) in this environment;
 * otherwise the account page. A link naming a URL that isn't registered, an unknown app, or any parameter twice is
 * `invalid`, and never redirected anywhere. `id_token_hint` is accepted and not needed: the person confirms on our page.
 */
export function checkSignOutRequest(
  search: URLSearchParams,
): { outcome: "valid"; returnTo: string; appName: string | null } | { outcome: "invalid" } {
  if (SIGN_OUT_PARAMETERS.some((name) => search.getAll(name).length > 1)) return { outcome: "invalid" };
  const clientId = search.get("client_id");
  const redirectUri = search.get("post_logout_redirect_uri");
  const state = search.get("state");
  const environment = appEnvironmentFrom(env.APP_ENVIRONMENT);
  const app = clientId === null ? undefined : findApp(clientId, environment);
  if (clientId !== null && !app) return { outcome: "invalid" };
  if (redirectUri === null) return { outcome: "valid", returnTo: "/", appName: app?.name ?? null };
  if (!app || !isRegisteredUrl(app.postLogoutRedirects, redirectUri, environment)) return { outcome: "invalid" };
  if (state !== null && (!state || state.length > MOST_STATE_LENGTH)) return { outcome: "invalid" };
  return { outcome: "valid", returnTo: callbackRedirect(redirectUri, state ? { state } : {}), appName: app.name };
}
