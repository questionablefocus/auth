import { startFakeIssuer } from "@questionablefocus/auth-client/testing/node";
import type { TestProject } from "vitest/node";

import { FAKE_ISSUER_APP } from "./support/fake-issuer-app";

/** Starts the testing kit's fake issuer in Node, as an app's Vitest global setup does, for tests in workerd. */
export default async function startTheFakeIssuer(project: TestProject) {
  const fakeIssuer = await startFakeIssuer({ apps: [FAKE_ISSUER_APP] });
  project.provide("fakeIssuerUrl", fakeIssuer.issuer);
  return () => fakeIssuer.close();
}
