# @questionablefocus/auth-client

Signs people in to a Questionable Focus app through [auth.questionablefocus.com](https://auth.questionablefocus.com): the sign-in redirect, the callback, the app's session in an encrypted `__Host-` cookie, refreshing it every 15 minutes, and signing out. Web APIs only, for React Router on Workers (and Node). It also has a testing kit, a fake auth service for apps' tests (`@questionablefocus/auth-client/testing`).

It's published to GitHub Packages as a private package, so installing it needs a GitHub token with `read:packages` that can read it: yours if you can read this repo, and an app's CI `GITHUB_TOKEN` once the app's repo has been granted access. In the app's `.npmrc`:

```ini
@questionablefocus:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

then:

```sh
gh auth refresh -s read:packages
export NODE_AUTH_TOKEN=$(gh auth token)
pnpm add @questionablefocus/auth-client@^0.1.0
```

CI and Dependabot need a token too. See [docs/integrating-an-app.md](https://github.com/questionablefocus/auth/blob/main/docs/integrating-an-app.md) for those, how to use the client, and how it's released. It's built from `src/` with `pnpm client:build` at the repo root, and published by tagging the repo `client-v<version>`.
