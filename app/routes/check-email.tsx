import { data } from "react-router";

import { CsrfField } from "~/components/csrf-field";
import { SignInProblem } from "~/components/sign-in-problem";
import { csrfTokenForForms, requireCsrfToken } from "~/lib/csrf.server";
import { emailAwaitingVerification, finishEmailVerification, respondToSignInStep } from "~/lib/workos-sign-in.server";

import type { Route } from "./+types/check-email";

export function meta(): Route.MetaDescriptors {
  return [{ title: "Check your email · Questionable Focus" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const email = await emailAwaitingVerification(request);
  if (email === null) return respondToSignInStep({ problem: "expired", cookies: [] });
  const { csrfToken, headers } = csrfTokenForForms(request);
  return data({ email, csrfToken }, { headers });
}

/** Finishes the sign-in with the emailed code, or asks again when the code is wrong. */
export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  await requireCsrfToken(request, form);
  const code = String(form.get("code") ?? "").trim();
  const step = await finishEmailVerification(request, code);
  if (step === "wrong-code") return data({ wrongCode: true as const }, { status: 400 });
  return respondToSignInStep(step);
}

export default function CheckEmail({ loaderData, actionData }: Route.ComponentProps) {
  if (actionData && "problem" in actionData) return <SignInProblem problem={actionData.problem} />;
  if ("problem" in loaderData) return <SignInProblem problem={loaderData.problem} />;
  const wrongCode = actionData && "wrongCode" in actionData;

  return (
    <section aria-labelledby="check-email" className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
      <h1 id="check-email" className="text-2xl font-semibold">
        Check your email
      </h1>
      <p className="mt-2 text-stone-700">
        To finish signing in, enter the code we've sent to <strong className="break-all">{loaderData.email}</strong>.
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
          required
          aria-invalid={wrongCode || undefined}
          aria-describedby={wrongCode ? "code-error" : undefined}
          className="h-12 rounded-lg border border-stone-300 px-4 text-lg tracking-widest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 aria-invalid:border-red-700"
        />
        {wrongCode && (
          <p id="code-error" role="alert" className="text-red-700">
            That code isn't right. Check the email and try again.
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
