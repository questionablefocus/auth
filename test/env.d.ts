declare namespace Cloudflare {
  interface Env {
    /** Database migrations, read by vitest.config.ts and applied by test/support/apply-migrations.ts. */
    CORE_DB_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
