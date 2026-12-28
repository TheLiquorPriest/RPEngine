// CORE §§1.3, 2.1 and API §§2–6,8. Mutations run beside PostgreSQL in the supervisor's bounded isolates.
import { map, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import { createPostgresPool, BACKGROUND_CONTEXT, CatalogContract, openPostgresStorage, type RphDaemonHandle } from "rp-harness";
import { createSession } from "@earendil-works/pi-durable";
import { initSessionLineage } from "pi-multiplex";
import { defineAsyncOp, type KernelSupervisor } from "../../supervisor";
import { STARTER_WORLD_MANIFESTS } from "../../blueprints";
import { ingestionEpochRoutes } from "../routes/ingestion-epoch";
import { importWorldRequest, systemOpsRoutes } from "../system";
import { connectionsAcpRoutes } from "../acp";
import { hudRoutes } from "../hud";
import { bindHandBack } from "./active-turns";
import { studioRoutes } from "./studio";
import { integrations } from "../mcp";
import { finishBatch } from "../mcp/approval";
import { blueprints } from "../routes/blueprints-upgrade";
import { atlasCaseboardRoutes } from "../routes/atlas-caseboard";
import { largoPreviewRoutes } from "../routes/v54-largo-previews";
import { hamfastRoutes, branchPov } from "../routes/v53-hamfast";
import { catalogRoute, protectEffort } from "../actions";
import { effortDocument } from "../actions/actions";
import { artifactRoutes } from "../routes/artifacts";
import { liveSettlingRoutes } from "../routes/live-settling";
import { retireProgress } from "../../pipeline/promises/settling-registry";
import { skipPreviewRoutes } from "../routes/skip-preview";
import { promiseRoutes } from "../routes/promises";
import { windowsWorkspaceRoutes } from "../routes/windows-workspace";
import { history, withTurnDeletion, withTurnDeletionUndo } from "./history";
import { stage, uploadMedia } from "../routes/stage";
import { worlds } from "../routes/worlds-chronicle";
import { graph } from "../routes/world-cast-wiki";
import { library } from "../routes/library";
import { ApiFault, branch, branchKey, head, invalid, key, match, missing, one, world, type Context, type Viewer, type Route } from "./wire";

export const routes: Route[] = [catalogRoute(()=>routes),...hamfastRoutes,...largoPreviewRoutes,...atlasCaseboardRoutes,...skipPreviewRoutes,...promiseRoutes,...liveSettlingRoutes,...artifactRoutes,...windowsWorkspaceRoutes,...studioRoutes,...ingestionEpochRoutes,...systemOpsRoutes,...connectionsAcpRoutes,...hudRoutes,...integrations,...blueprints,...worlds, ...history, ...stage, ...graph, ...library];
export type RpeV5Operation = (context: Context, input: Record<string, unknown>) => Promise<unknown>;
export interface RpeV5ServiceHooks {
  evaluateMacros?: RpeV5Operation;
  autocompleteMacros?: RpeV5Operation;
  search?: RpeV5Operation;
  embedQuery?: Context["embedQuery"];
  simulateActivation?: RpeV5Operation;
  // Keys are the canonical METHOD /api/v1/.../:param templates. All checks run before a service is called.
  operations?: Readonly<Record<string, RpeV5Operation>>;
}

const request = obj({ db: str(), path: str(), method: str(), params: map(str()), input: map(unknown()),
  workspace:opt(str()), dataDir:opt(str()), viewer: map(unknown()), w: str(), b: str(), session: opt(str()) });
function declare(plane: "worker-actor" | "worker-terminal") {
  return defineAsyncOp({
    name: "api." + plane, plane, inputSchema: request, moduleUrl: import.meta.url,
    memoryBudgetMiB: 128, timeoutMs: 30000, maxInputBytes: 256 * 1024,
    async fn(ctx, { db, path, method, params, viewer, w, b, input, session, workspace, dataDir }) {
      const route = routes.find(r => r.path === path && r.method === method) ?? missing();
      const batch = plane === "worker-terminal" && route.path === world + "/macros/evaluate";
      if (!batch && "worker-" + route.plane !== plane) invalid();
      await using sql = createPostgresPool(db, { max: 1 });
      return await route.run({ sql,workspace,dataDir,connectionUrl:db,supervisor:{ dispatch:ctx.dispatch },params, w, b, signal: ctx.signal, viewer: viewer as unknown as Viewer, session }, route.parse(input));
    },
  });
}
export const apiActor = declare("worker-actor");
export const apiTerminal = declare("worker-terminal");

async function provision(c: Context, daemon: RphDaemonHandle, input: Record<string, unknown>, path: string) {
  if (path === "/worlds") {
    const { id } = await daemon.catalog.createSession({ kind: "branch", title: String(input.title),
      scope: { worldId: c.w, branchId: branchKey(c.w,"main") } });
    try {
      const storage = await openPostgresStorage(c.sql, id, { ownsPool: false });
      const writer = createSession(storage);
      try {
        await writer.commit(tx => initSessionLineage(tx, { sessionId: id, disposition: "live" }), BACKGROUND_CONTEXT);
      } finally { await writer.close(BACKGROUND_CONTEXT); }
      return id;
    } catch (e) { await daemon.catalog.deleteSession(id); throw e; }
  }
  const rehearsal = path.endsWith("/rehearsals");
  const parent = rehearsal ? c.b : branchKey(c.w, String(input.parentBranchId ?? "main"));
  const row = one(await c.sql`select rph_session_id,head_seq from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${parent}
    and disposition in ('live','rehearsal') limit 1`);
  if (Number(input.forkTurnSeq) > Number(row.head_seq)) invalid();
  const catalog = await daemon.hostInstance.get(CatalogContract, {}, BACKGROUND_CONTEXT);
  try {
    const child = await catalog.createSession({ parentSessionId: row.rph_session_id, fork: { mode: "cow",
      disposition: rehearsal ? "rehearsal" : "live", label: String(input.label ?? "Rehearsal") } }, BACKGROUND_CONTEXT);
    try {
      await daemon.catalog.updateSession(child.id,{ scope:{ worldId:c.w,branchId:branchKey(c.w,rehearsal ? c.params.rehearsalId : String(input.branchId)) } });
      return child.id;
    } catch (error) { await daemon.catalog.deleteSession(child.id); throw error; }
  } finally { catalog.release(); }
}

export function lookup(method: string, parts: string[]) {
  for (const route of routes) {
    if (method !== route.method) continue;
    const params = match(route.path, parts);
    if (params) return { route, params };
  }
}
export async function execute(daemon: RphDaemonHandle, supervisor: KernelSupervisor, providers:import('./providers').Providers,
  dataDir:string, services: RpeV5ServiceHooks,
  route: Route, params: Record<string, string>, viewer: Viewer, raw: Record<string, unknown>, signal: AbortSignal, upload?: Request,
  events?: Pick<NonNullable<Context["owner"]>,"lifetimeSignal" | "notifyBranch" | "mcp" | "flightLog">) {
  const { path, method, plane } = route;
  if (path===branch+"/turns/send" && raw.role==="understudy")
    throw new ApiFault("player_agency_violation","A player must choose their own action.");
  if (method!=="GET" && (path.startsWith("/guidance/") || path.startsWith("/files/") || path.endsWith("/cast/:actorId/settings"))) {
    // A complete editor save can legitimately echo the existing effort.
    // Only the YAML writer can compare that value with its locked preimage.
    const {content,path:docPath,...metadata}=raw;
    const yaml=!path.endsWith("/cast/:actorId/settings") && typeof docPath==="string" && effortDocument(docPath);
    protectEffort(yaml ? metadata : raw);
  }
  const input = upload ? {} : route.parse(raw) as Record<string, unknown>;
  const w = params.worldId ?? viewer.worldId ?? String(input.worldId ?? key()), b = branchKey(w, params.branchId ?? viewer.branchId ?? String(input.branchId ?? "main"));
  const c: Context = { sql: daemon.pg.sql,connectionUrl:daemon.pg.connectionUrl,dataDir,supervisor,owner:{dataDir,daemon,kernel:supervisor,providers,...events}, w, b, viewer, params, signal, runSync: supervisor.runSync.bind(supervisor),
    embedQuery: services.embedQuery ?? providers.embedding?.embedQuery,
    macroBatch(ask) {
      return supervisor.dispatch(apiTerminal, {
        db: daemon.pg.connectionUrl, path: world + "/macros/evaluate", method: "POST", params, input: { ...ask },
        w, b, viewer: { ...this.viewer },
      }, { signal:this.signal });
    },
  };
  if (([branch+"/chronicle",branch+"/media",branch+"/media/:sha256",branch+"/pictures",branch+"/whispers",branch+"/live",branch+"/turns/send",
      branch+"/live/events",branch+"/scene",branch+"/cast",branch+"/entities"].includes(route.path)
      || method==="GET" && (path.startsWith(branch+"/realities") || path.startsWith(branch+"/artifacts"))
      || path.startsWith(branch+"/blueprints/") || path===branch+"/blueprints") && viewer.principalKind==="owner" && viewer.veilPolicy==="down" && !viewer.seatId) {
    c.viewer=viewer={...viewer,seatId:(await branchPov(c)).activePovEntityId ?? undefined};
  }
  if (upload) return path===branch+"/media" ? uploadMedia(c,upload) : importWorldRequest(c,upload);
  const hook = services.operations?.[method + " /api/v1" + path] ??
    (path.endsWith("/macros/evaluate") ? services.evaluateMacros : path.endsWith("/macros/autocomplete") ? services.autocompleteMacros :
      path.endsWith("/search") ? services.search : path.endsWith("/simulate-activation") ? services.simulateActivation : undefined);
  if (hook) return await hook(c, input);
  const create = method === "POST" && (path === "/worlds" || path.endsWith("/branches") || path.endsWith("/rehearsals"));
  if (create && path !== "/worlds") {
    if (path.endsWith("/rehearsals")) params.rehearsalId = key();
    else input.branchId ??= key();
  }
  if (create && path === "/worlds") {
    if (input.starterId) {
      const starter = STARTER_WORLD_MANIFESTS.find(s=>s.starterId===input.starterId) ?? invalid();
      input.title ??= starter.title;
    }
    if (!input.title) invalid();
  }
  if (create) c.session = await provision(c, daemon, input, path);
  try {
    const handBack=path===branch+"/live/hand-back" ? bindHandBack(c) : undefined;
    const dispatchWorker = (payload: Record<string, unknown>) => supervisor.dispatch(plane === "terminal" ? apiTerminal : apiActor,
      { db: daemon.pg.connectionUrl, method, path, params, input: payload, workspace:providers.workspace, dataDir, w, b, viewer: { ...viewer }, session: c.session },
      { actorKey: b, signal });
    const result = plane === "main" || plane === "blueprint" ? await route.run(c,input) :
      method === "DELETE" && path === branch + "/turns/:turnSeq"
        ? await withTurnDeletion(c, input as { expectedHeadSeq?: number }, dispatchWorker)
        : method === "POST" && (path === branch + "/receipts/:receiptId/undo" || path === branch + "/gm/undo")
          ? await withTurnDeletionUndo(c, input, dispatchWorker)
          : await dispatchWorker(input);
    if (method==="DELETE" && path===branch+"/turns/:turnSeq")
      retireProgress(c.sql,{worldId:w,branchId:b},Number(params.turnSeq));
    if (path==="/integrations/pending-requests/batch-approve")
      return await finishBatch(c,result as Parameters<typeof finishBatch>[1]);
    // The actor has committed before the owner tells live sessions to reload.
    if ((path===branch+"/guidance/quarantine/:artifactId/restore" || path===branch+"/receipts/:receiptId/undo" ||
        path===branch+"/gm/undo") &&
        result && typeof result==="object" && "guidanceRevision" in result && result.guidanceRevision!=null)
      await c.owner?.providers.invalidateGuidance(String(result.guidanceRevision));
    if (handBack) return await handBack(result);
    if (method === "DELETE" && (path === branch || path === world) || params.rehearsalId && method==="POST" && !create) {
      const { archiveSessions, ...reply } = result as { archiveSessions:string[] };
      for (const id of archiveSessions) {
        await daemon.workers.stop(id,BACKGROUND_CONTEXT);
        try { await daemon.catalog.archiveSession(id); }
        catch (error) {
          if (!path.endsWith("/promote") || !(error instanceof Error && error.message==="session_missing")) throw error;
        }
      }
      return reply;
    }
    if (method === "PATCH" && path === branch) {
      const { updateSession,...reply } = result as { updateSession:string };
      if (input.archived === true) await daemon.workers.stop(updateSession,BACKGROUND_CONTEXT);
      if (input.label != null || input.archived != null) await daemon.catalog.updateSession(updateSession,{
        title:input.label as string | undefined,archived:input.archived as boolean | undefined });
      return reply;
    }
    return result;
  } catch (e) {
    if (c.session && !(await c.sql`select 1 from rpe_v5.rpe_branch where world_id=${w} and rph_session_id=${c.session} limit 1`).length)
      await daemon.catalog.deleteSession(c.session);
    const fault=e as {code?:string;details?:Record<string,unknown>};
    if (fault?.code==="conservation_undo_conflict" || fault?.code==="referential_closure_conflict") {
      const message=fault.code==="conservation_undo_conflict" ? "One part of this change has moved on. Review the affected records." :
        "Some discoveries refer to records outside the parent branch.";
      return Response.json({error:{code:fault.code,message,details:fault.details}},{status:409});
    }
    throw e;
  }
}
