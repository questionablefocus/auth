# Integrating an app

How a Questionable Focus app (React Router v8 on Workers, like hiking and dailies) signs people in through `auth.questionablefocus.com` with the shared client, `@questionablefocus/auth-client` (`packages/client` in this repo). The client does the whole app side of [PLAN.md](../PLAN.md) 1.6: PKCE, `state` and `nonce`, the code exchange, ID token checks, the app's session, refreshing it at least every 15 minutes, and signing out.

The steps:

1. [Register the app](#1-register-the-app) here, in `app/apps.ts`.
2. [Configure it](#2-configure-it): the auth service's origin and a client secret on both Workers, and how local runs and end-to-end builds get theirs.
3. [Install the client](#3-install-the-client) from GitHub Packages.
4. [Add four routes](#4-add-four-routes): `/auth/sign-in`, `/auth/callback`, `/auth/sign-out` and `/auth/sign-out-of-all-apps`.
5. [Read the session](#5-read-the-session) in loaders.

Then: [testing the app](#testing-the-app), [local development](#local-development), [previews](#previews), [releasing and upgrading the client](#releasing-and-upgrading-the-client), and the [rules for app authors](#rules-for-app-authors).

## 1. Register the app

Add the app to `APPS` in `app/apps.ts`, in a PR to this repo. Hiking and dailies are registered already. Each app has:

- `id`: its `client_id`, also the ID token's `aud` and the client's `clientId`.
- `name`: what our pages call it ("Continue to Dailies as …").
- `callbacks` per environment: production is the exact `https://<app>/auth/callback`; previews a pattern pinned to the app's own preview hosts (`previewUrl("<worker>", "/auth/callback")`); development `LOCAL_CALLBACK` (any localhost port).
- `postLogoutRedirects` per environment, the same way: the app's home page, `/`. That's where "Sign out of all apps" comes back to.
- `clientSecretName`: `<APP>_CLIENT_SECRET`, added to `ClientSecretName`.

The auth service never redirects anywhere that isn't registered exactly, so a callback path other than `/auth/callback` needs registering too (and `callbackPath` in the client).

## 2. Configure it

The app needs two settings: the auth service's origin, `AUTH_ISSUER`, which isn't secret and goes in `vars` in its `wrangler.jsonc`, and its client secret, `<APP>_CLIENT_SECRET`, a Worker secret set on **both** Workers under the same name. Sign-in is off (`authClient()` returns null, in step 3) wherever either is empty or missing.

Hiking and dailies are live: production's `AUTH_ISSUER` is `https://auth.questionablefocus.com` and the client secret is in `secrets.required`. A new app can get there in one PR or two:

- **One PR:** set the secret on both Workers ([going live](#going-live), step 1), then merge the integration with sign-in on in production.
- **Two PRs**, as hiking and dailies did: merge the integration with sign-in off in production ([before going live](#before-going-live)), then switch it on ([going live](#going-live)).

Four wrangler rules (read from its source, 4.177) shape the rest, for an app with a `secrets` block in `wrangler.jsonc` (hiking and dailies have one):

- A deploy fails while a name in `secrets.required` isn't set on the Worker.
- Wrangler reads from `.dev.vars` only the names the config declares, as a var or a required secret. Any other name there is ignored, silently.
- A value in `.dev.vars` wins over the var of the same name.
- `vite build` writes the build's own `build/server/.dev.vars`, with only the required secrets from yours, and `vite preview` reads that one. So `AUTH_ISSUER` in `.dev.vars` never reaches a `vite preview` build unless the app copies its `.dev.vars` into the build ([local runs and end-to-end builds](#local-runs-and-end-to-end-builds)).

Generate the Worker's types with `wrangler types --strict-vars=false`, as dailies does in its `typegen` script. By default each var is typed as the literal values in `wrangler.jsonc` (production's and any named environment's, not `previews`'): an empty `AUTH_ISSUER` is typed `""`, so `authClient()`'s check narrows the issuer to `never`, and production's URL alone hides that local runs and tests have others. With the flag, it's a `string`.

### Before going live

Production keeps sign-in off until the app goes live, but local runs and tests need it on. The client secret can't go in `secrets.required` yet (the deploy would fail), and an undeclared `<APP>_CLIENT_SECRET` in `.dev.vars` is ignored. So declare an empty `AUTH_ISSUER` and a local-only secret, `LOCAL_<APP>_CLIENT_SECRET`, as empty vars, at the top level and in `previews`:

```jsonc
"vars": {
  // The shared sign-in's origin (app/lib/auth.server.ts). Empty, so signing in is off, until the app goes live.
  "AUTH_ISSUER": "",
  // Local runs' client secret, set only in .dev.vars and only used with a localhost AUTH_ISSUER. Declared because
  // wrangler reads only declared names from .dev.vars. Always empty here.
  "LOCAL_DAILIES_CLIENT_SECRET": "",
},
"previews": { "vars": { "AUTH_ISSUER": "", "LOCAL_DAILIES_CLIENT_SECRET": "" } },
```

and set both in `.dev.vars` (and `.dev.vars.example`), pointing at the fake issuer or a local auth service ([local development](#local-development)):

```sh
AUTH_ISSUER=http://localhost:4181
LOCAL_DAILIES_CLIENT_SECRET=dailies-secret-for-local-runs-only-0123456789
```

The client's setup (step 3) uses the Worker secret when it's set, and otherwise the local one, but only with a `localhost` issuer, so a stray value can never sign anyone in anywhere else:

```ts
/** The Worker secret, or on local runs (a localhost issuer only) the one in .dev.vars. */
function clientSecretFor(issuer: string): string | undefined {
  if (env.DAILIES_CLIENT_SECRET) return env.DAILIES_CLIENT_SECRET;
  const isLocal = URL.parse(issuer)?.hostname === "localhost";
  return (isLocal && env.LOCAL_DAILIES_CLIENT_SECRET) || undefined;
}
```

`authClient()` (step 3) calls it, with an issuer, where it would read `env.DAILIES_CLIENT_SECRET`. Declare `DAILIES_CLIENT_SECRET?: string` in the app's own `Env` declarations until it goes live, since `wrangler types` doesn't know it yet. An app without a `secrets` block needs no local var: `.dev.vars` can set `<APP>_CLIENT_SECRET` itself.

### Going live

For a new app (hiking's and dailies' secrets are set already):

1. Make the secret and set it on both Workers, on production only. Generate it where it's used, never paste it into chat, an issue or a PR, and don't keep a copy:

   ```sh
   secret=$(openssl rand -hex 32)
   (cd ~/questionable-focus/auth && printf %s "$secret" | pnpm exec wrangler secret put DAILIES_CLIENT_SECRET)
   (cd ~/questionable-focus/dailies && printf %s "$secret" | pnpm exec wrangler secret put DAILIES_CLIENT_SECRET)
   unset secret
   ```

   The auth service lists each app's secret in its own `secrets.required` too, so add the new name there, and empty to its `.dev.vars.example`, in the registry PR, merged after the secret is set.

2. In an app PR: set production's `AUTH_ISSUER` to `https://auth.questionablefocus.com` (previews stay empty, see [previews](#previews)) and add `DAILIES_CLIENT_SECRET` to `secrets.required`. After two-PR setup, also drop the hand-written `Env` declaration (`wrangler types` now declares it) and `LOCAL_DAILIES_CLIENT_SECRET`, from the vars, `.dev.vars.example` and the code: `.dev.vars` sets `DAILIES_CLIENT_SECRET` instead, which wrangler now reads.
3. Merge only after step 1: a required secret that isn't set fails the deploy.
4. Tell everyone with a checkout to rename `LOCAL_DAILIES_CLIENT_SECRET` to `DAILIES_CLIENT_SECRET` in their own `.dev.vars`, in the PR and the app's README, as hiking and dailies did. A `.dev.vars` still naming the old one turns sign-in off without a word: wrangler ignores the name now nothing declares it, and the client finds no secret. Local sign-in end-to-end tests then fail.
5. On production: sign in from a page, come back to it, sign out, and sign out of all apps.

To rotate the secret, run step 1 again: sign-ins and refreshes fail between the two `secret put`s, and the app's cookies are encrypted with a key derived from it (unless you give the client a separate `sessionSecret`), so everyone is signed out of the app once. Signing back in is silent while they're signed in to the auth service.

### Local runs and end-to-end builds

Once production's `AUTH_ISSUER` is set, it's a top-level var, so local runs get it unless `.dev.vars` sets their own. Production won't send anyone back to `localhost`, so a local run needs a `localhost` issuer to sign in:

- **Sign-in on:** `.dev.vars` sets both `AUTH_ISSUER` (the fake issuer or a local auth service, [local development](#local-development)) and `<APP>_CLIENT_SECRET`.
- **Sign-in off:** an empty client secret, `<APP>_CLIENT_SECRET=`. That's the off switch: an empty `AUTH_ISSUER` would do too, but the secret is required, and wrangler warns when it's missing from `.dev.vars`.

`pnpm dev` reads `.dev.vars` as it is. A `vite preview` build gets only the required secrets from it (the fourth rule above), so it would run with production's issuer and your local secret. Copy `.dev.vars` into the build in the app's `preview` script, as this repo and hiking do:

```jsonc
"preview": "pnpm build && (test ! -f .dev.vars || cp .dev.vars build/server/.dev.vars) && vite preview",
```

**End-to-end tests** run against that preview, and need it pointing at the fake issuer. Do as hiking does: `.dev.vars.example` sets `AUTH_ISSUER` to the fake issuer and `<APP>_CLIENT_SECRET` to its test secret, and Playwright's server command copies it to `.dev.vars` when there's none (`test -f .dev.vars || cp .dev.vars.example .dev.vars`), which is always so in CI. Every build is then a production build, with nothing to keep out of a deploy. The cost: a developer whose `.dev.vars` has sign-in off fails the sign-in tests locally until they turn it back on.

Dailies avoids that cost another way: Playwright passes the fake issuer and its secret in the environment, and a config hook in `vite.config.ts` puts both in the build's vars, for a `localhost` issuer only. The secret goes in the vars, not as a required secret, and comes out of `secrets.required` for that build, since a required secret in `.dev.vars` would win over the fake's. Such a build must never be deployed, so dailies runs `scripts/check-production-build.ts` before every deploy: it refuses a build whose issuer isn't production's, whose client secret is a var or whose previews have an issuer. Use that only if the tests mustn't depend on the developer's `.dev.vars`.

## 3. Install the client

The client is published to GitHub Packages' npm registry, as `@questionablefocus/auth-client`. The package is private (see [who can install it](#who-can-install-it)), so installing it needs a GitHub token with `read:packages` that can read it. (Even a public package would need one: GitHub Packages doesn't serve npm packages anonymously.) Everything else still comes from npm.

**`.npmrc`**, committed at the app's root, sends the `@questionablefocus` scope to GitHub Packages and reads the token from the environment (never commit a token):

```ini
@questionablefocus:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN:-no-token}
```

Without `NODE_AUTH_TOKEN`, the token is the placeholder `no-token`, so an install that needs the client fails with a 401 from GitHub Packages, and every other pnpm command runs quietly. With a bare `${NODE_AUTH_TOKEN}`, as hiking and dailies have it, every pnpm command warns that it can't fill it in. pnpm (10.12) needs the default to be non-empty: `${NODE_AUTH_TOKEN:-}` warns too, even when the variable is set. The placeholder hasn't been tried with Dependabot yet, so an app that switches to it runs the Dependabot check below again.

**Locally**, use your GitHub CLI login, once it has the `read:packages` scope (you need access to this repo):

```sh
gh auth refresh -s read:packages   # once
NODE_AUTH_TOKEN=$(gh auth token) pnpm add @questionablefocus/auth-client@^0.2.0
```

which adds `"@questionablefocus/auth-client": "^0.2.0"` to `dependencies`. Pass the token the same way to every install, `NODE_AUTH_TOKEN=$(gh auth token) pnpm install`, rather than exporting it, so each install uses `gh`'s current token: an exported copy goes stale when `gh` replaces its token, and one exported before `gh auth refresh -s read:packages` can't read packages. The package is plain ESM JavaScript and `.d.ts` files, with one dependency, [`oauth4webapi`](https://github.com/panva/oauth4webapi), from npm. No install scripts run, so `onlyBuiltDependencies` needs nothing new. It works in the Worker build, `tsc -b` and Vitest in workerd, and in Node (for Playwright).

**In CI**, every job that installs needs `packages: read`, and its install step needs the workflow's token:

```yaml
jobs:
  test:
    permissions:
      contents: read
      packages: read
    steps:
      - uses: actions/checkout@<sha> # as now
      - uses: ./.github/actions/setup
        env:
          NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

An `env` on a step that uses a composite action reaches the action's own steps, so the setup action's `pnpm install` gets it. A job's `permissions` replace the workflow's, so add `packages: read` to every job that installs: tests, end-to-end, deploys and any cache-warming job alike. Dependabot's PRs run the same jobs, with the same token. The token can read the package only once the app's repo has been granted access to it (see [who can install it](#who-can-install-it)).

**Dependabot** reads the package with its own `GITHUB_TOKEN` once the app's repo has been granted Read on the package ([who can install it](#who-can-install-it)), the same grant CI needs. GitHub's docs on [automatic Dependabot access to GitHub-hosted registries](https://docs.github.com/en/code-security/concepts/supply-chain-security/automatic-dependabot-access-to-github-registries) say that's all: no personal access token and no `registries` entry, for every GitHub Packages ecosystem Dependabot supports. What they don't say is whether Dependabot's network proxy lets it reach `npm.pkg.github.com` without a `registries` entry: their [blocked-host page](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/manage-your-dependency-security/resolve-a-blocked-host) says a registry named only in `.npmrc` doesn't open its host. So after the grant, check: in the app's repo, Insights → Dependency graph → Dependabot, "Check for updates" on the npm manifest, then read its log. If it shows `egress not allowlisted`, or a 401 or 404 from `npm.pkg.github.com`, give Dependabot a registry and a token. Add this to `.github/dependabot.yml`, listing the registry in the npm update:

```yaml
registries:
  github-packages:
    type: npm-registry
    url: https://npm.pkg.github.com
    token: ${{ secrets.PACKAGES_READ_TOKEN }}

updates:
  - package-ecosystem: npm
    directory: /
    registries: [github-packages]
    # ...as now
```

Then the user saves a **Dependabot** secret named `PACKAGES_READ_TOKEN` in the app's repo (Settings → Secrets and variables → Dependabot, not Actions). It holds a classic personal access token with only `read:packages`, which is what GitHub Packages' npm registry takes, made by someone with access to this repo, with an expiry, renewed before it lapses. Leave out `replaces-base`: the `.npmrc` scope already sends only `@questionablefocus` packages to GitHub Packages.

### What to import where

| Import from | What | Loads `oauth4webapi` |
|---|---|---|
| `@questionablefocus/auth-client` | `createAuthClient`, and everything below | Yes: import it with `import()` where sign-in may be off |
| `@questionablefocus/auth-client/cookies` | `sessionCookieName(clientId)`, `carriesSessionCookie(request, cookieName)`, `addSessionCookies(response, headers)` | No |
| `@questionablefocus/auth-client/errors` | `SignInError` and its `SignInProblem` | No |
| `@questionablefocus/auth-client/testing`, `/testing/node` | The fake issuer, for tests ([testing the app](#testing-the-app)) | Yes (only tests load them) |

A Worker evaluates its static imports in every new isolate. So an app whose sign-in may be off (on previews, local runs without a secret, or before it goes live) loads the full client with `import()`, only once it knows sign-in is on, and takes everything else from the light entries. `import type { … }` from the main entry costs nothing at run time, so `Session`, `AuthClient` and the other types can come from there.

Make one client per isolate, from the Worker's env, loading it only where sign-in is on:

```ts
// app/lib/auth.server.ts
import type { AuthClient } from "@questionablefocus/auth-client";
import { env } from "cloudflare:workers";

async function createdClient(issuer: string, clientSecret: string): Promise<AuthClient | null> {
  try {
    const { createAuthClient } = await import("@questionablefocus/auth-client");
    return createAuthClient({ issuer, clientId: "dailies", clientSecret });
  } catch (error) {
    // A wrong setting turns sign-in off, rather than breaking every page.
    console.error("Sign-in is off: its settings aren't right", error);
    return null;
  }
}

let auth: Promise<AuthClient | null> | undefined;

/** The app's auth client, or null where sign-in is off (on previews, local runs without a secret, or set up wrongly). */
export async function authClient(): Promise<AuthClient | null> {
  const issuer = env.AUTH_ISSUER;
  const clientSecret = env.DAILIES_CLIENT_SECRET;
  if (!issuer || !clientSecret) return null;
  auth ??= createdClient(issuer, clientSecret);
  return auth;
}

/** The auth client, for the sign-in routes: where sign-in is off, they answer 503. */
export async function requireAuthClient(): Promise<AuthClient> {
  const client = await authClient();
  if (!client) throw new Response("Sign-in isn't available here", { status: 503 });
  return client;
}
```

`createAuthClient` throws if a setting is wrong (an issuer that isn't `https` outside `localhost`, a secret under 32 characters), so the app turns sign-in off and logs why. Before the app goes live, the secret comes from `clientSecretFor(issuer)` instead ([before going live](#before-going-live)).

The options:

| Option | Default | |
|---|---|---|
| `issuer` | | The auth service's origin |
| `clientId` | | The app's `id` in `app/apps.ts` |
| `clientSecret` | | `<APP>_CLIENT_SECRET`, at least 32 characters |
| `callbackPath` | `/auth/callback` | Must be registered |
| `sessionSecret` | Derived from `clientSecret` | Encrypts the app's cookies, if you'd rather rotate it separately (at least 32 characters) |
| `sessionCookieName` | `__Host-<clientId>_session` | The sign-in cookie adds `_sign_in` |
| `refreshAfterSeconds` | 900 | How long a session is trusted before it's checked with the auth service. At most 900 (15 minutes), as the auth service asks |
| `fetch` | The global `fetch` | How requests reach the auth service, for tests |

The callback URL and the home page that "Sign out of all apps" comes back to are worked out from each request's origin, so the same code works on localhost, previews and production.

## 4. Add four routes

```ts
// app/routes.ts
route("auth/sign-in", "routes/auth.sign-in.ts"),
route("auth/callback", "routes/auth.callback.tsx"),
route("auth/sign-out", "routes/auth.sign-out.ts"),
route("auth/sign-out-of-all-apps", "routes/auth.sign-out-of-all-apps.ts"),
```

**`/auth/sign-in`** sends the person to the auth service. Link to it with the page to come back to, `/auth/sign-in?return_to=<path>`, or pass `{ returnTo }`. Anything but a path on the app itself (an absolute URL, `//…`, `/\…`, or anything that resolves to one, such as `/.//…`) comes back to `/` instead.

```ts
// app/routes/auth.sign-in.ts
export async function loader({ request }: Route.LoaderArgs) {
  return (await requireAuthClient()).signIn(request);
}
```

**`/auth/callback`** finishes it: it checks `state` against the browser's sign-in cookie, exchanges the code (with the PKCE verifier and the client secret), verifies the ID token (its ES256 signature against the auth service's published keys, `iss`, `aud`, `exp` and `nonce`), and returns `{ session, response }`: who signed in, and the redirect to the page the sign-in started from, which starts the session. A sign-in that can't finish throws a `SignInError`, whose `problem` is `expired` (it took over 10 minutes, its code was used, or it started in another browser), `mismatched` (the callback isn't this browser's sign-in) or `refused` (the auth service answered with an OAuth error). Show a page saying so, with a link to try again. Other errors (the auth service unreachable) reach the error boundary.

```tsx
// app/routes/auth.callback.tsx
import { SignInError } from "@questionablefocus/auth-client/errors";

export async function loader({ request }: Route.LoaderArgs) {
  const auth = await requireAuthClient();
  try {
    return (await auth.handleCallback(request)).response;
  } catch (error) {
    if (error instanceof SignInError) return { problem: error.problem };
    throw error;
  }
}

export default function SignInFailed() {
  return (
    <p>
      That sign-in didn't finish. <a href="/auth/sign-in">Try again</a>
    </p>
  );
}
```

**Acting on the person as they sign in.** An app that must do something at sign-in (claim the device's anonymous player, record a first visit, apply an invite) does it between `handleCallback` and returning `response`, with `session.accountId`. The person is signed in to the app only once the response reaches the browser, because the session cookie is in it. So:

- **If the app's work fails** and the route throws, this sign-in signs no one in (anyone already signed in on that browser stays signed in), and the error reaches the error boundary like any other. That suits work the signed-in app depends on: dailies would rather the person stay on the device's anonymous player than sign in without its plays. Signing in again is quick, since they're still signed in to the auth service (the app session that sign-in opened there is never used, and lapses).
- **If the person should be signed in anyway**, catch the error, log it, and return `response`.
- **The app may add to `response`**: its own `Set-Cookie` headers (`response.headers.append`), or a different `Location`: a fixed path on the app, never one taken from the request, which would make the callback an open redirect. It sets the session cookie itself, so don't replace the response or its headers.

```ts
// in the callback loader, instead of returning the response straight away
const { session, response } = await auth.handleCallback(request);
await players.claimOnSignIn(request, session.accountId);
response.headers.append("Set-Cookie", freshAnonymousPlayerCookie());
return response;
```

Keep the `try` around it all, as above: only `handleCallback` throws `SignInError`, so the app's own errors still reach the error boundary.

**`/auth/sign-out`** and **`/auth/sign-out-of-all-apps`** sign out, from a POST by the app's own pages. Anything else, a GET or a POST from another site (even another of our apps), is refused with a 403. Both revoke the app's session at the auth service's `/revoke` and clear the cookie (the cookie is cleared even if the auth service can't be reached). Then:

- **`/auth/sign-out`**, "Sign out" of this app only, redirects to `redirectTo` (a path on the app). The auth service then asks "Continue as … / Not you?" at the next sign-in from that browser, so the next person on a shared device isn't signed in as the last one.
- **`/auth/sign-out-of-all-apps`**, "Sign out of all apps", redirects to the auth service's `/sign-out?client_id=<app>&post_logout_redirect_uri=<the app's home page>`, which asks "Sign out of all Questionable Focus apps?" and then comes back to the app's `/`. The app is signed out at once, whatever the person answers there: "Stay signed in" keeps them signed in to the auth service and the other apps only.

```ts
// app/routes/auth.sign-out.ts
export async function action({ request }: Route.ActionArgs) {
  return (await requireAuthClient()).signOut(request, { redirectTo: "/signed-out" });
}
```

```ts
// app/routes/auth.sign-out-of-all-apps.ts
export async function action({ request }: Route.ActionArgs) {
  return (await requireAuthClient()).signOutOfAllApps(request);
}
```

```tsx
// wherever the app shows who's signed in, and the second on the signed-out page too (it works without a session)
<form method="post" action="/auth/sign-out">
  <button>Sign out</button>
</form>
<form method="post" action="/auth/sign-out-of-all-apps">
  <button>Sign out of all apps</button>
</form>
```

Use plain `<form>`s (or React Router's `<Form reloadDocument>`): signing out of all apps ends on another site, so it must be a full page submission.

## 5. Read the session

`auth.getSession(request)` returns `{ session, headers }`. `session` is `{ accountId, email, emailVerified, name, picture }` or null (`name` and `picture` may be null). `headers` holds any `Set-Cookie` the response **must** carry.

Once the session is older than 15 minutes (`refreshAfterSeconds`), `getSession` checks it with the auth service by refreshing it, and the auth service replaces the refresh token. The new token is only in `headers`: a response that drops them leaves the browser with the old one, which the auth service treats as reuse once it's 30 seconds old, signing the person out of the app. So set the headers on every response, which one root middleware does for the whole app. Add them with `addSessionCookies`, which leaves out any cookie the response sets itself: when someone signs out (or back in) just as their session is due a check, the middleware refreshes the old session on the way in, and the sign-out's cleared cookie must win over it.

```ts
// app/lib/session-context.ts
import type { Session } from "@questionablefocus/auth-client";
import { createContext } from "react-router";

export const sessionContext = createContext<Session | null>(null);
```

```ts
// app/root.tsx
import { addSessionCookies } from "@questionablefocus/auth-client/cookies";

export const middleware: Route.MiddlewareFunction[] = [
  async ({ request, context }, next) => {
    const check = await (await authClient())?.getSession(request);
    context.set(sessionContext, check?.session ?? null);
    const response = await next();
    return check ? addSessionCookies(response, check.headers) : response;
  },
];
```

```ts
// any loader or action
const session = context.get(sessionContext);
if (!session) return { signedIn: false };
const plans = await plansFor(session.accountId);
```

What `getSession` does:

- **Within 15 minutes of the last check**, it trusts the session in the cookie, with no request to the auth service.
- **After that**, it refreshes. The auth service checks the account still exists, the person hasn't signed out of all apps or switched account ("Not you?"), and the app still lets them in. If so, the session goes on, with a new cookie. If not (`invalid_grant`), the person is signed out of the app: `session` is null and the cookie is cleared. So signing out of all apps somewhere else (the account page, another app) reaches this app within 15 minutes.
- **If the auth service can't be reached** (or answers anything else), it neither trusts nor ends the session: `session` is null for this request, the cookie stays, and the next request tries again. The failure is logged.
- **If the auth service replaced the refresh token but the new ID token can't be checked** (its keys couldn't be fetched), it keeps the new refresh token, still due a check, and `session` is null for this request.
- **A cookie it can't open** (tampered with, sealed with an old secret, or past its 30 days) is cleared.

Two requests refreshing at once are fine: the auth service gives both the same new refresh token for 30 seconds.

### Where the session lives

In an encrypted `__Host-` cookie (AES-GCM, under a key derived from the client secret), not in the app's database. It holds the account ID, email, name, picture, the refresh token and when the session was last checked, so reading the session costs no database query and the app needs no new table. The cookie lasts 30 days from the last check, like the auth service's app session. What it gives up:

- The app can't list or end sessions itself. It doesn't need to: the auth service does, and its decisions reach the app at the next check.
- A refresh whose response never reaches the browser (a dropped connection) leaves it with a retired token, and the next check, more than 30 seconds later, signs the person out of the app. Signing back in is one tap at most. Storing the session server-side would avoid that, at the cost of a table and a query on every request. It's not worth it yet.

Keep the cookie small: don't add to it.

### Hiking's page cache

Hiking keeps rendered pages in the edge cache for everyone (`workers/page-cache.ts`). A page that shows who's signed in must never be cached, so requests carrying the session cookie must skip the cache, not just responses with `Set-Cookie`: within 15 minutes of a check, a signed-in page sets no cookie. The light entry tells them apart without loading the client:

```ts
import { carriesSessionCookie, sessionCookieName } from "@questionablefocus/auth-client/cookies";

const SESSION_COOKIE = sessionCookieName("hiking"); // "__Host-hiking_session", unless the client is given another

if (carriesSessionCookie(request, SESSION_COOKIE)) return handleWithoutTheCache(request);
```

## Testing the app

App tests don't need this auth service or the WorkOS emulator: the client's testing kit has a fake auth service, `@questionablefocus/auth-client/testing`. It serves the endpoints the client uses, at the same paths, makes its own signing key, and signs a test person in without asking. It keeps everything in memory, for as long as it runs. It refuses to run anywhere but `localhost`, loopback addresses and the `.test`, `.localhost` and `.example` domains: anyone can sign in to it as anyone.

- `createFakeIssuer({ issuer, apps, person? })` returns `{ issuer, fetch(request), signOutEverywhere() }`, Web APIs only.
- `startFakeIssuer({ apps, person?, port? })`, from `@questionablefocus/auth-client/testing/node`, runs it on `http://localhost:<port>` (any free port by default, on both `127.0.0.1` and `::1`), with `close()`.

`apps` lists `{ clientId, clientSecret, redirectUris }`, the callbacks matched exactly, like the registry; "Sign out of all apps" may go back to the home page (`/`) of any of them. It signs in `person` (`{ email, name?, picture?, emailVerified?, accountId? }`; by default "Test Person", `test-person@example.com`), or whoever an `/authorize` request's `login_hint` names by email. Each email always gets the same ULID-shaped account ID.

Like the real service, it checks client secrets and PKCE, uses each code once, rotates refresh tokens (with the 30-second grace for concurrent refreshes, and reuse ending the session), and `/revoke` ends the whole app session. Its `/sign-out` signs out only the browser that follows it (it sets its own cookie at `/authorize`), so tests sharing one fake don't sign each other out. Unlike the real service, it never shows a "Continue as …" page, has no invite-only apps or rate limits, signs out without asking, has no `/userinfo`, and checks only what the shared client relies on, so it's not a test of other OIDC libraries. `signOutEverywhere()` ends every session it has issued, for every test sharing it: use it only where nothing runs alongside.

**Vitest in workerd.** Start it in Node from a global setup and bind its URL as `AUTH_ISSUER`, as this repo binds the WorkOS emulator (`test/fake-issuer-setup.ts` here starts it the same way):

```ts
// test/fake-issuer-app.ts: no Node imports, so the tests can use it too
export const TEST_APP = {
  clientId: "dailies",
  clientSecret: "dailies-secret-for-the-tests-only-0123456789",
  redirectUris: ["https://dailies.test/auth/callback"],
};
```

```ts
// test/fake-issuer-setup.ts, listed in vitest.config.ts's globalSetup
import { startFakeIssuer } from "@questionablefocus/auth-client/testing/node";
import type { TestProject } from "vitest/node";

import { TEST_APP } from "./fake-issuer-app";

export default async function startTheFakeIssuer(project: TestProject) {
  const fakeIssuer = await startFakeIssuer({ apps: [TEST_APP] });
  project.provide("fakeIssuerUrl", fakeIssuer.issuer);
  return () => fakeIssuer.close();
}
```

```ts
// test/provided-context.d.ts
import "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    fakeIssuerUrl: string;
  }
}
```

```ts
// vitest.config.ts
import { TEST_APP } from "./test/fake-issuer-app";

cloudflareTest(async ({ inject }) => ({
  miniflare: { bindings: { AUTH_ISSUER: inject("fakeIssuerUrl"), DAILIES_CLIENT_SECRET: TEST_APP.clientSecret } },
}));
```

A test then plays the browser: it requests `/auth/sign-in` from the Worker, follows the redirect to the fake issuer with `fetch(location, { redirect: "manual" })` (adding `login_hint` to choose who signs in), and requests the callback it's sent back to with the sign-in cookie. The callback URL comes from the request's origin, so register the origin the tests use (`https://dailies.test` above). To test "Sign out of all apps", POST to the app's `/auth/sign-out-of-all-apps`, and fetch the fake issuer's `/sign-out` it redirects to with the `fake_issuer_session` cookie the fake set at `/authorize`.

**Playwright.** Run it as one of the `webServer`s, from a small script, and point the app at it (`AUTH_ISSUER=http://localhost:4181` in the `.dev.vars` the test server reads, copied into the build: see [local runs and end-to-end builds](#local-runs-and-end-to-end-builds)):

```ts
// e2e/fake-issuer.ts, started with `node e2e/fake-issuer.ts`; webServer url: http://localhost:4181/.well-known/jwks.json
import { startFakeIssuer } from "@questionablefocus/auth-client/testing/node";

await startFakeIssuer({
  port: 4181,
  apps: [{ clientId: "dailies", clientSecret: "<the test secret>", redirectUris: ["http://localhost:4180/auth/callback"] }],
});
```

To sign in as someone else in one test, add `login_hint` to the app's redirect to the fake. (Routing the fake's `/authorize` itself doesn't work: Playwright only routes the first URL of a redirect chain, and `/authorize` is reached through the app's redirect.)

```ts
await page.route("http://localhost:4180/auth/sign-in*", async (route) => {
  const response = await route.fetch({ maxRedirects: 0 });
  const location = new URL(response.headers()["location"] ?? "");
  location.searchParams.set("login_hint", "ada@example.com");
  await route.fulfill({ response, headers: { ...response.headers(), location: location.href } });
});
```

## Local development

`.dev.vars` sets `AUTH_ISSUER` and the client secret, `<APP>_CLIENT_SECRET` (`LOCAL_<APP>_CLIENT_SECRET` before the app goes live, in an app with a `secrets` block). Set both: without `AUTH_ISSUER`, a live app's local runs get production's, which can't sign `localhost` in ([local runs and end-to-end builds](#local-runs-and-end-to-end-builds)). The quickest way is the fake issuer: run the Playwright script above with the dev server's callback (`http://localhost:5173/auth/callback`) and set `AUTH_ISSUER` to it. To work against the real sign-in pages, run the auth service locally with the WorkOS emulator (the auth Worker's `.dev.vars` then needs the same secret):

1. In this repo: `cp .dev.vars.example .dev.vars`, set `DAILIES_CLIENT_SECRET` (empty there) to any value of 32 or more characters, then `pnpm db:migrate:local`, `pnpm dev:workos` in one terminal and `pnpm dev` (port 5173) in another.
2. In the app: `AUTH_ISSUER=http://localhost:5173` and the same secret, as `DAILIES_CLIENT_SECRET` (`LOCAL_DAILIES_CLIENT_SECRET` before the app goes live), in `.dev.vars`, then `pnpm dev`.

The development registry accepts the app's callback on any localhost port. The client allows an `http://localhost` issuer, and only that: anywhere else it must be `https`. `__Host-` cookies need a secure context, which Chrome and Firefox count `http://localhost` as; Safari doesn't, so sign in locally with Chrome or Firefox.

## Previews

App previews can't sign in yet: PLAN Q6's preview auth deployment, which would accept callbacks pinned to each app's preview hosts, isn't set up. Until it is, set `AUTH_ISSUER` to `""` in `previews.vars`, so `authClient()` returns null: show sign-in as unavailable there, and everything else as for a signed-out person.

That empty issuer is the only thing keeping previews out, so don't count on a preview having no client secret. In wrangler 4.177, a new preview starts from the Worker's Preview base config (set in the dashboard or with `wrangler preview base-config secret`), secrets included, unless it's uploaded with `--ignore-base-config`, and every later upload to a preview carries over the `secret_text` bindings of its latest deployment. So never give a preview a client secret, nor put one in the base config, and keep a Worker test that runs with a client secret and no issuer and finds sign-in off, as dailies does (`test/without-sign-in/`). Don't point a preview at the fake issuer either: anyone who found it could sign in as anyone.

## Releasing and upgrading the client

The client is released by publishing it to GitHub Packages, which `.github/workflows/publish-client.yml` does when a `client-v<version>` tag is pushed:

1. In a PR, bump `version` in `packages/client/package.json` and say what changed for apps in `packages/client/CHANGELOG.md`, with the steps for anything they must change. Semver: a patch for fixes, a minor for anything new and compatible, a major (or, before 1.0, a minor) for anything an app must change.
2. After merging, the coordinator tags the merge commit with that version and pushes the tag:

   ```sh
   git fetch origin && git tag client-v0.2.0 origin/main && git push origin client-v0.2.0
   ```

3. The workflow checks the tag names the version in `package.json` and is on `main`, builds the client, runs the typecheck and the Worker tests (the client's own included), and publishes it with the workflow's token.

A version is published once: the registry refuses one it already has, so pushing a tag again fails the workflow. Fix a bad release with a new version, never by moving a tag.

An app upgrades with `pnpm add @questionablefocus/auth-client@^0.2.0` (before 1.0, `^0.1.0` doesn't reach `0.2.0`), or gets patches from `pnpm update` or Dependabot. The client's own dependency, `oauth4webapi`, is a caret range, so apps get its fixes from their own lockfile updates.

### Who can install it

The package is private, and stays private: GitHub publishes a new package as private, and a package made public can never be made private again, while this repo is going private. Being linked to this repo (`repository` in its `package.json`), it inherits this repo's access (its collaborators, teams and org members, not the public while the repo is public), so those people can install it with their own token.

Apps' CI and Dependabot install it with their own `GITHUB_TOKEN`, which can only read the package once the app's repo is granted access. After the package's first publish, an org owner opens it (`github.com/orgs/questionablefocus/packages/npm/package/auth-client`), goes to "Package settings" → "Manage Actions access", and adds hiking and dailies with the Read role. A new app's repo is added the same way. Don't change its visibility. While an app's repo is public, workflows from its forks' pull requests may be able to read the package too: that's acceptable while the client's source is public here, but worth knowing once it isn't.

## Rules for app authors

- **Key the app's data on `session.accountId` only**, never on `email`. The account ID is the same in every Questionable Focus app and never reused; an email address can change, and two accounts can have held the same one. `emailVerified` says whether the provider confirmed the address.
- **Set `getSession`'s `headers` on every response, with `addSessionCookies`**, or refreshed sessions are lost, and a sign-out can be undone by the session refreshed on its way in (see [Read the session](#5-read-the-session)).
- **Never cache a page for one person as everyone's.** Signed-in pages are per person.
- **Only sign out from a POST**, with `auth.signOut` or `auth.signOutOfAllApps`, from the app's own pages (they refuse anything else).
- **Send people back to paths on the app only.** The client already refuses anything else as `returnTo` and `redirectTo`; don't build redirects around it.
- **Keep the client secret secret**: a Worker secret only, never in the repo, `vars`, logs, chat or issues. Don't log tokens or cookies.
- **Use `__Host-` cookies** (the client insists on it for its own), and don't give its cookies a `Domain`: each app's session belongs to that app alone.
- **Talk to the auth service only**, through the client. Apps never talk to WorkOS.
