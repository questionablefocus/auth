/** The client's requests to the auth service, and its checks of the answers, through `oauth4webapi`. */
import * as oauth from "oauth4webapi";
export class SignInError extends Error {
    problem;
    constructor(problem, message) {
        super(message);
        this.problem = problem;
        this.name = "SignInError";
    }
}
export function authService(settings) {
    const server = endpointsOf(settings.issuer);
    const client = { client_id: settings.clientId, id_token_signed_response_alg: "ES256" };
    const clientAuthentication = oauth.ClientSecretBasic(settings.clientSecret);
    const requestOptions = {
        [oauth.customFetch]: settings.fetch,
        [oauth.allowInsecureRequests]: new URL(settings.issuer).protocol === "http:",
    };
    /** The auth service's signing keys, fetched once per isolate and again when it signs with a new one. */
    const signingKeys = {};
    /** Checks the ID token's signature against the published keys (oauth4webapi has checked its claims). */
    async function verified(response, tokens) {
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
        async authorizationUrl(redirectUri, secrets) {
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
        async exchangeCode(callback, redirectUri, secrets) {
            if (callback.searchParams.get("state") !== secrets.state) {
                throw new SignInError("mismatched", "The callback's state isn't this browser's sign-in");
            }
            try {
                const parameters = oauth.validateAuthResponse(server, client, callback, secrets.state);
                const response = await oauth.authorizationCodeGrantRequest(server, client, clientAuthentication, parameters, redirectUri, secrets.codeVerifier, requestOptions);
                const tokens = await oauth.processAuthorizationCodeResponse(server, client, response, {
                    expectedNonce: secrets.nonce,
                    requireIdToken: true,
                });
                return await verified(response, tokens);
            }
            catch (error) {
                throw signInErrorFor(error) ?? error;
            }
        },
        async refresh(refreshToken) {
            let response;
            let tokens;
            try {
                response = await oauth.refreshTokenGrantRequest(server, client, clientAuthentication, refreshToken, requestOptions);
                tokens = await oauth.processRefreshTokenResponse(server, client, response);
            }
            catch (error) {
                if (isInvalidGrant(error))
                    return { outcome: "signed-out" };
                console.error("Couldn't refresh the session with the auth service", error);
                return { outcome: "unavailable" };
            }
            try {
                return { outcome: "refreshed", tokens: await verified(response, tokens) };
            }
            catch (error) {
                console.error("Couldn't check the refreshed session's ID token", error);
                return tokens.refresh_token
                    ? { outcome: "unchecked", refreshToken: tokens.refresh_token }
                    : { outcome: "unavailable" };
            }
        },
        async revoke(refreshToken) {
            await oauth.processRevocationResponse(await oauth.revocationRequest(server, client, clientAuthentication, refreshToken, requestOptions));
        },
        signOutOfAllAppsUrl(postLogoutRedirectUri) {
            const signOut = new URL(server.end_session_endpoint);
            signOut.search = new URLSearchParams({
                client_id: settings.clientId,
                post_logout_redirect_uri: postLogoutRedirectUri,
            }).toString();
            return signOut.href;
        },
    };
}
/** The auth service's endpoints, at the fixed paths its PLAN 1.6 gives them, so no discovery request is needed. */
function endpointsOf(issuer) {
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
function signInErrorFor(error) {
    if (error instanceof SignInError)
        return error;
    if (error instanceof oauth.AuthorizationResponseError) {
        return new SignInError("refused", `The auth service refused the sign-in: ${error.error}`);
    }
    if (isInvalidGrant(error))
        return new SignInError("expired", "The auth service didn't accept the sign-in's code");
    return null;
}
function isInvalidGrant(error) {
    return error instanceof oauth.ResponseBodyError && error.error === "invalid_grant";
}
