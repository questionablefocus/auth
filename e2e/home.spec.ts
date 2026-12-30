import { expect, test } from "@playwright/test";

test("the home page explains the account to a signed-out visitor and stays out of search results", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle("Questionable Focus account");
  await expect(page.getByRole("heading", { level: 1, name: "Questionable Focus account" })).toBeVisible();
  await expect(page.getByText("One account for every Questionable Focus app.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
});
