import type { AuthClient, Session } from "@questionablefocus/auth-client";
import { describe, expect, it } from "vitest";

import { fakeIssuerAndClient, Person } from "./support/fake-issuer-client";
import { requireRedirect } from "./support/sign-in";

const ADA = { email: "ada@example.com", name: "Ada Lovelace" };
const APPS_OWN_COOKIE = "__Host-an-app_player=a-fresh-player; Path=/; HttpOnly; Secure; SameSite=Lax";

describe("an app acting on the person as they sign in", () => {
  it("is handed the session the sign-in starts, the same one the app reads afterwards", async () => {
    const { auth, issuer } = fakeIssuerAndClient({ person: ADA });
    const person = new Person(issuer);

    const { session, response } = await auth.handleCallback(await person.reachesTheCallback(auth));
    person.app.accept(response);

    expect(session).toMatchObject({ email: "ada@example.com", name: "Ada Lovelace" });
    expect(await person.session(auth)).toEqual(session);
  });

  it("can set its own cookies and send the person somewhere else on the app, and they're still signed in", async () => {
    const { auth, issuer } = fakeIssuerAndClient({ person: ADA });
    const person = new Person(issuer);

    const { response } = await auth.handleCallback(
      await person.reachesTheCallback(auth, "/auth/sign-in?return_to=%2Fplans"),
    );
    response.headers.append("Set-Cookie", APPS_OWN_COOKIE);
    response.headers.set("Location", "/welcome?then=%2Fplans");
    const backInTheApp = person.app.accept(response);

    expect(requireRedirect(backInTheApp)).toBe("/welcome?then=%2Fplans");
    expect(person.app.cookies.get("__Host-an-app_player")).toBe("a-fresh-player");
    expect((await person.session(auth))?.email).toBe("ada@example.com");
  });

  it("leaves the person signed out of the app when its work at sign-in fails, free to sign in again", async () => {
    const { auth, issuer } = fakeIssuerAndClient({ person: ADA });
    const person = new Person(issuer);
    const failingCallbackRoute = callbackRouteThat(auth, async () => {
      throw new Error("Couldn't claim the device's player");
    });

    await expect(failingCallbackRoute(await person.reachesTheCallback(auth))).rejects.toThrow("claim");
    const signedOutAfterTheFailure = await person.session(auth);
    await person.signsInTo(auth);

    expect(signedOutAfterTheFailure).toBeNull();
    expect((await person.session(auth))?.email).toBe("ada@example.com");
  });
});

/** An app's callback route that does `workAtSignIn` before returning the response that signs the person in. */
function callbackRouteThat(auth: AuthClient, workAtSignIn: (session: Session) => Promise<void>) {
  return async (request: Request): Promise<Response> => {
    const { session, response } = await auth.handleCallback(request);
    await workAtSignIn(session);
    return response;
  };
}
