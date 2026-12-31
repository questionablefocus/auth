import { expect, test } from "@playwright/test";

import { newPersonAtTheProvider, signUpToTheFakeApp } from "./support/fake-app";

test("after signing in to an app, the account page lists it under “Your apps”, used just now", async ({ page }) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
  await signUpToTheFakeApp(page, email);

  await page.goto("/");

  const yourApps = page.getByRole("region", { name: "Your apps" });
  await expect(yourApps.getByRole("heading", { level: 3, name: "Fake App" })).toBeVisible();
  await expect(yourApps.getByText("Last used just now")).toBeVisible();
  const moreApps = page.getByRole("region", { name: "More from Questionable Focus" });
  await expect(moreApps.getByRole("link", { name: "Hiking" })).toHaveAttribute(
    "href",
    "https://hiking.questionablefocus.com/",
  );
  await expect(moreApps.getByText("Fake App")).toHaveCount(0);
});
