import type * as oauth from "oauth4webapi";
export type Endpoints = oauth.AuthorizationServer & Required<Pick<oauth.AuthorizationServer, "authorization_endpoint" | "token_endpoint" | "jwks_uri" | "revocation_endpoint" | "end_session_endpoint">>;
/**
 * The auth service's endpoints, at the fixed paths its PLAN 1.6 gives them, so the client needs no discovery request
 * (and the testing kit's fake issuer serves the same paths).
 */
export declare function endpointsOf(issuer: string): Endpoints;
