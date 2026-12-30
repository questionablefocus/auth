# Auth

One Questionable Focus account for every app. The central sign-in at [auth.questionablefocus.com](https://auth.questionablefocus.com), used by [hiking](https://hiking.questionablefocus.com), [dailies](https://dailies.questionablefocus.com) and future apps.

People sign in with a social provider (no passwords), from whichever app they're using, and are sent back to where they were. Identity is handled by [WorkOS](https://workos.com) behind our own sign-in pages. See [PLAN.md](PLAN.md) for the design and roadmap.

## Features

Built:

- The service skeleton: a placeholder home page ("Questionable Focus account", sign-in coming soon), kept out of search results for now
- `GET /api/health`, reporting the environment, the deployed commit and the Worker version

Planned:

- Sign in and sign up with social providers on our own pages
- Sign in to any registered app and return to the page you left (OIDC-shaped authorization code + PKCE)
- Staying signed in, signing out of one app or everywhere
- A shared client and integration guide for apps
- Later: a "your apps" dashboard, account settings, billing

## Architecture

A [React Router](https://reactrouter.com) v8 app (framework mode, server-rendered) running as a Cloudflare Worker, with Tailwind. Same stack, scripts and CI as hiking and dailies. Production is served only from the custom domain `auth.questionablefocus.com` (`workers_dev` and `preview_urls` are off, so there are no workers.dev or version preview URLs).

Code layout: `app/` is the React Router app (routes in `app/routes.ts`, `GET /api/health` in `app/routes/api.health.ts`), `workers/app.ts` is the Worker entry, `test/` the Worker tests and `e2e/` the Playwright tests.

| Endpoint | Returns |
|---|---|
| `GET /` | The placeholder home page |
| `GET /api/health` | `{ "status": "ok", "environment": "production", "commit": "<sha>", "version": { "id", "deployedAt" } }`, never cached. `commit` is the Git commit the build came from (`APP_COMMIT_SHA` in CI, `git rev-parse HEAD` locally, `dev` outside a Git checkout) |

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
| `pnpm lint` / `pnpm lint:fix` | Lint with [oxlint](https://oxc.rs/docs/guide/usage/linter) |
| `pnpm format` / `pnpm format:check` | Format with [oxfmt](https://oxc.rs/docs/guide/usage/formatter) |
| `pnpm typecheck` | Generate Worker and route types, then type-check |
| `pnpm test` | Build, then run the Worker tests (Vitest with `@cloudflare/vitest-plugin`) against the built Worker, through HTTP |
| `pnpm e2e` | Playwright tests, desktop and mobile Chromium, against a production build on port 4182 (set `PLAYWRIGHT_PORT` to use another). Run `pnpm exec playwright install chromium` once first |
| `pnpm preview` | Build and serve the production build locally |
| `pnpm deploy:production` | Build and deploy to production by hand, tagged with the current commit. Normally CI does this |

There are no local secrets yet. `.dev.vars.example` will list them, with emulator defaults, from A1.

### Deploys

**Pull requests.** CI first works out which files the PR changes, then runs only the checks those files can affect:

| Check | Runs when the PR changes |
|---|---|
| **Lint, format and typecheck** | Anything but Markdown and `docs/` |
| **Worker tests** | The app (`app/`, `workers/`, `package.json`, `pnpm-lock.yaml`, `.nvmrc`, `.dev.vars.example`, the Vite, React Router, TypeScript and Wrangler config), `test/`, `vitest.config.ts`, or CI itself (`ci.yml`, `.github/actions/`) |
| **End-to-end tests** | The app, `e2e/`, `playwright.config.ts`, or CI itself |

A single **CI result** check sums them up (skipped checks pass), so it's the only check branch protection needs. A docs-only PR runs none of them. Superseded PR runs are cancelled. There are no PR previews yet.

**Merging to `main`.** CI doesn't repeat the checks, because the PR ran them. It compares the merge with the commit production runs (from `/api/health`). If anything that can change production differs, CI deploys to https://auth.questionablefocus.com and checks that `/api/health` reports the new commit. Docs, the tests (`test/`, `e2e/` and their config) and `dependabot.yml` don't count. When `pnpm-lock.yaml` or the Playwright browser action changes, CI also caches the Playwright browser on `main`, because PR runs can only restore caches from `main` or their own branch.

### GitHub secret

CI deploys need one repository secret, `CLOUDFLARE_API_TOKEN`. The deploy job fails with a clear error if it's missing. Create it as an account API token limited to the Questionable Focus account and the `questionablefocus.com` zone, with:

| Scope | Permission | Used for |
|---|---|---|
| Account | Workers Scripts: Edit | Deploys |
| Zone (`questionablefocus.com`) | Workers Routes: Edit | The `auth.questionablefocus.com` custom domain |

D1 permissions join these with A2. The account ID is set in `wrangler.jsonc`, so no account ID secret is needed.

### Dependency updates

Dependabot opens weekly grouped PRs for npm packages and GitHub Actions (`.github/dependabot.yml`). Actions are pinned to commit SHAs, and Dependabot keeps the pins up to date. Major versions of `@cloudflare/vite-plugin` are ignored (see Architecture).
