import { index, type RouteConfig, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("sign-in", "routes/sign-in.tsx"),
  route("sign-out", "routes/sign-out.tsx"),
  route("callback/workos", "routes/callback.workos.tsx"),
  route("check-email", "routes/check-email.tsx"),
  route("authorize", "routes/authorize.tsx"),
  route("token", "routes/token.ts"),
  route("revoke", "routes/revoke.ts"),
  route("userinfo", "routes/userinfo.ts"),
  route(".well-known/jwks.json", "routes/well-known.jwks.ts"),
  route(".well-known/openid-configuration", "routes/well-known.openid-configuration.ts"),
  route("api/health", "routes/api.health.ts"),
] satisfies RouteConfig;
