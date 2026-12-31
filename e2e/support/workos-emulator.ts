import type { Page } from "@playwright/test";

import { requireSetting } from "./settings";

/** Where Playwright's WorkOS emulator listens (playwright.config.ts). */
const WORKOS_EMULATOR_URL = requireSetting("WORKOS_EMULATOR_URL");

/**
 * Gives the emulator a person to sign in as, as Google or Microsoft would know them. The real WorkOS creates its user
 * on a first social sign-in, but the emulator's sign-in page only signs in users it holds (an unknown address comes
 * back as `error=user_not_found`). A Questionable Focus account is still only created when they first sign in.
 */
export async function addPersonToTheProvider(person: { email: string; firstName: string; lastName: string }) {
  const response = await fetch(`${WORKOS_EMULATOR_URL}/user_management/users`, {
    method: "POST",
    headers: { Authorization: "Bearer sk_test_default", "Content-Type": "application/json" },
    body: JSON.stringify({
      email: person.email,
      first_name: person.firstName,
      last_name: person.lastName,
      email_verified: true,
    }),
  });
  if (!response.ok) throw new Error(`The emulator refused the user: HTTP ${response.status}`);
}

/** The WorkOS emulator's sign-in page, standing in for Google's or Microsoft's. */
export async function signInAtTheProvider(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}
