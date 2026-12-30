import { jwtSigner } from "~/lib/signing-keys.server";

/** The public keys tokens are signed with, for apps to check them. Empty until a signing key is set (A5). */
export async function loader() {
  return Response.json({ keys: (await jwtSigner())?.publishedKeys ?? [] });
}
