/**
 * Applies D1 migrations to every database bound in wrangler.jsonc.
 *
 *   node scripts/apply-d1-migrations.ts local|preview|production
 *
 * `preview` targets the databases in the `previews` block.
 */
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";

import { readWranglerConfig, WRANGLER_CONFIG_PATH, writePreviewD1Config } from "./lib/preview-wrangler-config.ts";

type MigrationTarget = "local" | "preview" | "production";

function parseTarget(argument: string | undefined): MigrationTarget {
  if (argument === "local" || argument === "preview" || argument === "production") return argument;
  throw new Error(`Usage: node scripts/apply-d1-migrations.ts local|preview|production (got "${argument}")`);
}

function wranglerBinary(): string {
  const local = path.resolve(import.meta.dirname, "../node_modules/.bin/wrangler");
  return existsSync(local) ? local : "wrangler";
}

function applyMigrations(target: MigrationTarget) {
  const config = readWranglerConfig();
  const bindings = target === "preview" ? (config.previews?.d1_databases ?? []) : config.d1_databases;
  if (bindings.length === 0) {
    throw new Error(`No D1 databases configured for "${target}" in ${WRANGLER_CONFIG_PATH}`);
  }

  const previewConfigPath = target === "preview" ? writePreviewD1Config(config) : null;
  const configPath = previewConfigPath ?? WRANGLER_CONFIG_PATH;
  const locationFlag = target === "local" ? "--local" : "--remote";
  const wrangler = wranglerBinary();

  try {
    for (const { binding } of bindings) {
      execFileSync(wrangler, ["d1", "migrations", "apply", binding, locationFlag, "--config", configPath], {
        stdio: "inherit",
      });
    }
  } finally {
    if (previewConfigPath) rmSync(previewConfigPath, { force: true });
  }
}

applyMigrations(parseTarget(process.argv[2]));
