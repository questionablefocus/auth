# Changelog

What changed for apps in each version of `@questionablefocus/auth-client`. Before 1.0, a minor version may need apps to change: the steps are here.

## 0.2.0

- **Signing out of all apps in one step.** `auth.signOutOfAllApps(request)` signs out of the app at once (revoking its session and clearing its cookie, as `signOut` does), then redirects to the auth service's "Sign out of all Questionable Focus apps?" page, which comes back to the app's home page. Same rule as `signOut`: only from a POST by the app's own pages.
- **Breaking: `signOutOfAllAppsUrl` is removed.** It left the app signed in for up to 15 minutes after signing out of all apps. Add a route, `/auth/sign-out-of-all-apps`, whose action returns `auth.signOutOfAllApps(request)`, and replace each "Sign out of all apps" link with a form that POSTs to it, `<form method="post" action="/auth/sign-out-of-all-apps"><button>Sign out of all apps</button></form>` (docs/integrating-an-app.md, step 4).
- **Light entry points**, which don't load the client or `oauth4webapi`:
  - `@questionablefocus/auth-client/cookies`: `sessionCookieName(clientId)`, `carriesSessionCookie(request, cookieName)` and `addSessionCookies(response, headers)`.
  - `@questionablefocus/auth-client/errors`: `SignInError` and `SignInProblem`.

  The main entry exports them all too: `addSessionCookies` and `SignInError` as before, and the new `sessionCookieName` and `carriesSessionCookie`. To keep an isolate whose sign-in is off from loading the client, import these from the light entries and the client itself with `import()`.

## 0.1.0

The first release: `createAuthClient` (`signIn`, `handleCallback`, `getSession`, `signOut`, `signOutOfAllAppsUrl`), `addSessionCookies`, `SignInError`, and the testing kit (`/testing`, `/testing/node`).
