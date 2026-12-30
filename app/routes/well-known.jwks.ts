import { publishedSigningKeys } from "~/lib/id-tokens.server";

/** The public keys ID tokens are signed with, for apps to check them. Empty until a signing key is set (A5). */
export async function loader() {
  return Response.json({ keys: await publishedSigningKeys() });
}
