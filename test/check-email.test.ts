import { afterEach, describe, expect, it, vi } from "vitest";

import { hiddenFieldValue, pageText, TestBrowser } from "./support/browser";
import { pauseSignInForEmailVerification } from "./support/email-verification";
import { requireRedirect } from "./support/sign-in";

afterEach(() => {
  vi.useRealTimers();
});

describe('"Check your email", when WorkOS asks a person to prove their email address', () => {
  it("asks for the code sent to their address, then signs them in with it", async () => {
    const browser = new TestBrowser();
    const { user, code } = await pauseSignInForEmailVerification(browser);

    const checkEmailPage = await pageText(await browser.get("/check-email"));
    const submitted = await submitCode(browser, code);

    expect(checkEmailPage).toContain("Check your email");
    expect(checkEmailPage).toContain(user.email);
    expect(requireRedirect(submitted)).toBe("/");
    expect(browser.cookie("__Host-qf_session")).toBeDefined();
    expect(browser.cookie("__Host-qf_sign_in")).toBeUndefined();
    const accountPage = await pageText(await browser.get("/"));
    expect(accountPage).toContain("Your account");
    expect(accountPage).toContain(user.email);
  });

  it("asks again after a wrong code, and still takes the right one", async () => {
    const browser = new TestBrowser();
    const { code } = await pauseSignInForEmailVerification(browser);

    const wrong = await submitCode(browser, wrongCodeFor(code));
    const right = await submitCode(browser, code);

    expect(wrong.status).toBe(400);
    expect(await pageText(wrong)).toContain("That code isn't right");
    expect(requireRedirect(right)).toBe("/");
  });

  it("sends the person back to sign in again once WorkOS won't take the code any more", async () => {
    const browser = new TestBrowser();
    const { code } = await pauseSignInForEmailVerification(browser);
    await submitCode(browser, wrongCodeFor(code));
    await submitCode(browser, wrongCodeFor(code));
    await submitCode(browser, wrongCodeFor(code));

    const tooLate = await submitCode(browser, code);

    expect(tooLate.status).toBe(400);
    expect(await pageText(tooLate)).toContain("That code has expired");
    expect(browser.cookie("__Host-qf_session")).toBeUndefined();
    expect(await pageText(await browser.get("/check-email"))).toContain("This sign-in has expired");
  });

  it("expires 10 minutes after the code was sent", async () => {
    const browser = new TestBrowser();
    await pauseSignInForEmailVerification(browser);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60 * 1000 + 1 });

    const checkEmailPage = await browser.get("/check-email");

    expect(checkEmailPage.status).toBe(400);
    expect(await pageText(checkEmailPage)).toContain("This sign-in has expired");
  });

  it("explains there's nothing to verify in a browser that isn't signing in", async () => {
    const response = await new TestBrowser().get("/check-email");

    expect(response.status).toBe(400);
    expect(await pageText(response)).toContain("This sign-in has expired");
  });

  it("refuses a code submitted without this browser's CSRF token", async () => {
    const browser = new TestBrowser();
    const { code } = await pauseSignInForEmailVerification(browser);

    const response = await browser.post("/check-email", { code });

    expect(response.status).toBe(403);
    expect(browser.cookie("__Host-qf_session")).toBeUndefined();
  });
});

async function submitCode(browser: TestBrowser, code: string): Promise<Response> {
  const csrf = await hiddenFieldValue(await browser.get("/check-email"), "csrf");
  return browser.post("/check-email", { csrf, code });
}

function wrongCodeFor(code: string): string {
  return code === "000000" ? "111111" : "000000";
}
