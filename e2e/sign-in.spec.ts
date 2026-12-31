import type { Page } from "@playwright/test";

import { expect, test } from "./support/test";
import { addPersonToTheProvider } from "./support/workos-emulator";

test("a new person signs up, sees their account, signs out, then signs in again as the same person", async ({
  page,
}) => {
  const email = `mary-${crypto.randomUUID()}@example.com`;
  await addPersonToTheProvider({ email, firstName: "Mary", lastName: "Somerville" });
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in to Questionable Focus" })).toBeVisible();
  await expect(page.getByText("New here? Continuing creates your Questionable Focus account.")).toBeVisible();

  await page.getByRole("button", { name: "Continue with Google" }).click();
  await signInAtTheProvider(page, email);

  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { level: 1, name: "Your account" })).toBeVisible();
  await expect(page.getByText("Mary Somerville")).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();

  await page.getByRole("button", { name: "Sign out of all apps" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Questionable Focus account" })).toBeVisible();
  await expect(page.getByText(email)).toHaveCount(0);

  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Continue with Microsoft" }).click();
  await signInAtTheProvider(page, email);

  await expect(page.getByRole("heading", { level: 1, name: "Your account" })).toBeVisible();
  await expect(page.getByText("Mary Somerville")).toBeVisible();
});

test("a seeded person sees their name on their account page", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await signInAtTheProvider(page, "ada@example.com");

  await expect(page.getByText("Ada Lovelace")).toBeVisible();
  await expect(page.getByText("ada@example.com")).toBeVisible();
});

/** The WorkOS emulator's sign-in page, standing in for Google's or Microsoft's. */
async function signInAtTheProvider(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}
