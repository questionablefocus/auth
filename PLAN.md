# Build Plan

How we get from an empty repo to one Questionable Focus account that signs people in to every app on `*.questionablefocus.com`, from a central sign-in at `auth.questionablefocus.com`, in small PRs that each ship something usable.

- **Part 1**: direction (product, architecture, domain model, testing)
- **Part 2**: roadmap
- **Part 3**: open questions. Answer inline under each one.
- **Decisions log** at the bottom

---

## Part 1: Direction

### 1.1 Product

- **One account for every app.** A person signs up once, from whichever app they arrived at, and the same account then signs them in to every other Questionable Focus app. Today's apps are [hiking](https://hiking.questionablefocus.com) and [dailies](https://dailies.questionablefocus.com); future apps plug in with a registry entry and a few lines of client code.
- **Social sign-in only.** No usernames or passwords. People continue with Google or Microsoft (Q2; more providers can be added later). Sign-up and sign-in are the same action: the first sign-in creates the account.
- **Our own pages.** Sign-in, sign-up, "continue to app" and account pages are built here, in the Questionable Focus style. We do not use WorkOS's hosted AuthKit UI.
- **Back to where you were.** Every sign-in starts from an app and ends back on the exact page the person left, on that app.
- **Know which apps you use.** Each account remembers the apps it has signed in to. That becomes the "your apps" dashboard later (quick links), and is the hook for per-app access control (Q1) and, later, billing (possibly on its own subdomain).
- **Apps keep their own data.** This service knows who someone is and which apps they use. Plans, puzzles, streaks and so on stay in each app, keyed by the account ID this service gives them.

### 1.2 How a sign-in works

The auth service is a small **OpenID Connect–shaped identity provider** for our own apps, with WorkOS behind it doing the social logins. Apps never talk to WorkOS; only `auth.questionablefocus.com` does. Using the standard authorization-code + PKCE shape (rather than a shared cookie on `.questionablefocus.com`) means:

- each app has its own session cookie (`__Host-` prefixed, never shared with other subdomains), so one compromised or buggy app can't read another app's session;
- the auth service decides, on every sign-in, whether this account may use this app (Q1), and records that it did;
- apps can use any standard OIDC client library, and future apps (including native apps) work the same way.

```
 hiking.questionablefocus.com                auth.questionablefocus.com                   WorkOS        Google/Apple/…
 ────────────────────────────                ──────────────────────────                   ──────        ──────────────
 1. "Sign in" ──────────────────────────────▶ /authorize?client_id=hiking
                                               &redirect_uri=…/auth/callback
                                               &state=…&code_challenge=…
                                             2. Not signed in here: our sign-in page
                                                "Continue with Google"  ────────────────▶ getAuthorizationUrl ──▶ consent
                                                                                          ({ provider })
                                             3. /callback/workos ◀──────────────────────── code ◀───────────────────┘
                                                authenticateWithCode → auth session
                                                (already signed in? steps 2–3 are skipped)
                                             4. App access check (Q1); first time on this
                                                app? "Continue to Hiking as …" (Q4)
 5. /auth/callback?code=…&state=… ◀──────────
 6. POST /token (code + verifier + app secret) ▶
    ◀── ID token (account ID, email, name, picture)
 7. App sets its own session cookie and
    returns the person to the page they left
```

- **Redirect safety.** Each app registers its exact callback URLs. `/authorize` refuses anything else and never redirects to an unregistered URL, so there's no open redirect. The page to return to after sign-in is kept by the app (in its own `state`), not passed through the auth service.
- **Second app, same person.** Because the auth service keeps its own session, signing in to a second app is one tap ("Continue to Dailies as Marcus", with a "Not you?" link) the first time, and silent after that (Q4).
- **Signing out** of an app ends that app's session, and the app's sign-out page offers "Sign out everywhere". After an app sign-out, the next sign-in from that browser always shows "Continue as … / Not you?", even on an app already used, so the next person on a shared device is never silently signed in as the last one. "Sign out everywhere" ends the auth session and every app session. Sign-out endpoints are POST with CSRF protection.
- **Changes reach apps quickly.** App sessions are checked with the auth service at least every 15 minutes (a refresh-token exchange). Each refresh re-checks that the account still exists, its auth session isn't revoked and the app still allows it (Q1), so a sign-out everywhere or an access change reaches every app within 15 minutes.

### 1.3 WorkOS

- **User Management API, no hosted UI.** `userManagement.getAuthorizationUrl({ provider: "GoogleOAuth" | "MicrosoftOAuth", redirectUri, state, codeChallenge })` sends the person straight to the provider, skipping AuthKit's pages. `authenticateWithCode` finishes it and returns the WorkOS user plus access and refresh tokens.
- **Accounts and linking.** WorkOS creates the user on first sign-in and links providers that share a verified email address to the same user. We never link accounts ourselves: an account is found by `workos_user_id` only, never by email. Our account ID is our own ULID, mapped to the WorkOS user ID, so we're never locked to WorkOS IDs. A WorkOS user deleted and later signing in again gets a new account.
- **Rarely, an emailed code.** A normal Google or personal Microsoft sign-in goes straight through, with no code. WorkOS asks for one only when it can't confirm the person owns their inbox, for example when a second provider is first linked to an account that already exists with the same email (someone who signed up with Google signs in with Microsoft for the first time), or for work and school Microsoft addresses, which it always treats as unverified. It then refuses to finish the sign-in: `authenticateWithCode` fails with `email_verification_required` and a pending token, WorkOS emails a code, and our "Confirm this is your email" page (`/check-email`) finishes the sign-in with the token and the code. The page says why it's appearing and that it's a one-off. A5 checks against WorkOS staging when it really appears.
- **Microsoft** means personal Microsoft accounts by default (WorkOS uses Microsoft's `/consumers` endpoint); work/school accounts must be enabled with WorkOS. WorkOS's default Microsoft credentials only work in staging, so production needs our own Azure app registration (A5).
- **SDK:** `@workos-inc/node` (12.x), kept current by Dependabot. Confirmed in A1 to work in the Worker: its `workerd` export uses `fetch` and Web Crypto and imports no `node:` modules. `createWorkOSClient(env)` (`app/lib/workos.server.ts`) builds it from `WORKOS_API_KEY`, `WORKOS_CLIENT_ID` and an optional `WORKOS_API_URL` (the emulator, in tests and local development). With an API key, `authenticateWithCode` sends both the client secret and any PKCE `codeVerifier`.
- **Webhooks / events** (later): `user.updated` and `user.deleted` keep our copy of name, email and picture current.
- **Environments:** a WorkOS *staging* environment for PR previews and a *production* environment for `auth.questionablefocus.com`. Google and Microsoft OAuth credentials are configured in the WorkOS dashboard per environment. Staging uses WorkOS's default credentials and accepts the preview callback wildcard `https://*-auth.questionable-focus.workers.dev/callback/workos` (wildcards are staging-only; production is exact-match).
- **Environment settings we rely on:** only Google and Microsoft OAuth enabled (no password, magic auth, passkeys or SSO); **MFA Off**, because "Required" makes social sign-ins enrol in TOTP, which our pages don't handle; email verification on (the "Check your email" step). WorkOS's own session (7-day maximum, 2-day inactivity) is only used at sign-in: we never refresh it, so a stored WorkOS session ID is usually expired and sign-out must tolerate that.
- **WorkOS MCP server for coding agents.** `.mcp.json` registers `https://mcp.workos.com/mcp` so Claude Code can read and change WorkOS dashboard data (organizations, connections, users, branding and more) as the signed-in person, with their WorkOS role. Each person signs in with their own WorkOS account through `/mcp`. It defaults to a sandbox environment and only touches production when told to. It can't create or rotate API keys, client secrets or signing certificates, and strips secrets from its responses. It's a development tool only: the running service talks to WorkOS through the SDK.

### 1.4 Architecture on Cloudflare

Same stack and conventions as hiking and dailies, so the three repos feel the same to work in.

| Layer | Choice | Notes |
|---|---|---|
| Web and API | **React Router v8 (framework mode) on Workers**, `@cloudflare/vite-plugin`, Tailwind | Server-rendered pages; the OIDC endpoints are resource routes in the same Worker. |
| Data | **D1** `auth-core` (production) and `auth-preview-core` (previews) | Accounts, app usage, one-time codes, sessions. |
| Secrets | Worker secrets | `WORKOS_API_KEY`, `SESSION_SECRET`, the ID-token signing key, one secret per registered app. `WORKOS_CLIENT_ID` isn't secret, so it's in `vars`. |
| Abuse | Workers Rate Limiting binding on `/authorize`, `/token` and the WorkOS callback | Social-only sign-in already rules out password guessing. |
| Hosting | Custom domain `auth.questionablefocus.com`, Workers Free plan | `/api/health` reports the deployed commit, like the other apps. |
| Tooling | pnpm, Node 24, TypeScript 7, oxlint, oxfmt, Vitest with `@cloudflare/vitest-plugin`, Playwright | Copied from hiking/dailies, not reinvented. |
| CI | GitHub Actions: lint/format/typecheck, Worker tests, e2e, one required `CI result` check, deploy on `main` | Public repo, so Actions minutes are free. Same cost-saving rules as hiking (docs-only changes skip CI, superseded runs cancelled). |

### 1.5 Domain model

| Table | Purpose |
|---|---|
| `accounts` | `id` (ULID), `workos_user_id` (unique), `email`, `email_verified` (as WorkOS last said), `name`, `picture_url`, `created_at`, `last_signed_in_at` |
| `app_usage` | `(account_id, app_id)` PK, `first_signed_in_at`, `last_signed_in_at`. Powers "your apps" and the "Continue to <app>" screen (shown only when there is no row yet). |
| `pending_sign_ins` | One row per sign-in in progress, keyed by a random ID in a short-lived `__Host-qf_sign_in` cookie: the provider, the paused `/authorize` request (if any), a 10-minute expiry, and the outstanding WorkOS step. That's either the WorkOS-leg `state` and PKCE verifier, or, when WorkOS has emailed a code (1.3), its pending authentication token and the address. `/callback/workos` must match `state` to the cookie's row, uses it once and deletes it, so a WorkOS code can't be pushed into someone else's browser (login CSRF). |
| `authorization_codes` | One-time codes for step 5: hashed code, app, account, the auth session it was issued in (for A4), redirect URI, PKCE challenge (`S256` only), `nonce` (if sent), expiry (60 s), used flag. |
| `app_access` | Per-app access rules (Q1). An app in the registry is `open` or `invite_only`; invite-only apps allow the accounts listed here (`app_id`, `account_id`). Empty at launch. |
| `sessions` | The auth service's own sessions: hashed session token, account, WorkOS session ID, created/expires/revoked. Cookie: `__Host-qf_session`. |
| `app_sessions` | One per app sign-in (A4): app, account, the auth session it came from, the authorization code that started it (hashed), the current refresh token's hash, the token it last replaced (hash, when, and the new token sealed for a concurrent refresh), created, last refreshed, a 30-day rolling expiry, revoked. The row is the refresh token family: tokens are `<app session ID>.<secret>`, so even a retired token names its row. |

**The app registry is code, not data** (`app/apps.ts`): ID, display name, home URL, access (`open` or `invite_only`, Q1), callback URLs **per environment**, and the name of the secret holding its client secret. Apps change rarely and a PR is the right review for a new one.

- The environment comes from `APP_ENVIRONMENT`: `preview`, `development`, or anything else is production, so a missing or mistyped setting fails closed.
- Production accepts exact `https://` callback URLs only.
- Only the preview auth deployment accepts app preview callbacks, matched by a pattern pinned to the app's own preview hosts: `^https://pr-<number>-hiking\.questionable-focus\.workers\.dev/auth/callback$`, as hiking names its previews (`*.workers.dev` alone is shared by every Cloudflare account).
- `localhost` callbacks (`http://localhost:<any port>/auth/callback`) are accepted in development only: local development, the Worker tests and Playwright, which all run as `development`. The fake apps the tests sign in to (`fake-app`, and `fake-invite-only-app` for Q1) are registered in development only.
- Preview auth has its own client secrets, signing key, issuer and D1 database; nothing issued by a preview is accepted by production apps. Name the preview auth Worker so its host ends in `-auth.questionable-focus.workers.dev` (matching the WorkOS staging wildcard), or register its exact WorkOS redirect URI.

### 1.6 What an app does to use it

1. Register in `app/apps.ts`, and set its client secret as a Worker secret here (the name the registry gives) and in the app.
2. Add three routes: `/auth/sign-in` (redirects to `/authorize` with PKCE, `state` and `nonce`), `/auth/callback` (exchanges the code at `/token`, verifies the ID token, sets the session), `/auth/sign-out`. `/.well-known/openid-configuration` describes the endpoints for any OIDC client library. `/token` takes the client secret as HTTP Basic (`client_secret_basic`) or in the form (`client_secret_post`), and returns `{ access_token, token_type: "Bearer", expires_in: 300, id_token, refresh_token }`. The access token works at `/userinfo` (GET or POST) for 5 minutes, while the person's auth session lasts. `grant_type=refresh_token` with the refresh token returns new tokens and a new refresh token, replacing the old one; signing out of the app is `POST /revoke` (RFC 7009) with the refresh token and the same client authentication. Standard libraries work: the tests run a full sign-in with `oauth4webapi`, which openid-client and Auth.js build on.
3. Read the session cookie on requests that need the account, and refresh it with the auth service at least every 15 minutes, keeping the new refresh token. A refresh refused with `invalid_grant` means the person is signed out of the app. Store the new refresh token before using the response: a token the app lost track of and presents more than 30 seconds after it was replaced counts as reuse and signs the app out (signing back in is silent while the person is signed in here).

Rules for the app side (built into the shared client):
- The app's `state` and PKCE verifier live in a short-lived `__Host-` cookie on the app, checked on `/auth/callback`.
- The page to return to must be a path on the app itself: reject absolute URLs, `//` and `/\`.
- Verify the ID token against `/.well-known/jwks.json` (ES256 signature, `iss` the auth origin, `aud` the app's ID, `exp`) and check its `nonce` against the one the app sent. It carries `sub`, `email`, `email_verified` and, when known, `name` and `picture`, whatever `scope` asked for.
- Key app data on the ID token's `sub` (the account ID) only, never on email. The token carries `email_verified`.

`e2e/fake-app/server.ts` does all of this in about 200 lines, for the end-to-end tests.

We'll write this once as a small shared client (A6) and an integration guide, and use it in dailies and hiking. Dailies then **claims the anonymous player** for the account (its plan already expects an `account_players` link). Hiking gets saved plans ("My plans") and remembered place-type preferences.

### 1.7 Testing

- **Outside-in.** Worker tests drive the auth service over HTTP; Playwright drives the sign-in pages. No hand-written mocks of WorkOS.
- **The WorkOS emulator** ([`@workos/emulate`](https://github.com/workos/emulate)) stands in for WorkOS: a local, in-memory server that answers like the real API.
  - **Worker tests** share one emulator per run, not one per file. Tests run inside workerd, which can't start it, so a Vitest `globalSetup` starts it in Node with `createEmulator({ port: 0 })` and the Worker gets its URL as the `WORKOS_API_URL` binding. Bindings are fixed for the run, so a per-file emulator would need a different URL per file. The emulator is never reset, and test files run in parallel: every test seeds its own users through the API with unique emails (`seedWorkOSUser` adds a random suffix) and names who signs in with `login_hint`. Tests never assert on global emulator state, such as total user counts. (Resetting would also stop the emulator emitting `authentication.*` webhook events.)
  - **Playwright** runs it with `--interactive` on a fixed port, seeded from `workos-emulate.config.yaml`, so the provider step is a real (emulated) sign-in page the test fills in. That page only signs in users the emulator holds: an address it doesn't hold comes back as `error=user_not_found` (found in A2; A1 had expected it to sign up a new user). So a Playwright sign-up first adds the person to the emulator, as Google would know them, and our account is created on their first sign-in.
  - **`email_verification_required`** is never returned to a social sign-in by the emulator, only to a password one (found in A2b). So the "Check your email" tests take the emulator's real `email_verification_required` from a password sign-in and hand it to the step `/callback/workos` takes when the code exchange fails (`stepAfterRefusedSignIn`), which records the paused sign-in and sets its cookie. Only the callback's `catch` around the exchange goes untested; A5's staging check covers the real thing.
  - **Production's missing API key and WorkOS failures** are tested by changing the Worker's `env` for one test file (`Object.assign(env, …)`, as hiking does; the Worker reads `env` on every request): no API key, a key the emulator doesn't know (it answers `invalid_client`, as WorkOS does), and an address nothing listens on. No hand-written WorkOS responses.
  - **Its social sign-in, as found in A1.** `/user_management/authorize` ignores `provider`: without `--interactive` it redirects straight back with a code for the user named by `login_hint`, or else the first user. An unknown `login_hint` redirects back with `error=user_not_found` rather than creating a user, so Worker tests of a first sign-in seed the user first, and only Playwright covers true sign-up. `authentication_method` comes from the user's seeded `oauth_provider`, not from the requested provider. It checks the PKCE verifier and refuses a reused code (`invalid_grant`), accepts any client ID, and redirects only to `localhost` and the hosts it's told to allow.
- **Apps in tests.** The Worker tests and Playwright run the Worker as `development` (`APP_ENVIRONMENT`, set in `vitest.config.ts` and `.dev.vars.example`), whose registry accepts localhost callbacks and has the fake apps. Tests of production's and previews' registries change `APP_ENVIRONMENT` for one file, as for WorkOS. Each test browser sends its own IP address (from the documentation range), so the rate limits count each person separately, as in production.
- **A fake app.** `e2e/fake-app/server.ts` is a tiny Node app, started by Playwright alongside the Worker and never part of it, that runs the full app side of 1.6 (verifying the ID token with `jose`, as a real app's library would), so the whole round trip, including the return to the original page, is tested end to end. The Worker tests check `/token`'s ID tokens with `jose` too.
- The emulator never runs in production or previews; previews use WorkOS staging.

### 1.8 Security notes

- PKCE (`S256` only) and `state` on both legs (app → auth, auth → WorkOS), each bound to the browser by a `__Host-` cookie (see `pending_sign_ins`).
- A new session token is issued on every sign-in and on "Not you?" (no session fixation).
- One-time, 60-second, hashed authorization codes. `/token` redeems a code with one atomic `UPDATE … WHERE used = 0 AND expires_at > now RETURNING` (D1 primary, never a replica), checks `client_id`, `redirect_uri` and the PKCE verifier exactly. When the same app replays a code, the app session (and so the refresh token) it started is revoked; its 5-minute ID and access tokens can't be.
- Refresh tokens are opaque, 256-bit, stored hashed, and rotate on every refresh, taken with one atomic `UPDATE … RETURNING` on the primary. Reusing a retired one revokes its whole family, except the token just replaced presented again within 30 seconds (two requests refreshing at once), which gets the same new token. Every refresh checks again that the account exists, its auth session is live and the app still allows it, and revokes the app session if not.
- Exact-match callback URLs. No wildcard production redirects.
- `__Host-` cookies, `HttpOnly`, `Secure`, `SameSite=Lax`. CSRF protection on every POST form: a double-submit token (a random value in `__Host-qf_csrf` and in a hidden field, compared on POST), and cross-site POSTs (`Sec-Fetch-Site: cross-site`) refused. `Content-Security-Policy: frame-ancestors 'none'` on every page, so the "Continue to …" page can't be clickjacked, and `Cache-Control: no-store` on every response the Worker gives, since every page carries per-person state or is part of a sign-in.
- ID tokens signed with our own key (ES256), published at `/.well-known/jwks.json`, with `iss`, `aud` (the app ID) and a short expiry.
- No secrets in the repo; `.dev.vars.example` lists them with emulator defaults.

---

## Part 2: Roadmap

### Milestone 0: foundations

- [x] **A0 Repo skeleton.** React Router v8 Worker mirroring hiking/dailies: health endpoint, placeholder home page, lint/format/typecheck, Worker tests, Playwright, CI with `CI result`, Dependabot, deploy to `auth.questionablefocus.com`, README, CLAUDE.md.
  - [x] Then branch protection on `main` requiring `CI result`.
  - [x] And the `CLOUDFLARE_API_TOKEN` repository secret so the deploy job on `main` can run (it fails with a clear error until then).
- [x] **A1 WorkOS + emulator harness.** WorkOS client built from env (real API, or the emulator in tests and local dev). Worker tests share one emulator per run, each test seeding its own unique users (see 1.7), with a test of the Google authorization round trip. Playwright starts one in interactive mode. `pnpm dev:workos` runs one locally, and the README covers running against the emulator or WorkOS staging. `WORKOS_CLIENT_ID` is in production `vars`; nothing in production calls WorkOS yet.

### Milestone 1: sign in at auth.questionablefocus.com

- **A2 Sign in and sign up**, in two PRs:
  - [x] **A2a.** D1 (`auth-core`, `auth-preview-core`) with `accounts`, `pending_sign_ins` and `sessions`, migrated by the deploy job. Our sign-in page with provider buttons → WorkOS → `/callback/workos` (bound to the browser via `pending_sign_ins`) → account found by WorkOS user ID or created → new auth session. A signed-in account page (name, email, picture, sign out). Errors handled (cancelled consent, provider error, expired or mismatched state, WorkOS unavailable). In production, until A5, sign-in says it isn't available yet.
  - [x] **A2b.** "Check your email" code page for `email_verification_required`.
- **A3 Sign in to an app**, in two PRs:
  - [x] **A3a.** App registry (`app/apps.ts`, per-environment callbacks); `app_usage`, `app_access` and `authorization_codes`; `/authorize` with callback validation and PKCE, through sign-in (and "Check your email") when signed out; access check (Q1); "Continue to <app> as …" on first use of an app, silent after (Q4), with "Not you?"; one-time codes. Rate limiting (1.4) on `/sign-in`, `/authorize`, `/callback/workos` and `/check-email`.
  - [x] **A3b.** `/token` code exchange returning a signed ID token and an access token, rate-limited; `/userinfo`; JWKS and `/.well-known/openid-configuration`. Tested end to end with the fake app.
- **A4 Staying signed in and signing out**, in two PRs:
  - [x] **A4a.** Refresh tokens per app sign-in in `app_sessions` (rotation, reuse detection, re-checking account, auth session and app access on every refresh); `POST /revoke` (RFC 7009); discovery's `refresh_token` grant and `revocation_endpoint`.
  - [ ] **A4b.** Sign out of one app (next sign-in shows "Not you?"); "sign out everywhere"; the fake app refreshing and signing out.

### Milestone 2: the apps use it

- [ ] **A5 Production setup.** Activate WorkOS production billing (production is read-only until then), then the WorkOS production environment (redirect URI, SSO off), Google OAuth credentials and our own Azure app registration for Microsoft, secrets, real sign-in on production verified by the user. Declare `WORKOS_API_KEY` in `secrets.required` in `wrangler.jsonc` and set it here, not before: until then a deploy would fail for want of it. Set `ID_TOKEN_SIGNING_KEYS` too: a JWK Set holding one newly made private ES256 key with a `kid`, never the example in `.dev.vars.example` (keys from the repo are refused outside development anyway). Until then `/token` answers `server_error` and the JWKS is empty. Each app's client secret (`HIKING_CLIENT_SECRET`, `DAILIES_CLIENT_SECRET`) is set when that app starts signing in (A7, A8). (`WORKOS_API_URL` is an empty var so that `.dev.vars` can still override it once there's a `secrets` block.)
  - [ ] Before production goes live, a real sign-in test against WorkOS staging (local development with the staging API key in `.dev.vars`, supplied by the user): a new Google account, a new personal Microsoft account, and linking the second provider to an account that already exists with the same email. Record in the decisions log when "Confirm this is your email" appears. If it appears on ordinary first sign-ins, revisit before launch.
- [ ] **A6 Client and guide.** A small shared client (sign-in redirect, callback, session cookie, refresh) and an integration guide in `docs/`.
- [ ] **A7 Dailies signs in.** Sign in from dailies; claim the anonymous player for the account (dailies repo, coordinated from here).
- [ ] **A8 Hiking signs in.** Sign in from hiking; saved plans and place-type preferences per account (hiking repo).

### Milestone 3: later

- [ ] Your apps dashboard on `auth.questionablefocus.com`: quick links to the apps you've used.
- [ ] Account settings: connected providers, change name/picture, delete account (deleting tells each app).
- [ ] WorkOS webhooks to keep account details current.
- [ ] Admin role(s) (Q3), possibly replacing Cloudflare Access for hiking's `/admin`.
- [ ] Billing (possibly its own subdomain).

---

## Part 3: Open questions

None right now: Q1–Q6 are answered (see the decisions log).

---

## Decisions log

| # | Decision | Date |
|---|---|---|
| — | **Central auth at `auth.questionablefocus.com`** for every current and future Questionable Focus app, starting with hiking and dailies. | 2026-12-30 |
| — | **WorkOS** for identity, using the User Management API only: **no hosted AuthKit UI**; we build our own sign-in and sign-up pages. | 2026-12-30 |
| — | **Social sign-in only.** No usernames or passwords. | 2026-12-30 |
| — | **Tested against the WorkOS emulator** (`@workos/emulate`), not hand-written mocks. Latest SDKs. | 2026-12-30 |
| — | **Repo is public** (`questionablefocus/auth`) because the org's December GitHub Actions minutes have run out. Same setup and practices as hiking and dailies. | 2026-12-30 |
| — | **OIDC-shaped broker, not a shared parent-domain cookie** (coordinator's recommendation, see 1.2): each app gets its own session via an authorization code + PKCE, and the auth service decides and records which apps each account uses. | 2026-12-30 |
| Q1 | **Every app is open, but can be closed per app.** Any account can use any app today; an app can be made invite-only later (e.g. a private beta), allowing only listed accounts. Every app sign-in is recorded. | 2026-12-30 |
| Q2 | **Google and Microsoft** at launch. More providers later. | 2026-12-30 |
| Q3 | **No roles at launch.** Hiking's `/admin` stays on Cloudflare Access. When roles are needed: per-app roles in our own D1, carried in the ID token, not WorkOS RBAC (organisation-based). | 2026-12-30 |
| Q4 | **One tap the first time an account uses an app** ("Continue to Dailies as Marcus", with "Not you?"), silent after that. | 2026-12-30 |
| — | **Design review fixes** (thermo-nuclear review of this plan): sign-ins bound to the browser (`pending_sign_ins`), a "Check your email" step for WorkOS email verification, accounts matched by WorkOS user ID only, per-environment callback allowlists, "Not you?" after app sign-out, ≤15-minute app session checks, atomic code redemption, `frame-ancestors 'none'`. | 2026-12-30 |
| Q5 | **Signed in for 400 days on the auth service** (the browser cookie maximum) **and 30 days rolling per app**, with apps checking back with the auth service at least every 15 minutes. | 2026-12-30 |
| Q6 | **Previews:** the auth service's own PR previews use WorkOS staging. App previews (hiking, dailies) sign in against a preview auth deployment that accepts only callback hosts pinned to that app's previews, with its own secrets and signing key. | 2026-12-30 |
| — | **WorkOS MCP server in the repo** (`.mcp.json`, project scope) so coding agents can manage WorkOS configuration with each person's own WorkOS sign-in. Sandbox by default; production changes need the user's explicit go-ahead. | 2026-12-30 |
| — | **One WorkOS emulator per Worker test run, never reset.** Each test seeds its own uniquely named users and names who signs in with `login_hint`; files run in parallel; no test asserts on global emulator state (see 1.7). Chosen over one emulator per file (not possible with run-wide bindings) and over a reset before each test (which serialised files and disabled auth webhook events). | 2026-12-30 |
| — | **WorkOS staging configured** (via the WorkOS MCP): Google and Microsoft only, MFA off, redirect URIs for local dev and auth previews. Staging client `client_01JPJHZN8G9VCX2DJA6ETB34ZM`, production client `client_01JPJHZNHG6T1B14HSB7RC681R` (production waits on billing). | 2026-12-30 |
| — | **A2 split in two PRs**: A2a (D1, sign-in, callback, sessions, account page, sign-out) and A2b ("Check your email"), to keep each reviewable. | 2026-12-30 |
| — | **A2a design.** CSRF is a double-submit cookie (`__Host-qf_csrf`), so no new secret is needed. Every response the Worker gives is `Cache-Control: no-store`. Sign-in fails closed with a "Sign-in isn't available yet" page while `WORKOS_API_KEY` is unset (production until A5). Finishing a sign-in revokes any session the browser already had and always starts a new one. The sign-in page sends a signed-in person to their account. The WorkOS session ID comes from the access token's `sid` claim, and sign-out revokes it in the background, ignoring failures. Abandoned `pending_sign_ins` rows are deleted whenever a sign-in starts; expired `sessions` rows are kept for now. A callback only takes the browser's pending sign-in if its `state` matches, so a forged callback can't cancel a real sign-in. Only WorkOS's `invalid_grant` reads as "this sign-in has expired"; any other WorkOS error (a wrong key, an outage) is logged and shows "Sign-in isn't working right now". Two values are stored as sent, not hashed, because we must send them back to WorkOS and neither is any use without our WorkOS API key: the PKCE `code_verifier` (for up to 10 minutes) and the WorkOS session ID (to revoke it on sign-out). D1: `auth-core` `9945e247-5851-47bb-a526-6fd8b96b9e59`, `auth-preview-core` `5488414f-6f24-43a2-bc1c-25077e6e01d2` (in `wrangler.jsonc`'s `previews` block, which holds only the database until previews are set up). | 2026-12-30 |
| — | **A2b "Check your email".** A rare fallback, not a step every sign-in takes (1.3). When `authenticateWithCode` answers `email_verification_required`, the callback pauses the sign-in in a new `pending_sign_ins` row (the same table, rebuilt so a row holds whichever WorkOS step is outstanding, so A3's paused `/authorize` request carries through), found by a new `__Host-qf_sign_in` cookie, and redirects to `/check-email`. WorkOS's pending token is stored as sent, because it goes back to WorkOS with the code. The page says why it's appearing, naming the provider: "It's the first time you've signed in with Microsoft, so we've sent a one-off code to …". Anything but six digits is refused without calling WorkOS, so typos don't use up its three tries. A wrong code, or WorkOS being unreachable, can be tried again. A code WorkOS won't take any more (expired, used, or too many tries) means starting the sign-in again, which emails a new one. No "resend" button yet: restarting does the same. One could be added with `sendVerificationEmail`, using the user ID from `getEmailVerification(email_verification_id)`. | 2026-12-30 |
| — | **A3 split in two PRs**: A3a (registry, `/authorize`, the Continue page, access check and codes) and A3b (`/token`, ID tokens, JWKS, discovery, the fake-app round trip). | 2026-12-30 |
| — | **A3a design.** A signed-out person's `/authorize` request rides in the sign-in page's URL (`/sign-in?client_id=…`, which the provider buttons post back to), and is stored, as the same query string, in `pending_sign_ins.authorize_request` once they pick a provider (the table is rebuilt without A2a's JSON check). A finished sign-in, including one that needed an emailed code, goes back to `/authorize` with it, which checks everything again; "Try again" after a sign-in that didn't finish keeps it too. Refused on our own page, never redirected: an unknown `client_id`, a `redirect_uri` the app hasn't registered, or any repeated parameter (OAuth forbids them, and we can't tell which callback was meant). After that, problems go back to the app as OAuth errors with its `state`: `response_type` other than `code`, PKCE missing or not `S256`, `state` missing (it's required, up to 512 characters), `scope` without `openid` or with anything beyond `openid email profile` (it's optional, and doesn't change the ID token's claims). An account an invite-only app doesn't allow sees "You don't have access to <app>" (with "Not you?" and a link to the app). "Not you?" signs out (POST with CSRF, like sign-out) and returns to the sign-in page with the same request. Codes are 256-bit, stored hashed, last 60 seconds and record the auth session they were issued in, for A4; they're kept a day after expiring, so a replay is still recognised, then deleted as new codes are issued. Rate limiting: one binding, `SIGN_IN_REQUESTS`, 60 requests a minute from one sender to each of `POST /sign-in` (each writes to D1), `/authorize`, `/callback/workos` and `POST /check-email`, where a sender is an IPv4 address or an IPv6 /64 (whose owner can rotate through all of it). Namespaces 3001 production and 3002 preview (hiking has 1001–1002 and dailies 2001–2005). `/token` follows in A3b. | 2026-12-30 |
| — | **A3b design.** Tokens are signed with Web Crypto (ES256: its ECDSA signature is already JWS's `r‖s`), so there's no runtime dependency; `jose` and `oauth4webapi` are dev dependencies, the independent verifiers in the tests and the fake app. `ID_TOKEN_SIGNING_KEYS` is a JWK Set of private P-256 keys, each with a unique `kid`: the first signs, all are published at `/.well-known/jwks.json`, so a new key is added second, moved first once apps have fetched it, and the old one removed 5 minutes later. Keys are loaded once per isolate. Unset or unusable (logged with a fixed reason, never the secret's text), the JWKS is empty and `/token` answers `503 server_error`, so production needs no new secret until A5; the repo's own example and test keys (`local-development`, `test-*`) are refused outside development. The issuer is the request's origin, so a preview is its own issuer. ID tokens last 5 minutes and always carry `sub`, `email` and `email_verified`, plus `name`, `picture` and `nonce` when there are any (left out rather than null), whatever `scope` asked for; `accounts` gained `email_verified`. `/token` authenticates the app before taking the code (a wrong secret, an app whose secret isn't set, or a missing signing key doesn't use the code up), compares secrets and the PKCE challenge in constant time, refuses repeated parameters, takes the code with one atomic update, then refuses it unless it was issued to this app, for this callback, with this verifier, in an auth session that's still live. Every refusal of the code itself is `invalid_grant`. Client authentication is `client_secret_basic` or `client_secret_post`, never both, and Basic can't name one client while the form names another. `/token` shares `SIGN_IN_REQUESTS` (60 a minute per sender). The fake app is a plain Node server Playwright starts, so it can't exist in any deployment. | 2026-12-30 |
| — | **`/token` returns an access token, and `/userinfo` accepts it** (coordinator's decision on a review finding). RFC 6749 requires `access_token`, and `oauth4webapi`-based libraries (openid-client, Auth.js) refuse a token response without one, after the code is used, which would break PLAN 1.2's promise that apps can use any standard OIDC library. So `/token` also returns a 5-minute ES256 JWT access token (`typ: at+jwt`, RFC 9068: `iss` and `aud` the auth origin, `sub`, `client_id`, `sid` (the auth session), `iat`, `exp`, `jti`), signed with the same keys, and `GET`/`POST /userinfo` (rate-limited like `/token`) verifies it and returns the ID token's profile claims while that auth session is live. Nothing is stored for it. Discovery advertises `userinfo_endpoint`. A test runs a whole sign-in and userinfo call with `oauth4webapi`. | 2026-12-30 |
| — | **A4 split in two PRs**: A4a (refresh tokens, `app_sessions`, rotation, reuse detection, re-checks, `/revoke`) and A4b (the "Not you?" mark, `/sign-out`, signing out of all apps, the fake app's refresh and sign-out, Playwright). | 2026-12-30 |
| — | **A4a design.** The authorization-code grant now also returns a refresh token and starts an `app_sessions` row in the auth session the code was issued in; every app sign-in gets one (they're our own apps, so no `offline_access` scope). A refresh token is `<app session ID>.<256 random bits>`, opaque to apps and stored hashed. The row is the token family, so any token it ever issued finds it, and storage doesn't grow with refreshes. `grant_type=refresh_token` takes the current token with one atomic `UPDATE … RETURNING` that also rolls the 30-day expiry, then checks again that the account exists and its auth session is live (one join) and that the app still allows it (Q1); any failure revokes the app session and answers `invalid_grant`. Refreshed ID tokens carry no `nonce`: no new authorization request asked for one. **Reuse:** any other token from the family revokes it, with one exception: **a 30-second grace for concurrent refreshes**, like WorkOS's. An app's server can't serialise refreshes (two of a browser's requests can reach different Worker isolates at once), and without a grace the loser of that race would sign the person out. Presenting the token just replaced within 30 seconds returns the same new refresh token (and fresh ID and access tokens), so whichever response sets the cookie, the app holds the current token. To return the same token without storing it, the new token is kept encrypted (AES-GCM) under a key derived (HKDF) from the token it replaced: only a request presenting that token can read it, and the database alone can't. A thief racing the app within those 30 seconds gets the same token as the app, so the next refresh by either retires the other's copy and a later use of it revokes the family. An older token, or the same one after 30 seconds, is a reuse. A token issued to another app is refused without revoking anything. The sealed token is cleared once its 30 seconds have passed (on every refresh and app sign-in), so a database copy plus an old token can't read a live one later. Only the owning app, authenticated, can revoke an app session, and any token naming the family does it, at `/token` (as a reuse) and at `/revoke` alike: only the last two token hashes are kept, so an older token can't be told from a made-up one with the same ID, and needing the client secret already confines it to the app's own server. **A replayed code** revokes the app session it started when the same app replays it (RFC 6749 4.1.2), found by the code's hash stored on the app session, so it works for the session's whole life. A replay that lands in the moment between the first redemption taking the code and inserting its app session revokes nothing; only the app's own server holds the code, so that's accepted. **`POST /revoke`** (RFC 7009, client authentication as at `/token`, rate-limited like it) answers an empty 200 for any token, so it says nothing about unknown ones, another app's (which it leaves alone), or access tokens, which aren't stored and expire within 5 minutes. Rate limits count the sender's IP: a same-zone app's server passes on the visitor's, but a Worker in another zone (such as an app preview on `workers.dev`) arrives as Cloudflare's own address and shares one bucket, which needs keying by client before previews sign in. Discovery adds `refresh_token` to `grant_types_supported`, `revocation_endpoint` and its auth methods. The shared app-server request handling (POST, rate limit, form, client authentication) moved to `app-server-requests.server.ts`, and app-session logic, re-checks included, lives in `app-sessions.server.ts`. D1 can't turn foreign keys off, so an account can only be deleted with its sessions and app sessions; the test for a deleted account deletes it that way. | 2026-12-30 |
