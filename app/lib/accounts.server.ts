import type { User } from "@workos-inc/node";
import { env } from "cloudflare:workers";

import { appEnvironmentFrom } from "~/apps";

import { newUlid } from "./ulid.server";

/**
 * The account for this WorkOS user, created on their first sign-in, with its email (and whether WorkOS has confirmed
 * it), name and picture brought up to date. Found by WorkOS user ID only, never by email: WorkOS decides which
 * sign-ins are the same person (PLAN 1.3). Returns the account ID.
 */
export async function findOrCreateAccount(user: User): Promise<string> {
  const now = new Date().toISOString();
  const account = await env.CORE_DB.prepare(
    `INSERT INTO accounts (id, workos_user_id, email, email_verified, name, picture_url, created_at, last_signed_in_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (workos_user_id) DO UPDATE SET
       email = excluded.email,
       email_verified = excluded.email_verified,
       name = excluded.name,
       picture_url = excluded.picture_url,
       last_signed_in_at = excluded.last_signed_in_at
     RETURNING id`,
  )
    .bind(
      newUlid(),
      user.id,
      user.email,
      user.emailVerified ? 1 : 0,
      displayName(user),
      normalizedPictureUrl(user.profilePictureUrl),
      now,
      now,
    )
    .first<{ id: string }>();
  if (!account) throw new Error("Saving the account returned no row");
  return account.id;
}

function displayName(user: User): string | null {
  const name = user.name?.trim();
  if (name) return name;
  const fullName = [user.firstName?.trim(), user.lastName?.trim()].filter(Boolean).join(" ");
  return fullName || null;
}

function normalizedPictureUrl(pictureUrl: string | null | undefined): string | null {
  const trimmed = pictureUrl?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol === "https:") return trimmed;
  if (parsed.protocol === "http:" && appEnvironmentFrom(env.APP_ENVIRONMENT) === "development") return trimmed;
  return null;
}
