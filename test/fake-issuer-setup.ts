import { startFakeIssuer } from "@questionablefocus/auth-client/testing/node";
import type { TestProject } from "vitest/node";

/** The app the Worker tests sign in to the fake issuer as (test/fake-issuer.test.ts), as an app's own tests would. */
export const FAKE_ISSUER_APP = {
  clientId: "an-app",
  clientSecret: "an-app-secret-for-the-fake-issuer-tests-only",
  redirectUris: ["https://an-app.test/auth/callback"],
};

/** Starts the testing kit's fake issuer in Node, as an app's Vitest global setup does, for tests in workerd. */
export default async function startTheFakeIssuer(project: TestProject) {
  const fakeIssuer = await startFakeIssuer({ apps: [FAKE_ISSUER_APP] });
  project.provide("fakeIssuerUrl", fakeIssuer.issuer);
  return () => fakeIssuer.close();
}
