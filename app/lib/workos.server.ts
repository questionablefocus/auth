import { WorkOS, type WorkOSOptions } from "@workos-inc/node";

import { appEnvironmentFrom } from "~/apps";

/** The Worker env values the WorkOS client is built from. `WORKOS_API_URL` is unset in production, where the SDK talks to the real API. */
export interface WorkOSEnv {
  WORKOS_API_KEY?: string;
  WORKOS_CLIENT_ID?: string;
  WORKOS_API_URL?: string;
  APP_ENVIRONMENT?: string;
}

/**
 * The WorkOS client for this environment: the real WorkOS API, or the WorkOS emulator when `WORKOS_API_URL` points at
 * one (tests and local development). Throws rather than building a client that can't authenticate.
 */
export function createWorkOSClient(env: WorkOSEnv): WorkOS {
  return new WorkOS({
    apiKey: requireSetting(env, "WORKOS_API_KEY"),
    clientId: requireSetting(env, "WORKOS_CLIENT_ID"),
    ...apiHostOptions(env.WORKOS_API_URL, env.APP_ENVIRONMENT),
  });
}

/** Whether this environment can talk to WorkOS: not while WORKOS_API_KEY is unset or empty. */
export function isWorkOSConfigured(env: WorkOSEnv): boolean {
  return Boolean(env.WORKOS_API_KEY && env.WORKOS_CLIENT_ID);
}

function requireSetting(env: WorkOSEnv, name: "WORKOS_API_KEY" | "WORKOS_CLIENT_ID"): string {
  const value = env[name];
  if (!value) {
    throw new Error(
      `WorkOS isn't configured: ${name} is missing. Locally, set it in .dev.vars (see .dev.vars.example).`,
    );
  }
  return value;
}

/** The SDK takes a host, port and scheme rather than a URL, and ignores any path. */
function apiHostOptions(
  apiUrl: string | undefined,
  appEnvironment: string | undefined,
): Pick<WorkOSOptions, "apiHostname" | "port" | "https"> {
  if (!apiUrl) return {};
  if (appEnvironmentFrom(appEnvironment) !== "development") {
    throw new Error("WORKOS_API_URL may only be set in development.");
  }
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    throw new Error("WORKOS_API_URL must be an http(s) origin, such as http://localhost:4100.");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("WORKOS_API_URL must be an http(s) origin, such as http://localhost:4100.");
  }
  return {
    apiHostname: url.hostname,
    port: url.port ? Number(url.port) : undefined,
    https: url.protocol === "https:",
  };
}
