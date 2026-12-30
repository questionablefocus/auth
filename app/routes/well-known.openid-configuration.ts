import type { Route } from "./+types/well-known.openid-configuration";

/**
 * OpenID Connect discovery: what an app's OIDC client library needs to sign in here. The issuer is this service's own
 * origin, so a preview deployment is its own issuer and its tokens are never accepted by production apps.
 */
export function loader({ request }: Route.LoaderArgs) {
  const issuer = new URL(request.url).origin;
  return Response.json({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["ES256"],
    scopes_supported: ["openid", "email", "profile"],
    claims_supported: ["iss", "sub", "aud", "iat", "exp", "nonce", "email", "email_verified", "name", "picture"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
    code_challenge_methods_supported: ["S256"],
  });
}
