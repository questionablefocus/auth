/** The client's requests to the auth service, and its checks of the answers, through `oauth4webapi`. */
import * as oauth from "oauth4webapi";

/** Who's signed in. Key the app's data on `accountId` only, never on `email`, which can change. */
export interface Session {
  /** The account ID (the ID token's `sub`): the same in every Questionable Focus app, and never reused. */
  accountId: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

/** Why a sign-in couldn't finish. */
export type SignInProblem =
  /** The sign-in took too long or was already used, or started in another browser: start again. */
  | "expired"
  /** The callback doesn't belong to the sign-in this browser started. */
  | "mismatched"
  /** The auth service sent back an OAuth error instead of a code. */
  | "refused";

export class SignInError extends Error {
  constructor(
    readonly problem: SignInProblem,
    message: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

/** A sign-in's own secrets, which the callback must match. */
export interface SignInSecrets {
  state: string;
  nonce: string;
  codeVerifier: string;
}

/** The person an ID token names, after every check, and the refresh token that came with it. */
export interface VerifiedTokens {
  session: Session;
  refreshToken: string;
}

export type RefreshOutcome =
  | { outcome: "refreshed"; tokens: VerifiedTokens }
  /** The auth service refused it (`invalid_grant`). */
  | { outcome: "signed-out" }
  /** The auth service replaced the refresh token, but the new ID token couldn't be checked. */
  | { outcome: "unchecked"; refreshToken: string }
  /** The auth service couldn't be reached, or answered something else. */
  | { outcome: "unavailable" };

export interface AuthServiceSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  fetch: typeof fetch;
}

export function authService(settings: AuthServiceSettings) {
  const server = endpointsOf(settings.issuer);
  const client: oauth.Client = { client_id: settings.clientId, id_token_signed_response_alg: "ES256" };
  const clientAuthentication = oauth.ClientSecretBasic(settings.clientSecret);
  const requestOptions = {
    [oauth.customFetch]: settings.fetch,
    [oauth.allowInsecureRequests]: new URL(settings.issuer).protocol === "http:",
  };
  /** The auth service's signing keys, fetched once per isolate and again when it signs with a new one. */
  const signingKeys: oauth.JWKSCacheInput = {};

  /** Checks the ID token's signature against the published keys (oauth4webapi has checked its claims). */
  async function verified(response: Response, tokens: oauth.TokenEndpointResponse): Promise<VerifiedTokens> {
    await oauth.validateApplicationLevelSignature(server, response, {
      ...requestOptions,
      [oauth.jwksCache]: signingKeys,
    });
    const claims = oauth.getValidatedIdTokenClaims(tokens);
    if (!claims || typeof claims.email !== "string" || !tokens.refresh_token) {
      throw new Error("The auth service's tokens have no ID token, email or refresh token");
    }
    const session = {
      accountId: claims.sub,
      email: claims.email,
      emailVerified: claims.email_verified === true,
      name: typeof claims.name === "string" ? claims.name : null,
      picture: typeof claims.picture === "string" ? claims.picture : null,
    };
    return { session, refreshToken: tokens.refresh_token };
  }

  return {
    async authorizationUrl(redirectUri: string, secrets: SignInSecrets): Promise<string> {
      const authorize = new URL(server.authorization_endpoint);
      authorize.search = new URLSearchParams({
        client_id: settings.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state: secrets.state,
        nonce: secrets.nonce,
        code_challenge: await oauth.calculatePKCECodeChallenge(secrets.codeVerifier),
        code_challenge_method: "S256",
      }).toString();
      return authorize.href;
    },

    /**
     * Exchanges the callback's code, checking `state` first and the ID token's `nonce` after. Throws `SignInError` when
     * the sign-in can't finish, and other errors when the auth service can't be reached or answers wrongly.
     */
    async exchangeCode(callback: URL, redirectUri: string, secrets: SignInSecrets): Promise<VerifiedTokens> {
      if (callback.searchParams.get("state") !== secrets.state) {
        throw new SignInError("mismatched", "The callback's state isn't this browser's sign-in");
      }
      try {
        const parameters = oauth.validateAuthResponse(server, client, callback, secrets.state);
        const response = await oauth.authorizationCodeGrantRequest(
          server,
          client,
          clientAuthentication,
          parameters,
          redirectUri,
          secrets.codeVerifier,
          requestOptions,
        );
        const tokens = await oauth.processAuthorizationCodeResponse(server, client, response, {
          expectedNonce: secrets.nonce,
          requireIdToken: true,
        });
        return await verified(response, tokens);
      } catch (error) {
        throw signInErrorFor(error) ?? error;
      }
    },

    async refresh(refreshToken: string): Promise<RefreshOutcome> {
      let response: Response;
      let tokens: oauth.TokenEndpointResponse;
      try {
        response = await oauth.refreshTokenGrantRequest(
          server,
          client,
          clientAuthentication,
          refreshToken,
          requestOptions,
        );
        tokens = await oauth.processRefreshTokenResponse(server, client, response);
      } catch (error) {
        if (isInvalidGrant(error)) return { outcome: "signed-out" };
        console.error("Couldn't refresh the session with the auth service", error);
        return { outcome: "unavailable" };
      }
      try {
        return { outcome: "refreshed", tokens: await verified(response, tokens) };
      } catch (error) {
        console.error("Couldn't check the refreshed session's ID token", error);
        return tokens.refresh_token
          ? { outcome: "unchecked", refreshToken: tokens.refresh_token }
          : { outcome: "unavailable" };
      }
    },

    async revoke(refreshToken: string): Promise<void> {
      await oauth.processRevocationResponse(
        await oauth.revocationRequest(server, client, clientAuthentication, refreshToken, requestOptions),
      );
    },

    signOutOfAllAppsUrl(postLogoutRedirectUri: string): string {
      const signOut = new URL(server.end_session_endpoint);
      signOut.search = new URLSearchParams({
        client_id: settings.clientId,
        post_logout_redirect_uri: postLogoutRedirectUri,
      }).toString();
      return signOut.href;
    },
  };
}

type Endpoints = oauth.AuthorizationServer &
  Required<Pick<oauth.AuthorizationServer, "authorization_endpoint" | "end_session_endpoint">>;

/** The auth service's endpoints, at the fixed paths its PLAN 1.6 gives them, so no discovery request is needed. */
function endpointsOf(issuer: string): Endpoints {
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

/** The `SignInError` an exchange's failure means, if it means one: anything else is the auth service's problem. */
function signInErrorFor(error: unknown): SignInError | null {
  if (error instanceof SignInError) return error;
  if (error instanceof oauth.AuthorizationResponseError) {
    return new SignInError("refused", `The auth service refused the sign-in: ${error.error}`);
  }
  if (isInvalidGrant(error)) return new SignInError("expired", "The auth service didn't accept the sign-in's code");
  return null;
}

function isInvalidGrant(error: unknown): boolean {
  return error instanceof oauth.ResponseBodyError && error.error === "invalid_grant";
}
