import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { createWorkOSClient } from "~/lib/workos.server";

describe("the WorkOS client", () => {
  it("refuses to build a client without an API key or client ID", () => {
    expect(() => createWorkOSClient({ ...env, WORKOS_API_KEY: "" })).toThrow(/WORKOS_API_KEY is missing/);
    expect(() => createWorkOSClient({ ...env, WORKOS_CLIENT_ID: undefined })).toThrow(/WORKOS_CLIENT_ID is missing/);
  });
});
