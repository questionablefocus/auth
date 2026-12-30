/**
 * Why a sign-in couldn't finish, as `handleCallback` throws it. Its own module, published as
 * `@questionablefocus/auth-client/errors`, so a callback route can recognise it without loading the client.
 */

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
