# Auth

One Questionable Focus account for every app. The central sign-in at [auth.questionablefocus.com](https://auth.questionablefocus.com), used by [hiking](https://hiking.questionablefocus.com), [dailies](https://dailies.questionablefocus.com) and future apps.

People sign in with a social provider (no passwords), from whichever app they're using, and are sent back to where they were. Identity is handled by [WorkOS](https://workos.com) behind our own sign-in pages. See [PLAN.md](PLAN.md) for the design and roadmap.

## Features

Built:

- Sign in and sign up with Google or Microsoft on our own page (`/sign-in`), through WorkOS. The first sign-in creates the Questionable Focus account
- An account page at `/` for signed-in people, and a short explanation with a link to sign in for everyone else. Kept out of search results for now. It shows who you are (name, email, picture) and "Sign out of all apps", and is your apps dashboard: "Your apps" lists the apps you've signed in to, most recently used first, each with a one-line description, a link to it and when you last used it; "More from Questionable Focus" lists the other apps you may use (never an invite-only app you don't have access to). Under "Your apps", each app signed in from this browser says "Signed in on this device", with "Sign out of <app>": it ends that app's sign-in from this browser only, leaving you signed in here, to your other apps and on other devices; the app notices within 15 minutes, and your next sign-in to it from this browser asks "Continue to <app> as … / Not you?"
- Friendly pages when a sign-in doesn't finish: cancelled, the provider's error, an expired or mismatched sign-in, WorkOS unavailable. Where WorkOS isn't set up (no `WORKOS_API_KEY`), sign-in says it isn't available yet
- A rare "Confirm this is your email" step (`/check-email`) for when WorkOS can't confirm a person owns their inbox, for example the first time they sign in with a second provider: they enter the code WorkOS emailed them, once, to finish signing in
- Signing in to an app (OIDC-shaped authorization code + PKCE): `/authorize` checks the app and its callback against the app registry, sends a signed-out person through sign-in and back, checks the account may use the app, asks "Continue to <app> as …" the first time an account uses an app (silent after, with "Not you?" to switch account), and returns to the app's callback with a one-time code, which the app's server exchanges at `/token` for a signed ID token (ES256, checked against `/.well-known/jwks.json`) and an access token for `/userinfo`. `/.well-known/openid-configuration` describes it all for OIDC client libraries
- Apps staying signed in: each app sign-in gets a refresh token (30 days from its last use), which the app's server exchanges at `/token` for new tokens. Every refresh replaces the refresh token and checks again that the account exists, the person hasn't signed out here, and the app still allows them. Reusing an old refresh token signs that app session out
- Signing out: an app signs the person out of itself by revoking its refresh token at `/revoke`, and the next sign-in from that browser asks "Continue to <app> as … / Not you?", even for an app already used. "Sign out of all apps", on the account page or at `/sign-out` (linked from apps' signed-out pages, and coming back to them), ends the auth session and every app session from it; apps notice at their next refresh, within 15 minutes
- Rate limits on the sign-in endpoints
- A shared client for apps, `@questionablefocus/auth-client` (`packages/client`), published to GitHub Packages' npm registry by pushing a `client-v<version>` tag, with a testing kit (a fake auth service for apps' tests), and a guide to integrating an app, [docs/integrating-an-app.md](docs/integrating-an-app.md)
- `GET /api/health`, reporting the environment, the deployed commit and the Worker version

Planned:

- Later: account settings, billing

## Architecture

A [React Router](https://reactrouter.com) v8 app (framework mode, server-rendered) running as a Cloudflare Worker, with Tailwind. Same stack, scripts and CI as hiking and dailies. Production is served only from the custom domain `auth.questionablefocus.com` (`workers_dev` and `preview_urls` are off, so there are no workers.dev or version preview URLs).

Code layout: `app/` is the React Router app (routes in `app/routes.ts`, server-only modules in `app/lib/*.server.ts`), `workers/app.ts` is the Worker entry (it adds the security headers), `migrations/core/` the D1 migrations, `test/` the Worker tests and `e2e/` the Playwright tests. `packages/client/` is the shared client for apps (not part of the Worker), and `docs/` the guide to integrating an app.

| Endpoint | Returns |
|---|---|
| `GET /` | The account page and apps dashboard when signed in, otherwise a short explanation and a link to `/sign-in` |
| `POST /?index` | "Sign out of <app>" on the dashboard (CSRF): `app`, a registered app's ID. Signs this browser out of that app and redirects to `/`, where for 15 minutes the app's entry says it will sign the person out within 15 minutes; 400 for an unknown app |
| `GET /sign-in` | The sign-in page: "Continue with Google" and "Continue with Microsoft". Sends a signed-in person to `/`. With an app sign-in's parameters (from `/authorize`), it says which app, and a signed-in person goes back to `/authorize` |
| `POST /sign-in` | Starts a sign-in with the chosen `provider`, carrying any app sign-in in the URL, and redirects to it through WorkOS. "Sign-in isn't available yet" (503) while `WORKOS_API_KEY` is unset |
| `GET /authorize` | An app's sign-in link: `client_id`, `redirect_uri`, `response_type=code`, `state`, `code_challenge`, `code_challenge_method=S256`, optional `nonce` and `scope` (`openid email profile`). An unknown app or callback gets "This sign-in link isn't right" (400) and is never redirected; other problems go back to the callback as an OAuth `error` with the `state`. Signed out: to `/sign-in` with the request. Signed in: "You don't have access to <app>" (403) for an invite-only app that doesn't list the account, "Continue to <app> as …" the first time or after signing out of an app, otherwise straight back to the callback with `code` and `state` |
| `POST /authorize` | The Continue page's buttons, posted to the same URL: `intent=continue` records the app's use and redirects to the callback with a code; `intent=not-you` signs out of all apps and goes back to `/sign-in` with the same request |
| `POST /token` | An app's server exchanges a code (`grant_type=authorization_code`, `code`, `redirect_uri`, `code_verifier`) or refreshes (`grant_type=refresh_token`, `refresh_token`), with the app's client secret as HTTP Basic or `client_id` and `client_secret` in the form. Returns `{ access_token, token_type: "Bearer", expires_in: 300, id_token, refresh_token }`, or an OAuth error: `invalid_grant` for a code that's used, expired, or doesn't match the app, callback or verifier, or a refresh token that's retired, revoked or expired, or whose person has signed out or lost access; `invalid_client` (401) for a wrong secret; `server_error` (503) while the app's secret or the signing key isn't set |
| `POST /revoke` | An app's server signs the person out of the app (RFC 7009): `token` (the refresh token), with the same client authentication as `/token`. An empty 200 for any token, whether or not it knows it |
| `GET` or `POST /userinfo` | With `Authorization: Bearer <access token>`: the person's `sub`, `email`, `email_verified`, `name` and `picture`, while the token (5 minutes) and their auth session last. Otherwise 401 with a `WWW-Authenticate: Bearer` challenge |
| `GET /.well-known/jwks.json` | The public keys ID tokens are signed with (`{ "keys": [] }` until one is set) |
| `GET /.well-known/openid-configuration` | OpenID Connect discovery: issuer (this origin), endpoints (including `revocation_endpoint`), the `authorization_code` and `refresh_token` grants, ES256, `S256`, the client authentication methods |
| `GET /callback/workos` | Where WorkOS sends the person back. Starts a session and redirects to `/`, or explains what went wrong |
| `GET /check-email` | The code entry page, when a sign-in is waiting for an emailed code. Otherwise "This sign-in has expired" |
| `POST /check-email` | Finishes the sign-in with the `code`: redirects to `/`, asks again if the code is wrong, or says to start again if it has expired |
| `GET /sign-out` | "Sign out of all Questionable Focus apps?" (OIDC end-session endpoint), by GET, with optional `client_id`, `post_logout_redirect_uri` (registered for that app, so it needs `client_id`), `state` and `id_token_hint`. Someone already signed out goes straight back. An unregistered return address gets "This sign-out link isn't right" (400), never a redirect |
| `POST /sign-out` | Signs out of all apps: revokes the session and its app sessions, clears the cookie and redirects to the app's `post_logout_redirect_uri` (with `state`), or `/` |
| `GET /api/health` | `{ "status": "ok", "environment": "production", "commit": "<sha>", "version": { "id", "deployedAt" } }`, never cached. `commit` is the Git commit the build came from (`APP_COMMIT_SHA` in CI, `git rev-parse HEAD` locally, `dev` outside a Git checkout) |

**WorkOS.** Only this service talks to WorkOS. `createWorkOSClient(env)` (`app/lib/workos.server.ts`) builds the `@workos-inc/node` client from the Worker env, and throws if `WORKOS_API_KEY` or `WORKOS_CLIENT_ID` is missing:

| Variable | Production | Tests and local development |
|---|---|---|
| `WORKOS_API_KEY` | Required secret: the WorkOS production environment's API key | `sk_test_default`, the emulator's key |
| `WORKOS_CLIENT_ID` | `vars` in `wrangler.jsonc`: the production client | Any value: the emulator accepts every client ID |
| `WORKOS_API_URL` | Empty in `vars`: the real API | The [WorkOS emulator](https://github.com/workos/emulate), e.g. `http://localhost:4100` |

The SDK's `workerd` export uses `fetch` and Web Crypto and imports no `node:` modules.

**Signing in.** The sign-in page's buttons POST to `/sign-in`, which records a `pending_sign_ins` row (hashed state, PKCE verifier, 10-minute expiry), sets the `__Host-qf_sign_in` cookie that finds it, and redirects to WorkOS's authorization URL for the provider. `/callback/workos` takes the row named by the cookie (once: it's deleted), checks the state, exchanges the code with the verifier, finds the account by WorkOS user ID (or creates it), updates its email, name and picture, and starts a new session in `__Host-qf_session` (400 days). Rarely, WorkOS answers `email_verification_required` instead (for example, the first time someone who signed up with Google signs in with Microsoft), the callback pauses the sign-in in a new `pending_sign_ins` row holding WorkOS's pending token, found by a new `__Host-qf_sign_in` cookie, and sends the person to `/check-email` to enter the code WorkOS emailed them. Sign-out revokes the session and, in the background, the WorkOS session it started.

**Signing in to an app.** The app registry (`app/apps.ts`) is code: each app's ID (the OAuth `client_id`), name, one-line description (for the dashboard), home URL, access (`open` or `invite_only`), callbacks and post-logout redirects (its home page) per environment and the name of the secret holding its client secret. `APP_ENVIRONMENT` picks the environment: production accepts only exact `https://` callbacks, previews only the app's own `https://pr-<number>-<app>.questionable-focus.workers.dev/auth/callback`, and development (local runs and the tests) only `http://localhost:<port>/auth/callback`; anything but `preview` or `development` counts as production. Registered: `hiking` and `dailies`, plus `fake-app` and `fake-invite-only-app` in development only. `/authorize` checks the app and callback before anything else, so it never redirects anywhere unregistered. A signed-out person's request rides in the sign-in page's URL and then in their `pending_sign_ins` row, and the finished sign-in goes back to `/authorize` with it. Continuing records the app in `app_usage` (with `last_used_at`, which each successful refresh moves on too, for the dashboard's "Last used") and issues a one-time code (stored hashed, 60 seconds) in `authorization_codes`. At `/token` the app authenticates with the secret named in the registry, and the code is taken once, in one atomic update, then checked against the app, callback and PKCE verifier and the auth session it was issued in. Tokens are signed with Web Crypto (`app/lib/signing-keys.server.ts`, `app/lib/app-tokens.server.ts`). The ID token carries `iss` (this origin), `sub` (the account ID), `aud` (the app ID), `iat`, `exp` (5 minutes), and `nonce`, `email`, `email_verified`, `name` and `picture` (each when there is one). The access token is an RFC 9068 JWT (`typ: at+jwt`, `aud` this origin, with the app's `client_id` and the auth session's `sid`), good at `/userinfo` for 5 minutes while that session is live. Nothing is stored for either. The code also starts an app session (`app_sessions`) with a refresh token, `<app session ID>.<secret>`, stored hashed. A refresh takes the current token in one atomic update, replaces it and extends the session to 30 days from now, then checks the account, its auth session and app access again (`app/lib/app-sessions.server.ts`, `app/lib/token-exchange.server.ts`). Any older token from the same app session revokes it, except the one just replaced presented again within 30 seconds, which gets the same new token (kept encrypted under a key derived from the old token). `/revoke` revokes the app session and marks its auth session (`sessions.confirm_next_app_sign_in`) so the next `/authorize` shows the Continue page; continuing clears it. "Sign out of <app>" on the dashboard revokes that app's app sessions from this auth session, uses up its unredeemed codes from it, and marks only that app (`confirm_next_sign_in_to_app`, migration 0008), so only the next `/authorize` for that app shows the Continue page; continuing to it clears that mark. Revoking an auth session revokes its app sessions in the same write (a trigger, migration 0006).

**Secrets for app sign-in**, set in production. Wherever one is missing or empty (in development, say), the endpoints that need it fail closed:

| Secret | What it is | Tests and local development |
|---|---|---|
| `ID_TOKEN_SIGNING_KEYS` | A JWK Set of private ES256 (P-256) keys, each with a `kid`. The first signs; all are published, so keys can be rotated. Production's is its own, newly made key | Test keys in `vitest.config.ts` and `.dev.vars.example`, refused outside development |
| `HIKING_CLIENT_SECRET`, `DAILIES_CLIENT_SECRET` | Each app's client secret, as named in `app/apps.ts`, the same value as on the app's own Worker | `FAKE_APP_CLIENT_SECRET`, in `vitest.config.ts` and `.dev.vars.example`. Empty in `.dev.vars.example`: set one to run that app against a local auth service |

**Required secrets.** `wrangler.jsonc` lists `WORKOS_API_KEY`, `ID_TOKEN_SIGNING_KEYS`, `HIKING_CLIENT_SECRET` and `DAILIES_CLIENT_SECRET` in `secrets.required`, so a deploy fails if one of them isn't set on the Worker. Set them with `pnpm exec wrangler secret put <NAME>`, never in the repo; `wrangler secret list` shows which are set. Because of that `secrets` block, wrangler loads from `.dev.vars` only the required secrets and the names in `vars`, and silently ignores any other. So `FAKE_APP_CLIENT_SECRET`, which only local runs and the end-to-end tests use, is declared as an empty var (the fake app isn't registered in production anyway), and a new name that local runs need must be declared too. A required secret missing from `.dev.vars` only gets a warning. Without a `.dev.vars` file at all, wrangler reads the required secrets from `.env` or the shell's environment instead, so don't run this repo with a real `WORKOS_API_KEY` exported. The build copies `.dev.vars` into `build/server` with only the required secrets, which is why `pnpm preview` and Playwright copy it again in full.

**Data.** One D1 database, bound as `CORE_DB`: `auth-core` in production and `auth-preview-core` for PR previews (declared in `wrangler.jsonc`'s `previews` block, ready for when previews are set up). Tables: `accounts`, `pending_sign_ins`, `sessions`, `app_usage`, `app_access`, `authorization_codes`, `app_sessions` and `confirm_next_sign_in_to_app` (PLAN 1.5). IDs are ULIDs, times ISO 8601 UTC strings, and session tokens, sign-in tokens, states, authorization codes and refresh tokens are stored as SHA-256 hashes.

**Rate limits.** Two [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) bindings count requests per sender (an IPv4 address, IPv4-mapped IPv6 addresses included, or an IPv6 /64) and endpoint. `SIGN_IN_REQUESTS` allows 60 a minute to each browser endpoint: `POST /sign-in`, `/authorize`, `/callback/workos`, `POST /check-email` and `POST /sign-out`. `APP_SERVER_REQUESTS` allows 600 a minute to each endpoint app servers call, `POST /token`, `POST /revoke` and `/userinfo`, since apps refresh and check tokens far more often than people start signing in. Over the limit, the answer is 429 with `Retry-After: 60`.

**Security headers.** `workers/app.ts` adds `Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'; object-src 'none'`, `Referrer-Policy: same-origin` and `X-Content-Type-Options: nosniff` to every response the Worker gives (static assets are served before it), `Strict-Transport-Security` over HTTPS, and `Cache-Control: no-store` unless the route set its own (the public `.well-known/*` metadata is cacheable for five minutes). `same-origin` rather than `no-referrer`: with `no-referrer` browsers send `Origin: null` on form posts, which React Router's action CSRF check refuses. Every cookie is `__Host-` prefixed, `HttpOnly`, `Secure` and `SameSite=Lax`. Every POST form carries a CSRF token, checked against the `__Host-qf_csrf` cookie.

Server code reads bindings with `import { env } from "cloudflare:workers"`. `pnpm typegen` writes their types to `worker-configuration.d.ts` (gitignored). The Cloudflare Vite plugin is kept on v1, as in the sibling repos: v2 needs `cloudflare.config.ts` and the `cf` CLI, and Wrangler can't deploy its builds.

## Integration

Apps sign in with the shared client, `@questionablefocus/auth-client`, as [docs/integrating-an-app.md](docs/integrating-an-app.md) describes: register the app in `app/apps.ts`, set its client secret on both Workers, install the client from GitHub Packages (an `.npmrc` for the `@questionablefocus` scope, a token with `read:packages`, then `pnpm add @questionablefocus/auth-client@^0.3.0`), and add `/auth/sign-in`, `/auth/callback` and `/auth/sign-out`. The callback hands the app who signed in along with the response that signs them in, so it can act on them first (dailies claims the device's player). The client keeps the app's session in an encrypted `__Host-` cookie, refreshes it with `/token` once it's 15 minutes old, and revokes it at `/revoke` on sign-out, or with `signOutOfAllApps`, revokes it and goes on to `/sign-out` to sign out of all apps. Its light entries, `/cookies` and `/errors`, let apps tell signed-in requests apart and handle sign-in errors without loading the client's OAuth library. Hiking and dailies sign in with it in production (PLAN A7, A8 and Go-live).

**The client** (`packages/client`) is TypeScript in `src/`, built with `tsc` into `dist/` (plain ESM JavaScript and `.d.ts` files, gitignored), which is what's published. `pnpm client:build` builds it (`pnpm build` in `packages/client`, which `pnpm publish` runs first), and `pnpm typecheck`, `pnpm test` and the end-to-end tests do so first, so a fresh clone needs no extra step (run `pnpm client:build` once if your editor can't find its types). Its one runtime dependency is `oauth4webapi`. It's a pnpm workspace package (`pnpm-workspace.yaml`), installed with its own dependencies and used by the root as a dev dependency (`workspace:*`), so the tests import its build as apps do, and working on this repo needs no GitHub Packages token. It's released by pushing a `client-v<version>` tag (see Deploys below).

Other apps can use any OIDC client library instead, pointed at `https://auth.questionablefocus.com/.well-known/openid-configuration` (authorization code with PKCE `S256`, `client_secret_basic` or `client_secret_post`). `test/oidc-library.test.ts` signs in, refreshes and signs out with `oauth4webapi`, which openid-client and Auth.js build on.

## Development

### Prerequisites

- Node 24 (see `.nvmrc`) and pnpm 10 (`corepack enable` picks up the version in `package.json`).
- For deploys only: access to the **Questionable Focus** Cloudflare account, then `pnpm exec wrangler login`. Local development and tests need no Cloudflare login.

### Commands

| Command | What it does |
|---|---|
| `pnpm install` | Install dependencies |
| `pnpm dev` | Dev server with hot reload, running in the Workers runtime |
| `pnpm dev:workos` | The WorkOS emulator on port 4100, with sign-in pages, seeded from `workos-emulate.config.yaml` |
| `pnpm lint` / `pnpm lint:fix` | Lint with [oxlint](https://oxc.rs/docs/guide/usage/linter) |
| `pnpm format` / `pnpm format:check` | Format with [oxfmt](https://oxc.rs/docs/guide/usage/formatter) |
| `pnpm typecheck` | Build the client, generate Worker and route types, then type-check |
| `pnpm client:build` | Build the shared client (`packages/client/src`) into `packages/client/dist` (gitignored), as it's published |
| `pnpm db:migrate:local` / `db:migrate:preview` / `db:migrate:production` | Apply the D1 migrations in `migrations/core` to the local, preview or production database. CI migrates production before each deploy |
| `pnpm test` | Build the client and the Worker, then run the Worker tests (Vitest with `@cloudflare/vitest-plugin`) against the built Worker, through HTTP, each file with a freshly migrated local D1. They start their own WorkOS emulator (see Testing) |
| `pnpm e2e` | Playwright tests, desktop and mobile Chromium, against a production build on port 4182 (with the local D1 migrated) and its own interactive WorkOS emulator on the next port, seeded from `workos-emulate.config.yaml` and the fake app (`e2e/fake-app/server.ts`) on the one after (set `PLAYWRIGHT_PORT` to use others, and `PLAYWRIGHT_WORKOS_PORT` or `PLAYWRIGHT_FAKE_APP_PORT` for one alone). Run `pnpm exec playwright install chromium` once first |
| `pnpm preview` | Build and serve the production build locally, with your `.dev.vars` (the build's own copy keeps only the required secrets) |
| `pnpm deploy:production` | Build, migrate production D1 and deploy to production by hand, tagged with the current commit. Normally CI does this |

### Running locally against the WorkOS emulator

1. `cp .dev.vars.example .dev.vars`. Its defaults point at the emulator.
2. `pnpm db:migrate:local` to create the local database.
3. `pnpm dev:workos` in one terminal. The emulator holds the users in `workos-emulate.config.yaml`, and its sign-in page lists them. It only signs in users it holds (any other address comes back as "We couldn't sign you in"), so add more to the seed file, or through its API, to sign up someone new.
4. `pnpm dev` in another, then open `/sign-in`.

### Running locally against WorkOS staging

Staging is the real WorkOS, with Google's and Microsoft's sign-in pages. Start from `.dev.vars.example`, and change these:

```
WORKOS_API_KEY=<the staging API key, from the WorkOS dashboard>
WORKOS_CLIENT_ID=client_01JPJHZN8G9VCX2DJA6ETB34ZM
WORKOS_API_URL=
```

An empty `WORKOS_API_URL` means the real API. Keep `ID_TOKEN_SIGNING_KEYS` and `FAKE_APP_CLIENT_SECRET` from `.dev.vars.example` if you also want to test app sign-in locally against staging. Staging accepts the redirect `http://localhost:5173/callback/workos`, so run `pnpm dev` on its default port.

### Testing

- **Worker tests** share one WorkOS emulator for the run (`test/global-setup.ts`), bound to the Worker as `WORKOS_API_URL`. It's never emptied, and test files run in parallel, so each test seeds its own users with `seedWorkOSUser` (`test/support/workos-emulator.ts`), which makes every email unique, and names who signs in with `loginHint`. Tests never assert on what else the emulator holds, such as how many users. It redirects only to `localhost` and `auth.test`, the host the tests use.
- **Sign-in without WorkOS set up, and WorkOS failures** (`test/sign-in-without-workos.test.ts`) change the Worker's `env` for one test's requests with `withWorkerSettings` (`test/support/env.ts`), which changes it back even if the test fails: no API key or client ID, a key the emulator refuses, and an address nothing listens on. Miniflare logs that last one as "Network connection lost"; the Worker handles it.
- **"Check your email"** (`test/check-email.test.ts`): the emulator only asks for an emailed code on password sign-ins, so the tests take its real `email_verification_required` from a password sign-in and hand it to the step the callback takes when the code exchange fails (`test/support/email-verification.ts`). That's the only place tests import the app's code: oxlint refuses `~/…` imports in `test/` and `e2e/` otherwise, and the tests call the emulator through their own client (`test/support/workos-emulator.ts`).
- Each test file gets its own local D1, migrated before it runs (`test/support/apply-migrations.ts`).
- **Apps.** The tests run the Worker as `development` (`APP_ENVIRONMENT` in `vitest.config.ts`; Playwright gets it from `.dev.vars.example`), so the registry has the fake apps and accepts localhost callbacks. `test/support/app-sign-in.ts` makes `/authorize` links as the fake app would. `test/app-registry.test.ts` switches `APP_ENVIRONMENT` to check what production and previews accept. Each `TestBrowser` sends its own IP address, and so does each app-server request (`test/support/app-server.ts`), so rate limits count each test's browser and app server separately. The Worker tests run with lower limits than production (`vitest.config.ts`), and `test/rate-limits.test.ts` checks every rate-limited endpoint against them. `TestBrowser.clone()` copies a browser's cookies to replay them, so tests never name the service's cookies. Invite-only access is granted through the database (`test/support/app-access.ts`), since nothing does it over HTTP yet. `test/token.test.ts` checks the ID tokens with [`jose`](https://github.com/panva/jose), and `test/oidc-library.test.ts` runs a whole sign-in, refresh and sign-out with [`oauth4webapi`](https://github.com/panva/oauth4webapi), as apps' libraries would. `test/refresh.test.ts` covers refreshing, reuse and `/revoke`.
- **The shared client** (`test/app-client.test.ts`) signs in to the fake app through the Worker, as an app's server would, with `TestBrowser` as the person's browser: the return to the page it started from (and never anywhere off the app), its encrypted cookie, refreshing, "Sign out of all apps" reaching it, signing out of the app (and that it wins over a session refreshed on the way in, and refuses GETs and other sites), an unreachable auth service or keys, and callbacks it must refuse.
- **The testing kit** (`test/fake-issuer.test.ts`) signs in with the client against the fake issuer, in-process and, started in Node by `test/fake-issuer-setup.ts` as apps' global setups will, over HTTP: the default person and `login_hint`, refreshes, signing out of the app (the whole session) and of all apps (only that browser), what it refuses, and that its endpoint paths match this Worker's.
- **The fake app** (`e2e/fake-app/server.ts`) is a plain Node server Playwright starts next to the Worker, signing in with the shared client as a real app does: its three routes, a session checked with the auth service once it's older than `FAKE_APP_REFRESH_SECONDS` (1 second in Playwright), and a signed-out page linking to `/sign-out`. `e2e/app-sign-in.spec.ts` signs a new person up through it, signs out of it and back in ("Continue as … / Not you?"), lets a second person in with "Not you?", and checks "Sign out of all apps" reaches it at its next refresh. `test/sign-out.test.ts` covers the same on the Worker, with `/sign-out`'s redirect rules and CSRF.
- **Playwright** starts the emulator with `--interactive`, so the provider step is a sign-in page that tests fill in, and points the app at it rather than at a developer's `.dev.vars` (unless Playwright reuses a server already running on its port). The emulator's page only signs in users it holds, so a sign-up test first adds the person to the emulator (`e2e/support/workos-emulator.ts`), as Google would know them.

### Deploys

**Pull requests.** CI first works out which files the PR changes, then runs only the checks those files can affect:

| Check | Runs when the PR changes |
|---|---|
| **Lint, format and typecheck** | Anything but Markdown and `docs/` |
| **Worker tests** | The app (`app/`, `public/`, `workers/`, `migrations/`, `scripts/`, `package.json`, `pnpm-lock.yaml`, `.nvmrc`, `.dev.vars.example`, the Vite, React Router, TypeScript and Wrangler config), the client (`packages/`), `test/`, `vitest.config.ts`, or CI itself (`ci.yml`, `.github/actions/`) |
| **End-to-end tests** | The app, the client, `e2e/`, `playwright.config.ts`, `workos-emulate.config.yaml`, or CI itself |

A single **CI result** check sums them up (skipped checks pass), so it's the only check branch protection needs. A docs-only PR runs none of them. Superseded PR runs are cancelled. There are no PR previews yet.

**Merging to `main`.** CI doesn't repeat the checks, because the PR ran them. It compares the merge with the commit production runs (from `/api/health`). If anything that can change production differs, CI builds, applies any new D1 migrations to `auth-core`, deploys to https://auth.questionablefocus.com and checks that `/api/health` reports the new commit. Docs, the client (`packages/`), the tests (`test/`, `e2e/`, their config, the Playwright browser action and `workos-emulate.config.yaml`), local tooling config (`.dev.vars.example`, `.oxlintrc.json`, `.oxfmtrc.json`, `.gitignore`, `.mcp.json`), `dependabot.yml` and the client's publish workflow don't count. When `pnpm-lock.yaml` or the Playwright browser action changes, CI also caches the Playwright browser on `main`, because PR runs can only restore caches from `main` or their own branch.

**Releasing the client.** Pushing a `client-v<version>` tag runs `.github/workflows/publish-client.yml`, which publishes `packages/client` to GitHub Packages with the workflow's own token (`packages: write`), so it needs no secret. See [Releasing and upgrading the client](docs/integrating-an-app.md#releasing-and-upgrading-the-client).

### GitHub secret

CI deploys need one repository secret, `CLOUDFLARE_API_TOKEN`. The deploy job fails with a clear error if it's missing. Create it as an account API token limited to the Questionable Focus account and the `questionablefocus.com` zone, with:

| Scope | Permission | Used for |
|---|---|---|
| Account | Workers Scripts: Edit | Deploys |
| Zone (`questionablefocus.com`) | Workers Routes: Edit | The `auth.questionablefocus.com` custom domain |
| Account | D1: Edit | Migrating `auth-core` before each deploy |

The account ID is set in `wrangler.jsonc`, so no account ID secret is needed.

### Dependency updates

Dependabot opens weekly grouped PRs for npm packages and GitHub Actions (`.github/dependabot.yml`). Actions are pinned to commit SHAs, and Dependabot keeps the pins up to date. Major versions of `@cloudflare/vite-plugin` are ignored (see Architecture).
