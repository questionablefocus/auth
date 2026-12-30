// Runs before each test file: brings the file's local database up to the latest migration.
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.CORE_DB, env.CORE_DB_MIGRATIONS);
