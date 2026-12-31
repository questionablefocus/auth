import type { User } from "@workos-inc/node";
import { env } from "cloudflare:workers";

import { INVITE_ONLY_APP } from "./app-sign-in";

// Nothing lists an account for an invite-only app over HTTP yet (PLAN Q1), so these helpers are the tests' only way
// in, through the database: the one place the tests know its tables.

/** Lists `user` among the accounts the invite-only fake app allows. */
export async function grantInviteOnlyAccess(user: User): Promise<void> {
  await env.CORE_DB.prepare(
    `INSERT OR IGNORE INTO app_access (app_id, account_id, granted_at)
     SELECT ?, id, ? FROM accounts WHERE workos_user_id = ?`,
  )
    .bind(INVITE_ONLY_APP.id, new Date().toISOString(), user.id)
    .run();
}

/** Takes `user` off the invite-only fake app's list. */
export async function revokeInviteOnlyAccess(user: User): Promise<void> {
  await env.CORE_DB.prepare(
    "DELETE FROM app_access WHERE app_id = ? AND account_id = (SELECT id FROM accounts WHERE workos_user_id = ?)",
  )
    .bind(INVITE_ONLY_APP.id, user.id)
    .run();
}
