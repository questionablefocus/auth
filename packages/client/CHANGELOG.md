# Changelog

What changed for apps in each version of `@questionablefocus/auth-client`. Before 1.0, a minor version may need apps to change: the steps are here.

## 0.3.0

- **Breaking: `handleCallback` hands the app who signed in.** `auth.handleCallback(request)` now resolves to `{ session, response }` instead of the response alone: `session` is the session the sign-in starts, and `response` the redirect that starts it. An app that acts on the person at sign-in (claiming a device's data, recording a first visit, applying an invite) does it with `session.accountId` before returning `response`, without reading back its own cookie. The person is signed in to the app only once `response` reaches the browser, so if that work throws, this sign-in signs no one in; to sign them in anyway, catch the error and return `response`. The app may add its own `Set-Cookie` headers to `response`, or point its `Location` at another path on the app (a fixed one, never one taken from the request). `SignInError` is thrown as before (docs/integrating-an-app.md, "Acting on the person as they sign in").

  To upgrade, `pnpm add @questionablefocus/auth-client@^0.3.0`, then in the callback route return the response from the result:

  ```ts
  return (await auth.handleCallback(request)).response;
  ```

  An app that read the session back from the callback's `Set-Cookie` (with `getSession` on a request it made up) takes `session` from the result instead and drops that code.

## 0.2.0

- **Signing out of all apps in one step.** `auth.signOutOfAllApps(request)` signs out of the app at once (revoking its session and clearing its cookie, as `signOut` does), then redirects to the auth service's "Sign out of all Questionable Focus apps?" page, which comes back to the app's home page. Same rule as `signOut`: only from a POST by the app's own pages.
- **Breaking: `signOutOfAllAppsUrl` is removed.** It left the app signed in for up to 15 minutes after signing out of all apps. Add a route, `/auth/sign-out-of-all-apps`, whose action returns `auth.signOutOfAllApps(request)`, and replace each "Sign out of all apps" link with a form that POSTs to it, `<form method="post" action="/auth/sign-out-of-all-apps"><button>Sign out of all apps</button></form>` (docs/integrating-an-app.md, step 4).
- **Light entry points**, which don't load the client or `oauth4webapi`:
  - `@questionablefocus/auth-client/cookies`: `sessionCookieName(clientId)`, `carriesSessionCookie(request, cookieName)` and `addSessionCookies(response, headers)`.
  - `@questionablefocus/auth-client/errors`: `SignInError` and `SignInProblem`.

  The main entry exports them all too: `addSessionCookies` and `SignInError` as before, and the new `sessionCookieName` and `carriesSessionCookie`. To keep an isolate whose sign-in is off from loading the client, import these from the light entries and the client itself with `import()`.

## 0.1.0

The first release: `createAuthClient` (`signIn`, `handleCallback`, `getSession`, `signOut`, `signOutOfAllAppsUrl`), `addSessionCookies`, `SignInError`, and the testing kit (`/testing`, `/testing/node`).
