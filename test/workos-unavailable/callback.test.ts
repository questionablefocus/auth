import { describe, expect, it } from "vitest";

import { pageText, TestBrowser } from "../support/browser";
import { pressContinueWith, requireRedirect } from "../support/sign-in";

describe("signing in while WorkOS is down", () => {
  it("explains that sign-in isn't working right now, without WorkOS's error", async () => {
    const browser = new TestBrowser();
    const state = new URL(requireRedirect(await pressContinueWith(browser, "google"))).searchParams.get("state");

    const callback = await browser.get(`/callback/workos?code=a-code-from-workos&state=${state}`);

    expect(callback.status).toBe(503);
    const page = await pageText(callback);
    expect(page).toContain("Sign-in isn't working right now");
    expect(page).toContain("Try again");
    expect(page).not.toContain("outage");
    expect(browser.cookie("__Host-qf_session")).toBeUndefined();
  });
});
