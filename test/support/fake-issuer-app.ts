/** The app the Worker tests register with the testing kit's fake issuer, as an app's own tests would register it. */
export const FAKE_ISSUER_APP = {
  clientId: "an-app",
  clientSecret: "an-app-secret-for-the-fake-issuer-tests-only",
  redirectUris: ["https://an-app.test/auth/callback"],
};
