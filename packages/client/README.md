# @questionablefocus/auth-client

Signs people in to a Questionable Focus app through [auth.questionablefocus.com](https://auth.questionablefocus.com): the sign-in redirect, the callback (which hands the app who signed in, so it can act on them before they land), the app's session in an encrypted `__Host-` cookie, refreshing it every 15 minutes, and signing out. Web APIs only, for React Router on Workers (and Node). It also has a testing kit, a fake auth service for apps' tests (`@questionablefocus/auth-client/testing`).

It's published to GitHub Packages as a private package, so installing it needs a GitHub token with `read:packages` that can read it: yours if you can read this repo, and an app's CI `GITHUB_TOKEN` once the app's repo has been granted access. In the app's `.npmrc`:

```ini
@questionablefocus:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN:-no-token}
```

then:

```sh
gh auth refresh -s read:packages   # once
NODE_AUTH_TOKEN=$(gh auth token) pnpm add @questionablefocus/auth-client@^0.3.0
```

and pass the token the same way to every install (`NODE_AUTH_TOKEN=$(gh auth token) pnpm install`).

`@questionablefocus/auth-client/cookies` (the session cookie's name, `carriesSessionCookie`, `addSessionCookies`) and `@questionablefocus/auth-client/errors` (`SignInError`) don't load the client's OAuth library, for edge caches and apps whose sign-in may be off. What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

See [docs/integrating-an-app.md](https://github.com/questionablefocus/auth/blob/main/docs/integrating-an-app.md) for CI, how to use the client, and how it's released.
