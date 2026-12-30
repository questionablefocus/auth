import { Link } from "react-router";

import type { SignInProblem as Problem } from "~/lib/sign-in-problem";

/** What each problem means to the person signing in. Never WorkOS's own error text. */
const PROBLEM_COPY: Record<Problem, { title: string; explanation: string; canRetry: boolean }> = {
  cancelled: {
    title: "Sign-in cancelled",
    explanation: "You didn't finish signing in, so nothing has changed.",
    canRetry: true,
  },
  "provider-error": {
    title: "We couldn't sign you in",
    explanation: "Google or Microsoft didn't sign you in. Try again, or continue with the other one.",
    canRetry: true,
  },
  expired: {
    title: "This sign-in has expired",
    explanation: "A sign-in works once, for 10 minutes, in the browser that started it. Start again to sign in.",
    canRetry: true,
  },
  "code-expired": {
    title: "That code has expired",
    explanation:
      "An emailed code works for 10 minutes and a few tries. Start signing in again and we'll email a new one.",
    canRetry: true,
  },
  unavailable: {
    title: "Sign-in isn't working right now",
    explanation: "We couldn't reach our sign-in service. Try again in a few minutes.",
    canRetry: true,
  },
  "not-configured": {
    title: "Sign-in isn't available yet",
    explanation: "Signing in to Questionable Focus is coming soon.",
    canRetry: false,
  },
};

/** `retryUrl` is where "Try again" goes: signing in again, for the same app if the sign-in started from one. */
export function SignInProblem({ problem, retryUrl }: { problem: Problem; retryUrl: string }) {
  const { title, explanation, canRetry } = PROBLEM_COPY[problem];
  return (
    <section aria-labelledby="sign-in-problem" className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
      <h1 id="sign-in-problem" className="text-2xl font-semibold">
        {title}
      </h1>
      <p className="mt-2 text-stone-700">{explanation}</p>
      {canRetry && (
        <Link
          to={retryUrl}
          className="mt-6 inline-flex h-11 items-center rounded-lg bg-stone-900 px-5 font-medium text-white hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
        >
          Try again
        </Link>
      )}
    </section>
  );
}
