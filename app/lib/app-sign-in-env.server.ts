import { env } from "cloudflare:workers";

import type { ClientSecretName } from "~/apps";

/**
 * The Worker env that signing in to apps reads. The secrets are optional: a local run or test may leave one unset,
 * and whatever needs one fails closed without it.
 */
export type AppSignInEnv = { APP_ENVIRONMENT: string; ID_TOKEN_SIGNING_KEYS?: string } & Partial<
  Record<ClientSecretName, string>
>;

/** The live Worker env (tests change it per file), typed as above. */
export const appSignInEnv: AppSignInEnv = env;
