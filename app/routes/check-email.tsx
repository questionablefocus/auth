import { data } from "react-router";

import { CsrfField } from "~/components/csrf-field";
import { SignInProblem } from "~/components/sign-in-problem";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { requireWithinSignInRateLimit } from "~/lib/rate-limits.server";
import { SIGN_IN_PROVIDER_NAMES } from "~/lib/sign-in-providers";
import { finishSignInWithEmailCode, respondToSignInStep, signInAwaitingEmailCode } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/check-email";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Confirm your email · Questionable Focus" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const awaiting = await signInAwaitingEmailCode(request);
  if (!awaiting) return respondToSignInStep({ problem: "expired", cookies: [], appSignInQuery: null });
  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ ...awaiting, csrfToken }, { headers });
}

/** Finishes the sign-in with the emailed code, or asks again when the code is wrong or couldn't be checked. */
export async function action({ request }: Route.ActionArgs) {
  await requireWithinSignInRateLimit(request, "check-email");
  const form = await request.formData();
  await requireCsrfToken(request, form);
  const step = await finishSignInWithEmailCode(request, String(form.get("code") ?? "").trim());
  if ("codeError" in step) return data(step, { status: step.codeError === "wrong" ? 400 : 503 });
  return respondToSignInStep(step);
}

const CODE_ERROR_MESSAGES = {
  wrong: "That code isn't right. Check the email and try again.",
  unavailable: "We couldn't check the code just now. Try again in a moment.",
};

export default function CheckEmail({ loaderData, actionData }: Route.ComponentProps) {
  if (actionData && "problem" in actionData) return <SignInProblem {...actionData} />;
  if ("problem" in loaderData) return <SignInProblem {...loaderData} />;
  const codeError = actionData && "codeError" in actionData ? CODE_ERROR_MESSAGES[actionData.codeError] : null;

  return (
    <section aria-labelledby="check-email" className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
      <h1 id="check-email" className="text-2xl font-semibold">
        Confirm this is your email
      </h1>
      <p className="mt-2 text-stone-700">
        It's the first time you've signed in with {SIGN_IN_PROVIDER_NAMES[loaderData.provider]}, so we've sent a one-off
        code to <strong className="break-all">{loaderData.email}</strong>.
      </p>
      <form method="post" className="mt-6 flex flex-col gap-2">
        <CsrfField token={loaderData.csrfToken} />
        <label htmlFor="code" className="font-medium">
          Code
        </label>
        <input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          aria-invalid={codeError ? true : undefined}
          aria-describedby={codeError ? "code-error" : undefined}
          className="h-12 rounded-lg border border-stone-300 px-4 text-lg tracking-widest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 aria-invalid:border-red-700"
        />
        {codeError && (
          <p id="code-error" role="alert" className="text-red-700">
            {codeError}
          </p>
        )}
        <button
          type="submit"
          className="mt-4 h-12 rounded-lg bg-stone-900 px-5 font-medium text-white hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
        >
          Continue
        </button>
      </form>
    </section>
  );
}
