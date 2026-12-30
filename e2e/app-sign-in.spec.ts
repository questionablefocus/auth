import { expect, type Page, test } from "@playwright/test";

import { addPersonToTheProvider } from "./support/workos-emulator";

/** The fake app that signs in through the auth service (e2e/fake-app/server.ts), started by playwright.config.ts. */
const FAKE_APP_URL = process.env.FAKE_APP_URL ?? "";

test("a new person signs up from an app, continues to it, and lands back on the page they started from", async ({
  page,
}) => {
  const email = `caroline-${crypto.randomUUID()}@example.com`;
  await addPersonToTheProvider({ email, firstName: "Caroline", lastName: "Herschel" });
  await page.goto(`${FAKE_APP_URL}/puzzles/today`);
  await expect(page.getByText("Not signed in")).toBeVisible();

  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in to continue to Fake App" })).toBeVisible();
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await signInAtTheProvider(page, email);
  await expect(
    page.getByRole("heading", { level: 1, name: "Continue to Fake App as Caroline Herschel" }),
  ).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await expect(page).toHaveURL(`${FAKE_APP_URL}/puzzles/today`);
  await expect(page.getByText(`Signed in as Caroline Herschel (${email})`)).toBeVisible();

  // Signed out of the app, but still signed in to the auth service: signing in again is silent.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto(`${FAKE_APP_URL}/plans/mine`);
  await page.getByRole("link", { name: "Sign in" }).click();

  await expect(page).toHaveURL(`${FAKE_APP_URL}/plans/mine`);
  await expect(page.getByText(`Signed in as Caroline Herschel (${email})`)).toBeVisible();
});

/** The WorkOS emulator's sign-in page, standing in for Google's or Microsoft's. */
async function signInAtTheProvider(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}
