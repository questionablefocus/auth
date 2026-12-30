import { env } from "cloudflare:workers";

import { appEnvironmentFrom, findApp, isRegisteredUrl } from "~/apps";

import { MOST_OPAQUE_VALUE_LENGTH, singleValuedParameters, urlWithParameters } from "./request-parameters.server";

const SIGN_OUT_PARAMETERS = ["client_id", "post_logout_redirect_uri", "state", "id_token_hint"] as const;

/**
 * A /sign-out request (OIDC RP-initiated logout) that checked out, and the app page to go back to once the person has
 * signed out of all apps (`backToApp`): its `post_logout_redirect_uri`. Without one, the person stays here, on the
 * account page. Only GET links with `client_id` are supported, as our apps send: the person confirms with a POST from
 * our own page.
 */
export type SignOutRequestCheck = { outcome: "valid"; backToApp: BackToApp | null } | { outcome: "invalid" };

/**
 * The app's registered page: `afterSigningOut` carries the app's `state`, which says signing out happened, so staying
 * signed in goes back to `withoutSigningOut`, the same page without it.
 */
export interface BackToApp {
  appName: string;
  afterSigningOut: string;
  withoutSigningOut: string;
}

/**
 * Checks a /sign-out request. A link repeating a parameter, naming an unknown app, or a return address that isn't
 * registered for that app (`client_id`) in this environment is `invalid`, and never redirected anywhere.
 * `id_token_hint` is accepted and not needed: the person confirms on our page.
 */
export function checkSignOutRequest(search: URLSearchParams): SignOutRequestCheck {
  const parameters = singleValuedParameters(search, SIGN_OUT_PARAMETERS);
  if (!parameters) return { outcome: "invalid" };
  const { client_id: clientId, post_logout_redirect_uri: redirectUri, state } = parameters;
  if (state !== undefined && (!state || state.length > MOST_OPAQUE_VALUE_LENGTH)) return { outcome: "invalid" };
  const environment = appEnvironmentFrom(env.APP_ENVIRONMENT);
  const app = clientId === undefined ? undefined : findApp(clientId, environment);
  if (clientId !== undefined && !app) return { outcome: "invalid" };
  if (redirectUri === undefined) return { outcome: "valid", backToApp: null };
  if (!app || !isRegisteredUrl(app.postLogoutRedirects, redirectUri, environment)) return { outcome: "invalid" };
  const afterSigningOut = urlWithParameters(redirectUri, state ? { state } : {});
  return { outcome: "valid", backToApp: { appName: app.name, afterSigningOut, withoutSigningOut: redirectUri } };
}
