/** The providers on our sign-in page, by the value their button posts, and the WorkOS provider each one is. */
export const SIGN_IN_PROVIDERS = { google: "GoogleOAuth", microsoft: "MicrosoftOAuth" } as const;
export type SignInProvider = keyof typeof SIGN_IN_PROVIDERS;

/** What each provider is called on our pages. */
export const SIGN_IN_PROVIDER_NAMES: Record<SignInProvider, string> = { google: "Google", microsoft: "Microsoft" };

export function isSignInProvider(value: unknown): value is SignInProvider {
  return typeof value === "string" && Object.hasOwn(SIGN_IN_PROVIDERS, value);
}
