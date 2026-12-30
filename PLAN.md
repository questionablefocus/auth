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
- **Social sign-in only.** No usernames or passwords. People continue with a provider (Google, Apple, GitHub, … see Q2). Sign-up and sign-in are the same action: the first sign-in creates the account.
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
                                             4. App access check (Q1), record the app,
                                                "Continue to Hiking" (Q4)
 5. /auth/callback?code=…&state=… ◀──────────
 6. POST /token (code + verifier + app secret) ▶
    ◀── ID token (account ID, email, name, picture)
 7. App sets its own session cookie and
    returns the person to the page they left
```

- **Redirect safety.** Each app registers its exact callback URLs. `/authorize` refuses anything else and never redirects to an unregistered URL, so there's no open redirect. The page to return to after sign-in is kept by the app (in its own `state`), not passed through the auth service.
- **Second app, same person.** Because the auth service keeps its own session, signing in to a second app is a redirect and (per Q4) at most one tap.
- **Signing out** of an app ends that app's session. "Sign out everywhere" ends the auth session and every app session (apps check back with the auth service when they refresh; see A4).

### 1.3 WorkOS

- **User Management API, no hosted UI.** `userManagement.getAuthorizationUrl({ provider: "GoogleOAuth" | "AppleOAuth" | "GitHubOAuth" | "MicrosoftOAuth", redirectUri, state, codeChallenge })` sends the person straight to the provider, skipping AuthKit's pages. `authenticateWithCode` finishes it and returns the WorkOS user plus access and refresh tokens.
- **Accounts and linking.** WorkOS creates the user on first sign-in and links providers that share a verified email address to the same user. Our account ID is our own ULID, mapped to the WorkOS user ID, so we're never locked to WorkOS IDs.
- **SDK:** `@workos-inc/node` (12.x, runs on Cloudflare Workers). Pinned and kept current by Dependabot.
- **Webhooks / events** (later): `user.updated` and `user.deleted` keep our copy of name, email and picture current.
- **Environments:** a WorkOS *staging* environment for PR previews and a *production* environment for `auth.questionablefocus.com`. Social provider credentials (Google, Apple, …) are configured in the WorkOS dashboard per environment.

### 1.4 Architecture on Cloudflare

Same stack and conventions as hiking and dailies, so the three repos feel the same to work in.

| Layer | Choice | Notes |
|---|---|---|
| Web and API | **React Router v8 (framework mode) on Workers**, `@cloudflare/vite-plugin`, Tailwind | Server-rendered pages; the OIDC endpoints are resource routes in the same Worker. |
| Data | **D1** `auth-core` (production) and `auth-preview-core` (previews) | Accounts, app usage, one-time codes, sessions. |
| Secrets | Worker secrets | `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `SESSION_SECRET`, the ID-token signing key, one secret per registered app. |
| Abuse | Workers Rate Limiting binding on `/authorize`, `/token` and the WorkOS callback | Social-only sign-in already rules out password guessing. |
| Hosting | Custom domain `auth.questionablefocus.com`, Workers Free plan | `/api/health` reports the deployed commit, like the other apps. |
| Tooling | pnpm, Node 24, TypeScript 7, oxlint, oxfmt, Vitest with `@cloudflare/vitest-plugin`, Playwright | Copied from hiking/dailies, not reinvented. |
| CI | GitHub Actions: lint/format/typecheck, Worker tests, e2e, one required `CI result` check, deploy on `main` | Public repo, so Actions minutes are free. Same cost-saving rules as hiking (docs-only changes skip CI, superseded runs cancelled). |

### 1.5 Domain model

| Table | Purpose |
|---|---|
| `accounts` | `id` (ULID), `workos_user_id` (unique), `email`, `name`, `picture_url`, `created_at`, `last_signed_in_at` |
| `app_usage` | `(account_id, app_id)` PK, `first_signed_in_at`, `last_signed_in_at`, and later `status` (Q1). Powers "your apps" and access control. |
| `authorization_codes` | One-time codes for step 5: hashed code, app, account, redirect URI, PKCE challenge, expiry (60 s), used flag. |
| `sessions` | The auth service's own sessions: hashed session token, account, WorkOS session ID, created/expires/revoked. Cookie: `__Host-qf_session`. |
| `app_sessions` (A4) | A refresh token per app sign-in, so apps can stay signed in and "sign out everywhere" can revoke them. |

**The app registry is code, not data** (`app/apps.ts`): ID, display name, home URL, allowed callback URLs (production, preview pattern, localhost) and the name of the secret holding its client secret. Apps change rarely and a PR is the right review for a new one.

### 1.6 What an app does to use it

1. Register in `app/apps.ts` and add its client secret.
2. Add three routes: `/auth/sign-in` (redirects to `/authorize` with PKCE), `/auth/callback` (exchanges the code, sets the session), `/auth/sign-out`.
3. Read the session cookie on requests that need the account.

We'll write this once as a small shared client (A6) and an integration guide, and use it in dailies and hiking. Dailies then **claims the anonymous player** for the account (its plan already expects an `account_players` link). Hiking gets saved plans ("My plans") and remembered place-type preferences.

### 1.7 Testing

- **Outside-in.** Worker tests drive the auth service over HTTP; Playwright drives the sign-in pages. No hand-written mocks of WorkOS.
- **The WorkOS emulator** ([`@workos/emulate`](https://github.com/workos/emulate)) stands in for WorkOS: a local, in-memory server that answers like the real API. Worker tests start one per test file with `createEmulator({ port: 0, seed })` and point the SDK at it (`apiHostname`, `port`, `https: false`). Playwright runs it with `--interactive`, so the provider step is a real (emulated) login page the test fills in.
- **A fake app.** Tests include a tiny client app (a second Worker or a test route) that runs the full app side of 1.6, so the whole round trip, including the return to the original page, is tested end to end.
- The emulator never runs in production or previews; previews use WorkOS staging.

### 1.8 Security notes

- PKCE and `state` on both legs (app → auth, auth → WorkOS). One-time, 60-second, hashed authorization codes bound to app, redirect URI and challenge.
- Exact-match callback URLs. No wildcard production redirects.
- `__Host-` cookies, `HttpOnly`, `Secure`, `SameSite=Lax`. CSRF protection on every POST form.
- ID tokens signed with our own key (ES256), published at `/.well-known/jwks.json`, with `iss`, `aud` (the app ID) and a short expiry.
- No secrets in the repo; `.dev.vars.example` lists them with emulator defaults.

---

## Part 2: Roadmap

### Milestone 0: foundations

- [ ] **A0 Repo skeleton.** React Router v8 Worker mirroring hiking/dailies: health endpoint, placeholder home page, lint/format/typecheck, Worker tests, Playwright, CI with `CI result`, Dependabot, deploy to `auth.questionablefocus.com`, README, CLAUDE.md. Then branch protection on `main` requiring `CI result`.
- [ ] **A1 WorkOS + emulator harness.** WorkOS client built from env (real API, or the emulator in tests and local dev). Vitest helper that starts a seeded emulator per test file; Playwright starts one in interactive mode; `pnpm dev` documents running one locally.

### Milestone 1: sign in at auth.questionablefocus.com

- [ ] **A2 Sign in and sign up.** Our sign-in page with provider buttons → WorkOS → `/callback/workos` → account created or found → auth session. A signed-in account page (name, email, picture, sign out). Errors handled (cancelled consent, provider error, expired state).
- [ ] **A3 Sign in to an app.** App registry; `/authorize` with callback validation and PKCE; access check and app usage recorded; "Continue to <app>" (Q4); `/token` code exchange returning a signed ID token; JWKS and `/.well-known/openid-configuration`. Tested end to end with the fake app.
- [ ] **A4 Staying signed in and signing out.** Refresh tokens per app sign-in, rotation, revocation; sign out of one app; "sign out everywhere".

### Milestone 2: the apps use it

- [ ] **A5 Production setup.** WorkOS production environment, social provider credentials, secrets, real sign-in on production verified by the user.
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

**Q1. Which apps can an account use?**
Options: (a) any account can use any app, and the first sign-in to an app just records it; (b) as (a), but some apps can be marked invite-only / closed (an allowlist per app); (c) every app is invite-only.
*Recommendation:* (b), with every app open today. It costs one `status` column and one check, and lets a future private or beta app stay closed.

**Q2. Which social providers at launch?**
*Recommendation:* Google and Apple (covers most people, and Apple is needed if a native iOS app ever offers social sign-in), plus GitHub if you'd like it for yourself.

**Q3. Do we need roles (RBAC) now?**
*Recommendation:* not at launch. Today's only role is "admin of hiking's route books", which Cloudflare Access already covers. When we need roles, keep them per app in our own D1 (`app_roles(account_id, app_id, role)`) and put them in the ID token. WorkOS RBAC is built around organizations, which our consumer accounts don't have.

**Q4. What happens when a signed-in person opens a second app?**
Options: (a) silent: they bounce through the auth service and land back signed in; (b) one tap: a "Continue to Dailies as Marcus" page the first time they use each app, silent after that; (c) one tap every time.
*Recommendation:* (b). It tells people their Questionable Focus account is shared across apps, and gives them a "not you?" escape on shared devices.

**Q5. How long do people stay signed in?**
*Recommendation:* 400 days on the auth service (browser cookie maximum) and 30 days rolling per app, refreshed silently.

**Q6. PR previews.** Previews run on `*.workers.dev` and can't share cookies with production. *Recommendation:* the auth service's own previews use WorkOS staging; app previews (hiking/dailies) sign in against a preview auth deployment, allowed by a registered `*.workers.dev` callback pattern for that app's previews only.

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
