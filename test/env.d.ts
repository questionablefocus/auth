declare namespace Cloudflare {
  interface Env {
    /** Database migrations, read by vitest.config.ts and applied by test/support/apply-migrations.ts. */
    CORE_DB_MIGRATIONS: import("cloudflare:test").D1Migration[];
    /** Set by vitest.config.ts for the tests only. Production sets its own as Worker secrets (PLAN A5 onwards). */
    FAKE_APP_CLIENT_SECRET: string;
    ID_TOKEN_SIGNING_KEYS: string;
  }
}
