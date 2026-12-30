import { index, type RouteConfig, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("sign-in", "routes/sign-in.tsx"),
  route("sign-out", "routes/sign-out.ts"),
  route("callback/workos", "routes/callback.workos.tsx"),
  route("check-email", "routes/check-email.tsx"),
  route("authorize", "routes/authorize.tsx"),
  route("api/health", "routes/api.health.ts"),
] satisfies RouteConfig;
