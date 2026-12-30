import { describe, expect, it } from "vitest";

import { pageText, TestBrowser } from "../support/browser";
import { pressContinueWith } from "../support/sign-in";

// As production is until WorkOS production is set up (PLAN A5): no WORKOS_API_KEY.
describe("sign-in without WorkOS configured", () => {
  it("shows the sign-in page, but says sign-in isn't available yet rather than failing", async () => {
    const browser = new TestBrowser();
    const signInPage = await pageText(await browser.get("/sign-in"));

    const continued = await pressContinueWith(browser, "google");

    expect(signInPage).toContain("Continue with Google");
    expect(signInPage).toContain("Continue with Microsoft");
    expect(continued.status).toBe(503);
    expect(await pageText(continued)).toContain("Sign-in isn't available yet");
    expect(browser.cookie("__Host-qf_sign_in")).toBeUndefined();
  });
});
