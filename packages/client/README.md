# @questionablefocus/auth-client

Signs people in to a Questionable Focus app through [auth.questionablefocus.com](https://auth.questionablefocus.com): the sign-in redirect, the callback, the app's session in an encrypted `__Host-` cookie, refreshing it every 15 minutes, and signing out. Web APIs only, for React Router on Workers (and Node).

```sh
pnpm add "github:questionablefocus/auth#client-v0.1.0&path:packages/client"
```

See [docs/integrating-an-app.md](../../docs/integrating-an-app.md). `dist/` is built from `src/` with `pnpm client:build` at the repo root, and committed.
