# Project instructions

- `README.md` is the service's summary. Update it whenever a feature is added, changed or removed: move items from planned to built, and keep the architecture and integration sections accurate.
- `PLAN.md` holds the roadmap, open questions and the decisions log. Tick off tasks as they're completed and record answered questions in the decisions log.
- Keep PRs small: one roadmap item per PR, ideally well under 500 lines of hand-written code (lockfiles don't count).
- Before pushing, run `pnpm lint`, `pnpm format`, `pnpm typecheck` and `pnpm test`.
- Follow the conventions of the sibling repos, `questionablefocus/hiking` and `questionablefocus/dailies` (same stack, scripts, CI shape and config). Copy from them rather than reinventing.

## Auth rules

- Only this service talks to WorkOS. Apps talk to this service through the OIDC-shaped endpoints in `PLAN.md` 1.2.
- Coding agents may use the WorkOS MCP server (`.mcp.json`) to manage WorkOS configuration, in a sandbox environment by default. Production changes need the user's explicit go-ahead. Never copy WorkOS data (user records, emails, IDs) into commits, PRs or issues: the repo is public.
- Never redirect to a URL that isn't an exact match for a registered callback in the app registry. Never pass a free-form "return to" URL through this service.
- Tokens, codes and session tokens are stored hashed. Cookies are `__Host-` prefixed, `HttpOnly`, `Secure`, `SameSite=Lax`.
- Test against the WorkOS emulator (`@workos/emulate`), never hand-written mocks of the WorkOS API.

## Code style

- Prefer clear, descriptive names over comments.
- Extract large standalone blocks into well-named functions.
- Prefer outside-in tests that describe behaviour (Worker tests through HTTP, Playwright for UI flows) over tests of internals.
