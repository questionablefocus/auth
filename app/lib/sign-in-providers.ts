/** The providers on our sign-in page, by the value their button posts, and the WorkOS provider each one is. */
export const SIGN_IN_PROVIDERS = { google: "GoogleOAuth", microsoft: "MicrosoftOAuth" } as const;
export type SignInProvider = keyof typeof SIGN_IN_PROVIDERS;

export function isSignInProvider(value: unknown): value is SignInProvider {
  return typeof value === "string" && Object.hasOwn(SIGN_IN_PROVIDERS, value);
}
