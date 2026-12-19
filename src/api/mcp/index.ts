// API §12.2. RPH owns MCP negotiation, principal-bound sessions, streaming and disposal.
import type { RphDaemonHandle } from "rp-harness";
import { denied, missing, required, type Viewer } from "../server/wire";

export function mcp(request: Request, daemon: RphDaemonHandle, viewer: Viewer) {
  if (!["GET", "POST", "DELETE"].includes(request.method)) missing();
  if (!request.headers.has("authorization")) required();
  if (viewer.principalKind !== "owner" || viewer.veilPolicy !== "open") denied();
  return daemon.handleMcp(request, viewer.sessionId ?? "owner");
}
