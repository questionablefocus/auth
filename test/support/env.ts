import { env } from "cloudflare:workers";

/**
 * The Worker settings tests change. `wrangler types` gives each the literal value in wrangler.jsonc (production's),
 * so they're widened to strings here, where tests set them to anything.
 */
type WorkerSettings = Record<
  | "APP_ENVIRONMENT"
  | "WORKOS_API_KEY"
  | "WORKOS_CLIENT_ID"
  | "WORKOS_API_URL"
  | "FAKE_APP_CLIENT_SECRET"
  | "ID_TOKEN_SIGNING_KEYS",
  string
>;

export type WorkerSettingChanges = Partial<WorkerSettings>;

/** The Worker reads `env` on every request, so changing it here changes what the Worker sees. */
const workerSettings: WorkerSettings = env;

/** The Worker's current setting, for tests to build variations of it. */
export function workerSetting(name: keyof WorkerSettings): string {
  return workerSettings[name];
}

/** Runs `run` with the Worker's settings changed, and changes them back afterwards, even if it fails. */
export async function withWorkerSettings<T>(changes: WorkerSettingChanges, run: () => Promise<T>): Promise<T> {
  const names = Object.keys(changes) as (keyof WorkerSettings)[];
  const original = Object.fromEntries(names.map((name) => [name, workerSettings[name]]));
  Object.assign(workerSettings, changes);
  try {
    return await run();
  } finally {
    Object.assign(workerSettings, original);
  }
}
