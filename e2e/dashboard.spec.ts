import { FAKE_APP_URL, newPersonAtTheProvider, signUpToTheFakeApp } from "./support/fake-app";
import { expect, test } from "./support/test";

test("after signing in to an app, the account page lists it under “Your apps”, used just now and signed in on this device", async ({
  page,
}) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
  await signUpToTheFakeApp(page, email);

  await page.goto("/");

  const yourApps = page.getByRole("region", { name: "Your apps" });
  await expect(yourApps.getByRole("heading", { level: 3, name: "Fake App" })).toBeVisible();
  await expect(yourApps.getByText("Last used just now")).toBeVisible();
  await expect(yourApps.getByText("Signed in on this device")).toBeVisible();
  const moreApps = page.getByRole("region", { name: "More from Questionable Focus" });
  await expect(moreApps.getByRole("link", { name: "Hiking" })).toHaveAttribute(
    "href",
    "https://hiking.questionablefocus.com/",
  );
  await expect(moreApps.getByText("Fake App")).toHaveCount(0);
});

test("signing out of an app on the dashboard signs it out at its next check, and signing in again asks who's continuing", async ({
  page,
}) => {
  const email = await newPersonAtTheProvider("Caroline", "Herschel");
  await signUpToTheFakeApp(page, email);
  await page.goto("/");
  const fakeApp = page.getByRole("region", { name: "Your apps" }).getByRole("listitem").filter({ hasText: "Fake App" });
  await expect(fakeApp.getByText("Signed in on this device")).toBeVisible();

  await fakeApp.getByRole("button", { name: "Sign out of Fake App" }).click();

  await expect(fakeApp.getByRole("status")).toHaveText(
    "Fake App will sign you out on this device within 15 minutes, so a tab that's already open may stay signed in until then. You're still signed in here and to your other apps.",
  );
  await expect(fakeApp.getByText("Signed in on this device")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out of all apps" })).toBeVisible();
  await expect(async () => {
    await page.goto(`${FAKE_APP_URL}/puzzles/today`);
    await expect(page.getByText("Not signed in")).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Continue to Fake App as Caroline Herschel" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Not you?" })).toBeVisible();
});
