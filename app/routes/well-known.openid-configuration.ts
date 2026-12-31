import { CLIENT_AUTHENTICATION_METHODS } from "~/lib/app-server-requests.server";
import { issuerOf } from "~/lib/app-tokens.server";
import { SUPPORTED_SCOPES } from "~/lib/authorize-request.server";
import { SIGNING_ALGORITHM } from "~/lib/signing-keys.server";

import type { Route } from "./+types/well-known.openid-configuration";

/** OpenID Connect discovery: what an app's OIDC client library needs to sign in here. */
export function loader({ request }: Route.LoaderArgs) {
  const issuer = issuerOf(request);
  return Response.json(
    {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`,
      revocation_endpoint: `${issuer}/revoke`,
      end_session_endpoint: `${issuer}/sign-out`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: [SIGNING_ALGORITHM],
      scopes_supported: [...SUPPORTED_SCOPES],
      claims_supported: ["iss", "sub", "aud", "iat", "exp", "nonce", "email", "email_verified", "name", "picture"],
      token_endpoint_auth_methods_supported: CLIENT_AUTHENTICATION_METHODS,
      revocation_endpoint_auth_methods_supported: CLIENT_AUTHENTICATION_METHODS,
      code_challenge_methods_supported: ["S256"],
      request_uri_parameter_supported: false,
    },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
