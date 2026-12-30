import { createAuthClient } from "@questionablefocus/auth-client";
import { describe, expect, inject, it } from "vitest";

import { FakeAppBrowser } from "./support/app-client";
import { requireRedirect } from "./support/sign-in";

/** As test/fake-issuer-setup.ts registers it. */
const APP = { clientId: "an-app", clientSecret: "an-app-secret-for-the-fake-issuer-tests-only" };

describe("the testing kit's fake issuer, from a Worker's tests", () => {
  it("signs the test person in to an app running in workerd, over HTTP, as an app's own tests would", async () => {
    const auth = createAuthClient({ issuer: inject("fakeIssuerUrl"), ...APP });
    const app = new FakeAppBrowser("https://an-app.test");

    const authorize = requireRedirect(app.accept(await auth.signIn(app.request("/auth/sign-in?return_to=%2Fplans"))));
    const toCallback = await fetch(authorize, { redirect: "manual" });
    const backInTheApp = app.accept(await auth.handleCallback(app.request(requireRedirect(toCallback))));
    const { session } = await auth.getSession(app.request("/plans"));

    expect(requireRedirect(backInTheApp)).toBe("/plans");
    expect(session).toMatchObject({ email: "test-person@example.com", name: "Test Person" });
  });
});
