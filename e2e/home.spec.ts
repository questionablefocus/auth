import { expect, test } from "@playwright/test";

test("the home page says sign-in is coming soon and stays out of search results", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle("Questionable Focus account");
  await expect(page.getByRole("heading", { level: 1, name: "Questionable Focus account" })).toBeVisible();
  await expect(page.getByText("Signing in to Questionable Focus apps is coming soon.")).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
});
