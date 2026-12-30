/** Why a sign-in didn't finish. Each has its own friendly page (app/components/sign-in-problem.tsx). */
export type SignInProblem =
  | "cancelled"
  | "provider-error"
  | "expired"
  | "code-expired"
  | "unavailable"
  | "not-configured";

/** HTTP status for each problem: the person's request was refused, or we're the ones who can't help right now. */
export const SIGN_IN_PROBLEM_STATUS: Record<SignInProblem, number> = {
  cancelled: 400,
  "provider-error": 400,
  expired: 400,
  "code-expired": 400,
  unavailable: 503,
  "not-configured": 503,
};
