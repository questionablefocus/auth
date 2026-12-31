import { describe, expect, it } from "vitest";

import { pageText, TestBrowser } from "./support/browser";
import { withWorkerSettings } from "./support/env";
import { pressContinueWith, signInAtWorkOS } from "./support/sign-in";
import { seedWorkOSUser } from "./support/workos-emulator";

describe("sign-in without WorkOS set up", () => {
  it.each([
    ["an API key", { WORKOS_API_KEY: "" }],
    ["a client ID", { WORKOS_CLIENT_ID: "" }],
  ])(
    "without %s, shows the sign-in page, but says sign-in isn't available yet rather than failing",
    async (_, settings) => {
      const browser = new TestBrowser();
      const { signInPage, continued } = await withWorkerSettings(settings, async () => ({
        signInPage: await pageText(await browser.get("/sign-in")),
        continued: await pressContinueWith(browser, "google"),
      }));

      expect(signInPage).toContain("Continue with Google");
      expect(signInPage).toContain("Continue with Microsoft");
      expect(continued.status).toBe(503);
      expect(await pageText(continued)).toContain("Sign-in isn't available yet");
      expect(browser.cookie("__Host-qf_sign_in")).toBeUndefined();
    },
  );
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

    const callback = await withWorkerSettings(settings, () => browser.get(callbackUrl));

    expect(callback.status).toBe(503);
    const page = await pageText(callback);
    expect(page).toContain("Sign-in isn't working right now");
    expect(page).toContain("Try again");
    expect(page).not.toMatch(/client|invalid|secret/i);
    expect(browser.cookie("__Host-qf_session")).toBeUndefined();
  });
});
