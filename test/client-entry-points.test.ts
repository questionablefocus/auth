import { describe, expect, it } from "vitest";

import clientPackage from "../packages/client/package.json";

/** The published build's modules, by path from this file, as apps get them. */
const BUILT_MODULES = import.meta.glob<string>("../packages/client/dist/**/*.js", {
  query: "?raw",
  import: "default",
  eager: true,
});

describe("the client's entry points", () => {
  it("load only the packages each needs, so the light ones cost apps nothing in an isolate whose sign-in is off", () => {
    const loaded = Object.fromEntries(
      Object.keys(clientPackage.exports).map((entry) => [entry, packagesLoadedBy(entry as ClientEntry)]),
    );

    expect(loaded).toEqual({
      ".": ["oauth4webapi"],
      "./cookies": [],
      "./errors": [],
      "./testing": ["oauth4webapi"],
      "./testing/node": ["node:http", "oauth4webapi"],
    });
  });
});

type ClientEntry = keyof typeof clientPackage.exports;

/** The packages (not the client's own modules) that importing `entry` loads, statically or dynamically. */
function packagesLoadedBy(entry: ClientEntry): string[] {
  const packages = new Set<string>();
  const visited = new Set<string>();
  const toVisit = [new URL(clientPackage.exports[entry].default, "file:///client/").href];
  for (let module = toVisit.pop(); module; module = toVisit.pop()) {
    if (visited.has(module)) continue;
    visited.add(module);
    for (const specifier of importsOf(builtSource(module))) {
      if (specifier.startsWith(".")) toVisit.push(new URL(specifier, module).href);
      else packages.add(specifier);
    }
  }
  return [...packages].toSorted();
}

function builtSource(moduleUrl: string): string {
  const source = BUILT_MODULES[`../packages/client/${moduleUrl.replace("file:///client/", "")}`];
  if (source === undefined) throw new Error(`No built module ${moduleUrl}: is the client built?`);
  return source;
}

function importsOf(source: string): string[] {
  const statements = source.matchAll(
    /^\s*(?:import|export)\b[^;]*?\bfrom\s*"([^"]+)"|^\s*import\s*"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/gm,
  );
  return [...statements].map((match) => match[1] ?? match[2] ?? match[3] ?? "");
}
