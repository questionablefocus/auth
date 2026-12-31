import { expect, type Page } from "@playwright/test";

import { addPersonToTheProvider } from "./workos-emulator";

/** The fake app that signs in through the auth service (e2e/fake-app/server.ts), started by playwright.config.ts. */
export const FAKE_APP_URL = process.env.FAKE_APP_URL ?? "";

/** A person the provider knows (as Google would), with a unique address. Returns the address. */
export async function newPersonAtTheProvider(firstName: string, lastName: string): Promise<string> {
  const email = `${firstName.toLowerCase()}-${crypto.randomUUID()}@example.com`;
  await addPersonToTheProvider({ email, firstName, lastName });
  return email;
}

/** Signs up from the fake app's home page and continues to it. */
export async function signUpToTheFakeApp(page: Page, email: string) {
  await page.goto(`${FAKE_APP_URL}/`);
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await signInAtTheProvider(page, email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText(`(${email})`)).toBeVisible();
}

/** The WorkOS emulator's sign-in page, standing in for Google's or Microsoft's. */
export async function signInAtTheProvider(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}
