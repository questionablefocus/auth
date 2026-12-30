import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";

import type { WorkOSEnv } from "~/lib/workos.server";

import { pageText, TestBrowser } from "./support/browser";
import { pressContinueWith, signInAtWorkOS } from "./support/sign-in";
import { seedWorkOSUser } from "./support/workos-emulator";

/** The Worker reads `env` on every request, so changing it here changes the WorkOS the Worker talks to. */
const workosEnv: WorkOSEnv = env;
const WORKOS_SETTINGS = { WORKOS_API_KEY: workosEnv.WORKOS_API_KEY, WORKOS_API_URL: workosEnv.WORKOS_API_URL };

afterEach(() => {
  Object.assign(workosEnv, WORKOS_SETTINGS);
});

describe("sign-in without WorkOS set up, as production is until PLAN A5", () => {
  it("shows the sign-in page, but says sign-in isn't available yet rather than failing", async () => {
    Object.assign(workosEnv, { WORKOS_API_KEY: "" });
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

describe("finishing a sign-in when WorkOS can't help", () => {
  it.each([
    ["refuses our API key", { WORKOS_API_KEY: "sk_test_not_a_key_workos_knows" }],
    // Miniflare logs the refused connection as "Network connection lost"; the Worker handles it.
    ["can't be reached", { WORKOS_API_URL: "http://127.0.0.1:1" }],
  ])("explains that sign-in isn't working when WorkOS %s, without WorkOS's error", async (_, settings) => {
    const browser = new TestBrowser();
    const callbackUrl = await signInAtWorkOS(
      await pressContinueWith(browser, "google"),
      await seedWorkOSUser({ email: "ada@example.com" }),
    );
    Object.assign(workosEnv, settings);

    const callback = await browser.get(callbackUrl);

    expect(callback.status).toBe(503);
    const page = await pageText(callback);
    expect(page).toContain("Sign-in isn't working right now");
    expect(page).toContain("Try again");
    expect(page).not.toMatch(/client|invalid|secret/i);
    expect(browser.cookie("__Host-qf_session")).toBeUndefined();
  });
});
