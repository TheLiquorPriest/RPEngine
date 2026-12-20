// API §§1, 9, 11–12. Collect the exported tables even while their
// registrations move into the main dispatcher. No listener or database.
import { join } from "node:path";
import * as operations from "../../src/api/server/operations";
import * as ingestion from "../../src/api/routes/ingestion-epoch";
import * as system from "../../src/api/system";
import * as acp from "../../src/api/acp";
import * as hud from "../../src/api/hud";
import * as auth from "../../src/api/auth";
import * as chord from "../../src/api/chord";
import * as mcp from "../../src/api/mcp";
import { branch, world, type Route } from "../../src/api/server/wire";
import { by, document, ROOT } from "../reference/markdown";
import { renderReference, type Endpoint } from "./render";

export const REFERENCE_FILE = join(ROOT, "docs/api.md");

// Authentication and the protocol handshakes run before Route lookup in
// server/index.ts and auth/index.ts. They never enter a worker dispatcher.
const direct: [string, string, string][] = [
  ["GET", "/status", "public"],
  ["POST", "/auth/signin", "owner key"],
  ["POST", "/auth/join/:token", "invitation"],
  ["GET", "/auth/session", "session"],
  ["POST", "/auth/signout", "session"],
  ["GET", "/auth/sessions", "owner"],
  ["DELETE", "/auth/sessions/:sessionId", "owner"],
  ["POST", branch + "/invites", "owner"],
  ["DELETE", world + "/invites/:grantId", "owner"],
  ["POST", "/hud/pair", "registration secret or owner"],
  ["GET", "/runtime/resources", "owner"],
  ["GET", "/rph/chord-ws", "play"],
  ["POST", "/rph/chord", "play"],
];
const planes = { main: "control-main", actor: "worker-actor", terminal: "worker-terminal", blueprint: "worker-blueprint" };

export function readTable() {
  const entries = new Map<string, Endpoint>();
  function add(method: string, path: string, access: string, plane: string) {
    if (!path.startsWith("/") || !method || !access || !plane) throw new Error("Invalid route " + method + " " + path);
    const full = path.startsWith("/api/v1/") || path === "/mcp" ? path : "/api/v1" + path;
    const key = method + " " + full;
    const existing = entries.get(key);
    if (existing && (existing.access !== access || existing.plane !== plane)) throw new Error("Conflicting declarations for " + key);
    entries.set(key, { method, path: full, access, plane });
  }
  for (const mod of [operations, ingestion, system, acp, hud, auth, chord, mcp]) {
    for (const value of Object.values(mod)) {
      if (!Array.isArray(value) || !value.some(item => item && typeof item === "object" && "method" in item && "path" in item)) continue;
      for (const route of value as Route[]) add(route.method, route.path, route.access, planes[route.plane]);
    }
  }
  if (!entries.size) throw new Error("No route tables found");
  for (const [method, path, access] of direct) add(method, path, access, "control-main");
  for (const method of ["GET", "POST", "DELETE"]) add(method, "/mcp", "MCP grant or owner bearer", "control-main");
  return by([...entries.values()], r => r.path + " " + r.method);
}

export function generateApi() {
  return renderReference(readTable(), chord.BranchWatch.name);
}

if (import.meta.main) document(REFERENCE_FILE, generateApi());
