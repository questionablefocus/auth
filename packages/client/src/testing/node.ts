/// <reference types="node" />
/**
 * The fake issuer as a Node server, for Playwright's `webServer` and Vitest's `globalSetup`, so apps' Workers (and
 * browsers) reach it over HTTP as they would the real auth service.
 */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

import { createFakeIssuer, type FakeIssuer, type FakeIssuerOptions } from "./fake-issuer.ts";

export interface RunningFakeIssuer extends FakeIssuer {
  close(): Promise<void>;
}

/** Starts the fake issuer on `http://localhost:<port>` (any free port for 0, the default). */
export async function startFakeIssuer(
  options: Omit<FakeIssuerOptions, "issuer"> & { port?: number },
): Promise<RunningFakeIssuer> {
  let fakeIssuer: FakeIssuer | undefined;
  const server = createServer((incoming, outgoing) => {
    if (!fakeIssuer) return void outgoing.writeHead(503).end();
    fakeIssuer
      .fetch(asRequest(incoming, fakeIssuer.issuer))
      .then(async (response) => {
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      })
      .catch((error: unknown) => {
        console.error("The fake issuer failed", error);
        outgoing.writeHead(500).end();
      });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "localhost", resolve));
  const { port } = server.address() as AddressInfo;
  const started = createFakeIssuer({ ...options, issuer: `http://localhost:${port}` });
  fakeIssuer = started;
  return {
    issuer: started.issuer,
    fetch: started.fetch,
    signOutEverywhere: started.signOutEverywhere,
    close: async () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

function asRequest(incoming: IncomingMessage, origin: string): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    for (const each of [value ?? []].flat()) headers.append(name, each);
  }
  const hasBody = incoming.method !== "GET" && incoming.method !== "HEAD";
  return new Request(new URL(incoming.url ?? "/", origin), {
    method: incoming.method,
    headers,
    body: hasBody ? (Readable.toWeb(incoming) as ReadableStream) : undefined,
    duplex: "half",
  } as RequestInit);
}
