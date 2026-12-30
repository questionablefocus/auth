# Auth

One Questionable Focus account for every app. The central sign-in at [auth.questionablefocus.com](https://auth.questionablefocus.com), used by [hiking](https://hiking.questionablefocus.com), [dailies](https://dailies.questionablefocus.com) and future apps.

People sign in with a social provider (no passwords), from whichever app they're using, and are sent back to where they were. Identity is handled by [WorkOS](https://workos.com) behind our own sign-in pages. See [PLAN.md](PLAN.md) for the design and roadmap.

## Features

Built: nothing yet.

Planned:

- Sign in and sign up with social providers on our own pages
- Sign in to any registered app and return to the page you left (OIDC-shaped authorization code + PKCE)
- Staying signed in, signing out of one app or everywhere
- A shared client and integration guide for apps
- Later: a "your apps" dashboard, account settings, billing
