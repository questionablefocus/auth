/// <reference types="node" />
/**
 * The fake issuer as a Node server, for Playwright's `webServer` and Vitest's `globalSetup`, so apps' Workers (and
 * browsers) reach it over HTTP as they would the real auth service.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { createFakeIssuer, type FakeIssuer, type FakeIssuerOptions } from "./fake-issuer.ts";

export interface StartFakeIssuerOptions extends Omit<FakeIssuerOptions, "issuer"> {
  /** Defaults to 0: any free port. */
  port?: number;
}

export interface RunningFakeIssuer extends FakeIssuer {
  close(): Promise<void>;
}

/**
 * Starts the fake issuer on `http://localhost:<port>`, listening on both loopback addresses (`127.0.0.1` and, where
 * there is one, `::1`), as `localhost` may mean either.
 */
export async function startFakeIssuer(options: StartFakeIssuerOptions): Promise<RunningFakeIssuer> {
  const ipv4 = createServer();
  const port = await listen(ipv4, options.port ?? 0, "127.0.0.1");
  const ipv6 = createServer();
  const servers = (await listensWherePossible(ipv6, port, "::1")) ? [ipv4, ipv6] : [ipv4];
  const fakeIssuer = createFakeIssuer({ ...options, issuer: `http://localhost:${port}` });
  for (const server of servers) {
    server.on("request", (incoming, outgoing) => void respond(fakeIssuer, incoming, outgoing));
  }
  return { ...fakeIssuer, close: async () => void (await Promise.all(servers.map(closed))) };
}

async function respond(fakeIssuer: FakeIssuer, incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  try {
    const response = await fakeIssuer.fetch(await asRequest(incoming, fakeIssuer.issuer));
    const headers: Record<string, string | string[]> = Object.fromEntries(response.headers);
    if (headers["set-cookie"]) headers["set-cookie"] = response.headers.getSetCookie();
    outgoing.writeHead(response.status, headers).end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("The fake issuer couldn't answer", error);
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end();
  }
}

/** The Node request as a Fetch API `Request`, its body (always a small form) read in full, as text. */
async function asRequest(incoming: IncomingMessage, origin: string): Promise<Request> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    for (const each of [value ?? []].flat()) headers.append(name, each);
  }
  const hasBody = incoming.method !== "GET" && incoming.method !== "HEAD";
  const body = hasBody ? await bodyOf(incoming) : undefined;
  return new Request(new URL(incoming.url ?? "/", origin), { method: incoming.method, headers, body });
}

async function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve((server.address() as AddressInfo).port));
  });
}

async function bodyOf(incoming: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
}

/** Whether `server` could listen there: a machine without IPv6 has no `::1`. */
async function listensWherePossible(server: Server, port: number, host: string): Promise<boolean> {
  return listen(server, port, host).then(
    () => true,
    () => false,
  );
}

async function closed(server: Server): Promise<void> {
  if (!server.listening) return;
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
