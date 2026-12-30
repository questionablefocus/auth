import { expect, type Page, test } from "@playwright/test";

import { addPersonToTheProvider } from "./support/workos-emulator";

/** The fake app that signs in through the auth service (e2e/fake-app/server.ts), started by playwright.config.ts. */
const FAKE_APP_URL = process.env.FAKE_APP_URL ?? "";

test("a new person signs up from an app, continues to it, and lands back on the page they started from", async ({
  page,
}) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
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
});

test("after signing out of an app, signing in again asks who's continuing, even on a shared device", async ({
  page,
}) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
  await signUpToTheFakeApp(page, email);

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "You've signed out of Fake App" })).toBeVisible();
  await page.goto(`${FAKE_APP_URL}/plans/mine`);
  await page.getByRole("link", { name: "Sign in" }).click();

  await expect(
    page.getByRole("heading", { level: 1, name: "Continue to Fake App as Caroline Herschel" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Not you?" })).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(`${FAKE_APP_URL}/plans/mine`);
  await expect(page.getByText(`Signed in as Caroline Herschel (${email})`)).toBeVisible();
});

test("“Not you?” lets the next person on the device sign in as themselves", async ({ page }) => {
  const caroline = await newPersonAtTheProvider("Caroline", "Herschel");
  const william = await newPersonAtTheProvider("William", "Herschel");
  await signUpToTheFakeApp(page, caroline);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();

  await page.getByRole("link", { name: "Sign in again" }).click();
  await page.getByRole("button", { name: "Not you?" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in to continue to Fake App" })).toBeVisible();
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await signInAtTheProvider(page, william);
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await expect(page.getByText(`Signed in as William Herschel (${william})`)).toBeVisible();
});

test("“Sign out of all apps” on the account page signs the app out when it next checks", async ({ page }) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
  await signUpToTheFakeApp(page, email);

  await page.goto("/");
  await page.getByRole("button", { name: "Sign out of all apps" }).click();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();

  await expect(async () => {
    await page.goto(`${FAKE_APP_URL}/puzzles/today`);
    await expect(page.getByText("Not signed in")).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
});

test("signing out of all apps from an app comes back to the app, signed out of every app", async ({ page }) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
  await signUpToTheFakeApp(page, email);

  await page.getByRole("button", { name: "Sign out of all apps" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign out of all Questionable Focus apps?" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out of all apps" }).click();

  await expect(page).toHaveURL(`${FAKE_APP_URL}/`);
  await expect(page.getByText("Not signed in")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
});

test("the app is signed out at once, even if the person then stays signed in to the other apps", async ({ page }) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
  await signUpToTheFakeApp(page, email);

  await page.getByRole("button", { name: "Sign out of all apps" }).click();
  await page.getByRole("link", { name: "Stay signed in and go back to Fake App" }).click();

  await expect(page).toHaveURL(`${FAKE_APP_URL}/`);
  await expect(page.getByText("Not signed in")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign out of all apps" })).toBeVisible();
});

test("an app's signed-out page offers to sign out of all apps, then comes back to the app", async ({ page }) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
  await signUpToTheFakeApp(page, email);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();

  await page.getByRole("button", { name: "Sign out of all apps" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign out of all Questionable Focus apps?" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out of all apps" }).click();

  await expect(page).toHaveURL(`${FAKE_APP_URL}/`);
  await expect(page.getByText("Not signed in")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
});

/** A person the provider knows (as Google would), with a unique address. Returns the address. */
async function newPersonAtTheProvider(firstName: string, lastName: string): Promise<string> {
  const email = `${firstName.toLowerCase()}-${crypto.randomUUID()}@example.com`;
  await addPersonToTheProvider({ email, firstName, lastName });
  return email;
}

/** Signs up from the fake app's home page and continues to it. */
async function signUpToTheFakeApp(page: Page, email: string) {
  await page.goto(`${FAKE_APP_URL}/`);
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await signInAtTheProvider(page, email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText(`(${email})`)).toBeVisible();
}

/** The WorkOS emulator's sign-in page, standing in for Google's or Microsoft's. */
async function signInAtTheProvider(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}
