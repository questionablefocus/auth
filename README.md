# Auth

One Questionable Focus account for every app. The central sign-in at [auth.questionablefocus.com](https://auth.questionablefocus.com), used by [hiking](https://hiking.questionablefocus.com), [dailies](https://dailies.questionablefocus.com) and future apps.

People sign in with a social provider (no passwords), from whichever app they're using, and are sent back to where they were. Identity is handled by [WorkOS](https://workos.com) behind our own sign-in pages. See [PLAN.md](PLAN.md) for the design and roadmap.

## Features

Built:

- Sign in and sign up with Google or Microsoft on our own page (`/sign-in`), through WorkOS. The first sign-in creates the Questionable Focus account
- An account page at `/` (name, email, picture, sign out) for signed-in people, and a short explanation with a link to sign in for everyone else. Kept out of search results for now
- Friendly pages when a sign-in doesn't finish: cancelled, the provider's error, an expired or mismatched sign-in, WorkOS unavailable. In production, until WorkOS production is set up (PLAN A5), sign-in says it isn't available yet
- A rare "Confirm this is your email" step (`/check-email`) for when WorkOS can't confirm a person owns their inbox, for example the first time they sign in with a second provider: they enter the code WorkOS emailed them, once, to finish signing in
- `GET /api/health`, reporting the environment, the deployed commit and the Worker version

Planned:

- Sign in to any registered app and return to the page you left (OIDC-shaped authorization code + PKCE)
- Staying signed in, signing out of one app or everywhere
- A shared client and integration guide for apps
- Later: a "your apps" dashboard, account settings, billing

## Architecture

A [React Router](https://reactrouter.com) v8 app (framework mode, server-rendered) running as a Cloudflare Worker, with Tailwind. Same stack, scripts and CI as hiking and dailies. Production is served only from the custom domain `auth.questionablefocus.com` (`workers_dev` and `preview_urls` are off, so there are no workers.dev or version preview URLs).

Code layout: `app/` is the React Router app (routes in `app/routes.ts`, server-only modules in `app/lib/*.server.ts`), `workers/app.ts` is the Worker entry (it adds the security headers), `migrations/core/` the D1 migrations, `test/` the Worker tests and `e2e/` the Playwright tests.

| Endpoint | Returns |
|---|---|
| `GET /` | The account page when signed in, otherwise a short explanation and a link to `/sign-in` |
| `GET /sign-in` | The sign-in page: "Continue with Google" and "Continue with Microsoft". Sends a signed-in person to `/` |
| `POST /sign-in` | Starts a sign-in with the chosen `provider` and redirects to it through WorkOS. "Sign-in isn't available yet" (503) while `WORKOS_API_KEY` is unset |
| `GET /callback/workos` | Where WorkOS sends the person back. Starts a session and redirects to `/`, or explains what went wrong |
| `GET /check-email` | The code entry page, when a sign-in is waiting for an emailed code. Otherwise "This sign-in has expired" |
| `POST /check-email` | Finishes the sign-in with the `code`: redirects to `/`, asks again if the code is wrong, or says to start again if it has expired |
| `POST /sign-out` | Revokes the session, clears its cookie and redirects to `/` |
| `GET /api/health` | `{ "status": "ok", "environment": "production", "commit": "<sha>", "version": { "id", "deployedAt" } }`, never cached. `commit` is the Git commit the build came from (`APP_COMMIT_SHA` in CI, `git rev-parse HEAD` locally, `dev` outside a Git checkout) |

**WorkOS.** Only this service talks to WorkOS. `createWorkOSClient(env)` (`app/lib/workos.server.ts`) builds the `@workos-inc/node` client from the Worker env, and throws if `WORKOS_API_KEY` or `WORKOS_CLIENT_ID` is missing:

| Variable | Production | Tests and local development |
|---|---|---|
| `WORKOS_API_KEY` | Secret, set with A5 (WorkOS production isn't activated yet) | `sk_test_default`, the emulator's key |
| `WORKOS_CLIENT_ID` | `vars` in `wrangler.jsonc`: the production client | Any value: the emulator accepts every client ID |
| `WORKOS_API_URL` | Empty in `vars`: the real API | The [WorkOS emulator](https://github.com/workos/emulate), e.g. `http://localhost:4100` |

The SDK's `workerd` export uses `fetch` and Web Crypto and imports no `node:` modules.

**Signing in.** The sign-in page's buttons POST to `/sign-in`, which records a `pending_sign_ins` row (hashed state, PKCE verifier, 10-minute expiry), sets the `__Host-qf_sign_in` cookie that finds it, and redirects to WorkOS's authorization URL for the provider. `/callback/workos` takes the row named by the cookie (once: it's deleted), checks the state, exchanges the code with the verifier, finds the account by WorkOS user ID (or creates it), updates its email, name and picture, and starts a new session in `__Host-qf_session` (400 days). Rarely, WorkOS answers `email_verification_required` instead (for example, the first time someone who signed up with Google signs in with Microsoft), the callback pauses the sign-in in a new `pending_sign_ins` row holding WorkOS's pending token, found by a new `__Host-qf_sign_in` cookie, and sends the person to `/check-email` to enter the code WorkOS emailed them. Sign-out revokes the session and, in the background, the WorkOS session it started.

**Data.** One D1 database, bound as `CORE_DB`: `auth-core` in production and `auth-preview-core` for PR previews (declared in `wrangler.jsonc`'s `previews` block, ready for when previews are set up). Tables: `accounts`, `pending_sign_ins` and `sessions` (PLAN 1.5). IDs are ULIDs, times ISO 8601 UTC strings, and session tokens, sign-in tokens and states are stored as SHA-256 hashes.

**Security headers.** `workers/app.ts` adds `Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'; object-src 'none'`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` to every response the Worker gives (static assets are served before it). Every cookie is `__Host-` prefixed, `HttpOnly`, `Secure` and `SameSite=Lax`. Every POST form carries a CSRF token, checked against the `__Host-qf_csrf` cookie.

Server code reads bindings with `import { env } from "cloudflare:workers"`. `pnpm typegen` writes their types to `worker-configuration.d.ts` (gitignored). The Cloudflare Vite plugin is kept on v1, as in the sibling repos: v2 needs `cloudflare.config.ts` and the `cf` CLI, and Wrangler can't deploy its builds.

## Integration

Nothing integrates yet. Apps will sign in through the OIDC-shaped endpoints in [PLAN.md](PLAN.md) 1.2, from A3.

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
| `pnpm typecheck` | Generate Worker and route types, then type-check |
| `pnpm db:migrate:local` / `db:migrate:preview` / `db:migrate:production` | Apply the D1 migrations in `migrations/core` to the local, preview or production database. CI migrates production before each deploy |
| `pnpm test` | Build, then run the Worker tests (Vitest with `@cloudflare/vitest-plugin`) against the built Worker, through HTTP, each file with a freshly migrated local D1. They start their own WorkOS emulator (see Testing) |
| `pnpm e2e` | Playwright tests, desktop and mobile Chromium, against a production build on port 4182 (with the local D1 migrated) and its own interactive WorkOS emulator on the next port, seeded from `workos-emulate.config.yaml` (set `PLAYWRIGHT_PORT` to use others, and `PLAYWRIGHT_WORKOS_PORT` for the emulator alone). Run `pnpm exec playwright install chromium` once first |
| `pnpm preview` | Build and serve the production build locally |
| `pnpm deploy:production` | Build and deploy to production by hand, tagged with the current commit. Normally CI does this |

### Running locally against the WorkOS emulator

1. `cp .dev.vars.example .dev.vars`. Its defaults point at the emulator.
2. `pnpm db:migrate:local` to create the local database.
3. `pnpm dev:workos` in one terminal. The emulator holds the users in `workos-emulate.config.yaml`, and its sign-in page lists them. It only signs in users it holds (any other address comes back as "We couldn't sign you in"), so add more to the seed file, or through its API, to sign up someone new.
4. `pnpm dev` in another, then open `/sign-in`.

### Running locally against WorkOS staging

Staging is the real WorkOS, with Google's and Microsoft's sign-in pages. Set `.dev.vars` to:

```
WORKOS_API_KEY=<the staging API key, from the WorkOS dashboard>
WORKOS_CLIENT_ID=client_01JPJHZN8G9VCX2DJA6ETB34ZM
```

Leave out `WORKOS_API_URL`, or leave it empty. Staging accepts the redirect `http://localhost:5173/callback/workos`, so run `pnpm dev` on its default port.

### Testing

- **Worker tests** share one WorkOS emulator for the run (`test/global-setup.ts`), bound to the Worker as `WORKOS_API_URL`. It's never emptied, and test files run in parallel, so each test seeds its own users with `seedWorkOSUser` (`test/support/workos-emulator.ts`), which makes every email unique, and names who signs in with `loginHint`. Tests never assert on what else the emulator holds, such as how many users. It redirects only to `localhost` and `auth.test`, the host the tests use.
- **Production without WorkOS, and WorkOS failures** (`test/sign-in-without-workos.test.ts`) change the Worker's `env` for that file, as hiking's tests do: no API key, a key the emulator refuses, and an address nothing listens on. Miniflare logs that last one as "Network connection lost"; the Worker handles it.
- **"Check your email"** (`test/check-email.test.ts`): the emulator only asks for an emailed code on password sign-ins, so the tests take its real `email_verification_required` from a password sign-in and hand it to the step the callback takes when the code exchange fails (`test/support/email-verification.ts`).
- Each test file gets its own local D1, migrated before it runs (`test/support/apply-migrations.ts`).
- **Playwright** starts the emulator with `--interactive`, so the provider step is a sign-in page that tests fill in, and points the app at it rather than at a developer's `.dev.vars` (unless Playwright reuses a server already running on its port). The emulator's page only signs in users it holds, so a sign-up test first adds the person to the emulator (`e2e/support/workos-emulator.ts`), as Google would know them.

### Deploys

**Pull requests.** CI first works out which files the PR changes, then runs only the checks those files can affect:

| Check | Runs when the PR changes |
|---|---|
| **Lint, format and typecheck** | Anything but Markdown and `docs/` |
| **Worker tests** | The app (`app/`, `workers/`, `migrations/`, `scripts/`, `package.json`, `pnpm-lock.yaml`, `.nvmrc`, `.dev.vars.example`, the Vite, React Router, TypeScript and Wrangler config), `test/`, `vitest.config.ts`, or CI itself (`ci.yml`, `.github/actions/`) |
| **End-to-end tests** | The app, `e2e/`, `playwright.config.ts`, `workos-emulate.config.yaml`, or CI itself |

A single **CI result** check sums them up (skipped checks pass), so it's the only check branch protection needs. A docs-only PR runs none of them. Superseded PR runs are cancelled. There are no PR previews yet.

**Merging to `main`.** CI doesn't repeat the checks, because the PR ran them. It compares the merge with the commit production runs (from `/api/health`). If anything that can change production differs, CI applies any new D1 migrations to `auth-core`, deploys to https://auth.questionablefocus.com and checks that `/api/health` reports the new commit. Docs, the tests (`test/`, `e2e/`, their config and `workos-emulate.config.yaml`) and `dependabot.yml` don't count. When `pnpm-lock.yaml` or the Playwright browser action changes, CI also caches the Playwright browser on `main`, because PR runs can only restore caches from `main` or their own branch.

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
