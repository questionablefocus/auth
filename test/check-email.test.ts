import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkOSEnv } from "~/lib/workos.server";

import { hiddenFieldValue, pageText, TestBrowser } from "./support/browser";
import { leaveBrowserAtCheckEmail } from "./support/email-verification";
import { requireRedirect } from "./support/sign-in";

const workosEnv: WorkOSEnv = env;
const WORKOS_API_URL = workosEnv.WORKOS_API_URL;

afterEach(() => {
  vi.useRealTimers();
  Object.assign(workosEnv, { WORKOS_API_URL });
});

describe('"Check your email", when WorkOS asks a person to prove their email address', () => {
  it("explains why, then signs them in with the code WorkOS emailed", async () => {
    const browser = new TestBrowser();
    const { user, code } = await leaveBrowserAtCheckEmail(browser, "microsoft");

    const checkEmailPage = await pageText(await browser.get("/check-email"));
    const submitted = await submitCode(browser, code);

    expect(checkEmailPage).toContain("Confirm this is your email");
    expect(checkEmailPage).toContain(
      `It's the first time you've signed in with Microsoft, so we've sent a one-off code to ${user.email}.`,
    );
    expect(requireRedirect(submitted)).toBe("/");
    expect(browser.cookie("__Host-qf_session")).toBeDefined();
    expect(browser.cookie("__Host-qf_sign_in")).toBeUndefined();
    const accountPage = await pageText(await browser.get("/"));
    expect(accountPage).toContain("Your account");
    expect(accountPage).toContain(user.email);
    expect(await pageText(await browser.get("/check-email"))).toContain("This sign-in has expired");
  });

  it("asks again after a wrong code, and still takes the right one", async () => {
    const browser = new TestBrowser();
    const { code } = await leaveBrowserAtCheckEmail(browser);

    const wrong = await submitCode(browser, wrongCodeFor(code));
    const right = await submitCode(browser, code);

    expect(wrong.status).toBe(400);
    expect(await pageText(wrong)).toContain("That code isn't right");
    expect(requireRedirect(right)).toBe("/");
  });

  it("refuses typos without using up any of WorkOS's tries", async () => {
    const browser = new TestBrowser();
    const { code } = await leaveBrowserAtCheckEmail(browser);

    const typos = [
      await submitCode(browser, ""),
      await submitCode(browser, "12345"),
      await submitCode(browser, "12a456"),
    ];
    await submitCode(browser, "1234567");
    const right = await submitCode(browser, code);

    for (const text of await Promise.all(typos.map(pageText))) expect(text).toContain("That code isn't right");
    expect(requireRedirect(right)).toBe("/");
  });

  it("sends the person back to sign in again once WorkOS won't take the code any more", async () => {
    const browser = new TestBrowser();
    const { code } = await leaveBrowserAtCheckEmail(browser);
    await submitCode(browser, wrongCodeFor(code));
    await submitCode(browser, wrongCodeFor(code));
    await submitCode(browser, wrongCodeFor(code));

    const tooLate = await submitCode(browser, code);

    expect(tooLate.status).toBe(400);
    expect(await pageText(tooLate)).toContain("That code has expired");
    expect(browser.cookie("__Host-qf_session")).toBeUndefined();
    expect(await pageText(await browser.get("/check-email"))).toContain("This sign-in has expired");
  });

  it("keeps the sign-in when WorkOS can't be reached, so the code can be tried again", async () => {
    const browser = new TestBrowser();
    const { code } = await leaveBrowserAtCheckEmail(browser);
    const csrf = await hiddenFieldValue(await browser.get("/check-email"), "csrf");
    Object.assign(workosEnv, { WORKOS_API_URL: "http://127.0.0.1:1" });

    const unreachable = await browser.post("/check-email", { csrf, code });
    Object.assign(workosEnv, { WORKOS_API_URL });
    const retried = await submitCode(browser, code);

    expect(unreachable.status).toBe(503);
    expect(await pageText(unreachable)).toContain("We couldn't check the code just now");
    expect(requireRedirect(retried)).toBe("/");
  });

  it("expires 10 minutes after the code was sent", async () => {
    const browser = new TestBrowser();
    await leaveBrowserAtCheckEmail(browser);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60 * 1000 + 1 });

    const checkEmailPage = await browser.get("/check-email");

    expect(checkEmailPage.status).toBe(400);
    expect(await pageText(checkEmailPage)).toContain("This sign-in has expired");
  });

  it("explains there's nothing to confirm in a browser that isn't signing in", async () => {
    const browser = new TestBrowser();
    const csrf = await hiddenFieldValue(await browser.get("/sign-in"), "csrf");

    const page = await browser.get("/check-email");
    const submitted = await browser.post("/check-email", { csrf, code: "123456" });

    expect([page.status, submitted.status]).toEqual([400, 400]);
    expect(await pageText(page)).toContain("This sign-in has expired");
    expect(await pageText(submitted)).toContain("This sign-in has expired");
  });

  it("refuses a code submitted without this browser's CSRF token", async () => {
    const browser = new TestBrowser();
    const { code } = await leaveBrowserAtCheckEmail(browser);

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
