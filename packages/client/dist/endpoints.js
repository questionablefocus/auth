/**
 * The auth service's endpoints, at the fixed paths its PLAN 1.6 gives them, so the client needs no discovery request
 * (and the testing kit's fake issuer serves the same paths).
 */
export function endpointsOf(issuer) {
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
