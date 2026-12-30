import type * as oauth from "oauth4webapi";

export type Endpoints = oauth.AuthorizationServer &
  Required<
    Pick<
      oauth.AuthorizationServer,
      "authorization_endpoint" | "token_endpoint" | "jwks_uri" | "revocation_endpoint" | "end_session_endpoint"
    >
  >;

/**
 * The auth service's endpoints, at the fixed paths its PLAN 1.6 gives them, so the client needs no discovery request
 * (and the testing kit's fake issuer serves the same paths).
 */
export function endpointsOf(issuer: string): Endpoints {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    revocation_endpoint: `${issuer}/revoke`,
    end_session_endpoint: `${issuer}/sign-out`,
    id_token_signing_alg_values_supported: ["ES256"],
  };
}
