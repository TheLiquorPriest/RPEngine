// API §§1, 11–12. Single owner for the shared kernel, daemon, Chord links and PG cluster.
import { realpath, rm, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { BACKGROUND_CONTEXT, createRphDaemon, formatChordError, openPostgresStorage,
  type Context, type HostModelInfo, type RphDaemonHandle } from "rp-harness";
import { AgentDoc, createSession, ROOT_CONVERSATION_ID, type ConversationId } from "@earendil-works/pi-durable";
import { ensureGuidanceRevision } from "../../guidance/revision";
import { ALL_FIRST_PARTY_BLUEPRINTS } from "../../blueprints/packs";
import { isV50 } from "../../kernel/migrate/legacy-compiler/backup";
import { runOfflineV4Migration } from "../../kernel";
import { configuredLumiverse } from "../../kernel/migrate/lumiverse-reader";
import { runV54StartupHygiene } from "../../kernel/ddl/hygiene-v54";
import { runV53StartupHygiene } from "../../kernel/ddl/hygiene-v53";
import { ensureRpeV5Schema, RPE_SCHEMA_VERSION } from "../../kernel/ddl";
import { KernelSupervisor } from "../../supervisor";
import { ensureAcpSchema, resolveConnectionModel } from "../acp";
import { cancelSignIns } from "../acp/signin";
import { ensureSystemOpsSchema, provisionBranchSessions } from "../system";
import { commandOwner, syncGrants } from "./control";
import { localPg, privateWrite, readObject } from "../cli/local";
import { finalizeCampaignSessions, migrateV4SystemState } from "./v4-state";
import { assertGrowthAuthority, roster } from "../../pipeline/company/workflows";
import { LiveFault } from "../routes/live-control";
import { authentication, authorizeRequest, ownerKey, projectSystem } from "../auth";
import { chordBridge } from "../chord";
import { mcp } from "../mcp";
import { ApiFault, branchKey, checkId, denied, failure, invalid, json, missing, pathParts, readInput, type Viewer } from "./wire";
import { configureFlightLog, flightLog as defaultFlightLog } from "../../kernel/log";
import { createProviders, type ModelSelection } from "./providers";
import { drainTurns, turnsFor, type FlightLogger } from "./active-turns";
import { defaultSavedModel } from "./history";
import { installActionProjection } from "../../pipeline/seats/actions";
import { hostTools } from "./tools";
import { branchPov } from "../routes/v53-hamfast";
import { execute, lookup, type RpeV5ServiceHooks } from "./operations";

export interface RpeV5Options {
  dataDir: string;
  host?: string;
  port?: number;
  databaseUrl?: string;
  uiDir?: string;
  ownerKey?: string;
  models?: ModelSelection;
  services?: RpeV5ServiceHooks;
  log?: (line: string) => void;
  flightLog?: FlightLogger;
}
const version = process.env.LRE_BUILD_ID ?? "dev";
const source = import.meta.url.endsWith(".ts");
const turnMessages = {
  outline_free_workflow: "This workflow has no outline to hold.",
  missing_reconciliation_unit: "Choose a unit for this change before continuing.",
  promise_dependency_conflict: "Review the dependencies between pending world details.",
  promise_canon_conflict: "A pending world detail conflicts with canon.",
  promise_posting_conflict: "The pending change could not be recorded. Review the current state.",
  missing_promise_delivery: "The pending world detail has no change to apply.",
  line_scene_required: "Continue as a scene to resolve this change.",
  draft_unapproved: "The draft still needs approval before release.",
  invalid_artifact: "The outline or draft could not be saved.",
  auto_mend_unavailable: "Automatic repair is unavailable. Choose another recovery action.",
  missing_revision: "Supply a revision before continuing.",
  confirmation_required: "Confirm before removing unstarred takes.",
  page_too_large: "Choose a smaller page or a narrower selection.",
};
const security = {
  "content-security-policy": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws: wss:; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store",
};

// API §§1, 12. Read only the first proxy's element. A quoted extension
// value can contain commas or semicolons without starting another field.
function firstForwarded(value: string) {
  const pair = /\s*([^=,;"\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,;"\s]+))\s*([;,]|$)/y;
  const fields: { proto?: string; host?: string } = {};
  for (let match; (match = pair.exec(value));) {
    const key = match[1].toLowerCase();
    if (key === "proto" || key === "host") fields[key] ??= match[2] ?? match[3];
    if (match[4] !== ";") break;
  }
  return fields;
}

function forwardedProtocol(value?: string) {
  const proto = value?.toLowerCase();
  if (proto === "http" || proto === "https") return proto;
}

function forwardedAuthority(protocol: string, host?: string) {
  if (!host || /[/\\@?#\s\x00-\x1f\x7f",;]|:$/.test(host)) return;
  try {
    const parsed = new URL(protocol + "//" + host);
    if (parsed.hostname && !parsed.username && !parsed.password && parsed.pathname === "/" && !parsed.search && !parsed.hash)
      return parsed;
  } catch { /* Ignore a malformed authority and keep the original host. */ }
}

export function effectiveRequestUrl(
  req: Request,
  server?: { requestIP?: (req: Request) => { address: string } | null },
): URL {
  const url = new URL(req.url);
  const peer = server?.requestIP?.(req)?.address;
  if (peer != null && !/^(?:127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3})$/i.test(peer)) return url;

  const forwarded = req.headers.get("forwarded");
  const fields = forwarded ? firstForwarded(forwarded) : {};
  const first = (name: string) => req.headers.get(name)?.split(",", 1)[0].trim();
  const proto = forwardedProtocol(fields.proto) ?? forwardedProtocol(first("x-forwarded-proto"));
  if (proto === "https") url.protocol = "https:";
  const authority = forwardedAuthority(url.protocol, fields.host)
    ?? forwardedAuthority(url.protocol, first("x-forwarded-host"));
  if (authority) {
    url.hostname = authority.hostname;
    url.port = authority.port;
  }

  // A minimal TLS terminator may preserve only Host. Origin can confirm
  // HTTPS for that exact authority, never supply a different host or port.
  const origin = req.headers.get("origin");
  if (url.protocol === "http:" && origin?.startsWith("https://")) {
    const parsed = URL.parse(origin);
    if (parsed?.origin === origin && parsed.protocol === "https:" &&
      (parsed.host === url.host || !parsed.port && url.host === parsed.hostname + ":443")) url.protocol = "https:";
  }
  return url;
}

async function studio(dir: string, url: URL) {
  if (url.pathname === "/" || url.pathname === "/ui") return new Response(null, { status: 302, headers: { location: "/ui/" } });
  const suffix = url.pathname.slice(4).replace(/\/$/, "");
  const path = suffix ? pathParts("/" + suffix) : ["index.html"];
  const root = await realpath(dir).catch(missing);
  let file = await realpath(join(root, ...path)).catch(() => undefined);
  if (!file && !path.at(-1)?.includes(".")) file = await realpath(join(root, "index.html")).catch(missing);
  if (!file || !file.startsWith(root + sep) || !(await stat(file)).isFile()) missing();
  return new Response(Bun.file(file), suffix.endsWith(".webmanifest") ? {headers:{"content-type":"application/manifest+json"}} : {});
}

// CORE §13.1. The worker rechecks the cutover under its migration lock. A warm
// boot never opens the legacy sources, even after the last world was removed.
async function migrateV4(pg: Awaited<ReturnType<typeof localPg>>, supervisor: KernelSupervisor, dataDir: string, upgradeFromV50: boolean) {
  const { sql, connectionUrl } = pg;
  const [state] = upgradeFromV50 ? [{ready:false}] : await sql`SELECT EXISTS (SELECT 1 FROM rpe_v5.rpe_world LIMIT 1)
    OR EXISTS (SELECT 1 FROM rpe_v5.rpe_migration_report WHERE schema_pointer_flipped = true LIMIT 1) AS ready`;
  if (state.ready) return;
  // A 4.1.1 world saved before its first chat can live entirely in world_part.
  const [legacy] = await sql`SELECT to_regclass('public.world') IS NOT NULL AS has_world,
    to_regclass('public.chat') IS NOT NULL AS has_chat,
    to_regclass('public.world_part') IS NOT NULL AS has_part, to_regclass('public.world_file') IS NOT NULL AS has_file`;
  const hasPg = (legacy.has_world && (await sql`SELECT 1 FROM public.world LIMIT 1`).length > 0)
    || (legacy.has_chat && (await sql`SELECT 1 FROM public.chat LIMIT 1`).length > 0)
    || (legacy.has_part && (await sql`SELECT 1 FROM public.world_part LIMIT 1`).length > 0)
    || (legacy.has_file && (await sql`SELECT 1 FROM public.world_file LIMIT 1`).length > 0);
  const sqlitePath = join(dataDir, "rpe.db");
  const source = await stat(sqlitePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (source && !source.isFile()) throw new Error("Expected a regular rpe.db file for the 4.1.1 migration");
  if (!hasPg && !source && !upgradeFromV50) return;
  const lumiverseSqlitePath = await configuredLumiverse(dataDir);
  const sourceKind = hasPg ? source ? "combined" : "pg_v4" : source ? "sqlite_v4" : "pg_v4";
  const base = {connectionUrl,dataDir,upgradeFromV50,sourceKind,...(source && {sqlitePath}),
    ...(lumiverseSqlitePath && {lumiverseSqlitePath})} as const;
  const journal=await readObject(join(dataDir,"app"),"update.json");
  const paired=journal?.schemaPending && journal.stage==="unit-prestart" && journal.preUpgradeBackupId;
  // Finish the archive lease and release its shared lock before acquiring the
  // exclusive migration lock. A terminal worker never dispatches another one.
  const archive=await supervisor.dispatch(runOfflineV4Migration,{...base,backupOnly:true,
    ...(paired && {backupId:paired,backupSha256:journal.backupSha256})});
  if (!archive.summary.backupVerified) throw Error("Pre-upgrade backup verification failed");
  const report = await supervisor.dispatch(runOfflineV4Migration, {...base,
    backupId:archive.summary.backupId,backupSha256:archive.summary.backupSha256,
    blueprintCatalog:JSON.stringify(ALL_FIRST_PARTY_BLUEPRINTS)});
  if (report.status !== "completed" || !report.schemaPointerFlipped) {
    throw new Error("4.1.1 migration to rpe_v5 failed: " + (report.errorMessage ?? "schema cutover incomplete"));
  }
}

export async function createRpeV5Server(options: RpeV5Options) {
  // Leave the recovery copy in place until both the HTTP listener and
  // command socket have bound successfully.
  const runtime = await commandOwner(options, startRuntime);
  const { dataDir } = options;
  try {
    if (runtime.pg.mode === "local" && await Bun.file(join(dataDir,"pg/data/PG_VERSION")).exists()) {
      const info = source ? undefined : await readObject(join(import.meta.dir,"ui/_runtime"),"identity.json");
      const build = info?.state === "verified" && info.id === version && info.identity?.commit?.startsWith(version)
        ? info.identity.version : "4.1.1.4.00";
      await privateWrite(join(dataDir,"pg/schema-state.json"),JSON.stringify({schemaVersion:RPE_SCHEMA_VERSION,build}));
    }
    const app = join(dataDir,"app");
    await rm(join(app,"swapped.json"),{force:true});
    await rm(join(app,"transition.json"),{force:true});
    await rm(join(app,"previous-good"),{recursive:true,force:true});
    return runtime;
  } catch (error) {
    await runtime.close();
    throw error;
  }
}

export function createSupervisor() {
  const entry = (plane:string)=>new URL("./workers/" + plane + "-worker-entry.js",import.meta.url);
  return new KernelSupervisor(source ? {} : {
    actors: { maxActors: 4, idleTtlMs: 60000, heartbeatMs: 5000, maxRssMiB: 512, workerUrl: entry("actor") },
    terminal: { workerUrl: entry("terminal") }, blueprint: { workerUrl: entry("blueprint") },
  });
}

// CONTRACT §§4, 8.2. RPH resolves the root before the worker's host-model
// RPC is ready. Advertise the default and the persisted root if it differs,
// without opening credentials or starting a worker on a catalog read.
async function savedModelList(daemon:RphDaemonHandle,selected:{provider:string;modelId:string},sessionId:string|undefined,ctx:Context) {
  const {sql}=daemon.pg, choices=[selected];
  const session=sessionId && await daemon.catalog.getSession(sessionId);
  if (session && !session.archived) {
    const reader=createSession(await openPostgresStorage(sql,session.id,{ownsPool:false}));
    try {
      const root=(session.conversationId ?? ROOT_CONVERSATION_ID) as ConversationId;
      const prior=(await reader.snapshot(AgentDoc,root,ctx))?.model;
      if (prior && (prior.provider!==selected.provider || prior.modelId!==selected.modelId)) choices.push(prior);
    } finally { await reader.close(BACKGROUND_CONTEXT); }
  }
  const rows=await sql`select id,profile->>'provider' as target,profile->>'label' as label,
    profile->>'api' as api,profile->>'kind' as kind
    from rpe_v5.rpe_connection where id=any(${choices.map(m=>m.provider)}::text[]) limit 2`;
  const models:HostModelInfo[]=[];
  for (const {provider,modelId} of choices) {
    const row=rows.find(r=>r.id===provider);
    if (row) models.push({provider,modelId,targetProvider:row.target,connectionName:row.label,
      api:row.kind==="antigravity_acp" ? "acp" : row.api ?? undefined,
      transport:row.kind==="antigravity_acp" ? "acp" : undefined});
  }
  return models;
}

async function startRuntime(options:RpeV5Options) {
  const { dataDir, services = {} } = options;
  const cfg = options.port === undefined || options.host === undefined ? await readObject(dataDir,"config.json") : undefined;
  const port = options.port ?? (Number.isInteger(cfg?.port) && cfg.port > 0 && cfg.port <= 65535 ? cfg.port : 7891);
  const host = options.host ?? ((typeof cfg?.address === "string" && cfg.address.trim()) || "127.0.0.1");
  const databaseUrl = options.databaseUrl ?? process.env.RPE_DATABASE_URL ?? process.env.RPH_DATABASE_URL ?? process.env.DATABASE_URL;
  const uiDir = options.uiDir ?? resolve(import.meta.dir, source ? "../../../dist/ui" : "ui");
  if (!options.flightLog) configureFlightLog(dataDir);
  const flightLog = options.flightLog ?? defaultFlightLog;
  const log = (e: unknown) => {
    const text = formatChordError(e);
    const message=/401|403|auth|credential/i.test(text)?"The provider could not sign in. Check the connection.":
      /timeout|timed out|gateway/i.test(text)?"The connection timed out. Retry when the provider is available.":
      /worker|disconnect|closed/i.test(text)?"The session disconnected. Reconnect to continue.":
      "The session could not finish the request. Check the runtime log for details.";
    flightLog.error({ area: "runtime", event: "rph.error", message, data:{detail:text} });
    options.log?.(text);
  };
  const secret = await ownerKey(dataDir, options.ownerKey);
  const pg = await localPg(dataDir, databaseUrl, 16);
  let kernel: KernelSupervisor | undefined, rph: RphDaemonHandle | undefined, bridge: Awaited<ReturnType<typeof chordBridge>> | undefined;
  let remote:Awaited<ReturnType<typeof mcp>>|undefined;
  let http: Bun.Server<Viewer> | undefined, closing: Promise<void> | undefined;
  const lifetime=new AbortController();
  const close = (drain=false) => closing ??= (async () => {
    // Recovery can originate on this listener. Keep that request alive for
    // the socket's response while the successor opens on the original port.
    lifetime.abort();
    const stop = http?.stop(!drain);
    if (drain) void stop?.catch(log);
    await remote?.[Symbol.asyncDispose]().catch(log);
    if (rph) { cancelSignIns(rph); await drainTurns(rph); }
    try { await bridge?.close(); } finally {
      try { if (!drain) await stop; } finally {
        try { await kernel?.close(); } finally {
          try { await rph?.close(); } finally { await pg.close(); await flightLog.flush(); }
        }
      }
    }
  })();
  try {
    const upgradeFromV50 = await isV50(pg.sql);
    const supervisor = kernel = createSupervisor();
    if (upgradeFromV50) await migrateV4(pg, supervisor, dataDir, true);
    else {
      const schemaState = await readObject(dataDir, "pg/schema-state.json");
      const [existingV5] = await pg.sql`SELECT to_regclass('rpe_v5.rpe_world') IS NOT NULL AS has_v5,
        to_regclass('rpe_v5.rpe_caseboard_pin_shortcut') IS NOT NULL AS has_v53,
        to_regclass('rpe_v5.rpe_diegetic_artifact') IS NOT NULL AS has_v54 LIMIT 1`;
      const needsPreV54Backup = existingV5?.has_v5 && (!existingV5.has_v53 || !existingV5.has_v54 ||
        (typeof schemaState?.schemaVersion === "number" && schemaState.schemaVersion < RPE_SCHEMA_VERSION));
      if (needsPreV54Backup) {
        const journal = await readObject(join(dataDir, "app"), "update.json");
        const paired = journal?.schemaPending && journal.stage === "unit-prestart" && journal.preUpgradeBackupId;
        const archive = await supervisor.dispatch(runOfflineV4Migration, {
          connectionUrl: pg.connectionUrl, dataDir, upgradeFromV50: false, sourceKind: "pg_v4", backupOnly: true,
          ...(paired && { backupId: paired, backupSha256: journal.backupSha256 }),
        });
        if (!archive.summary.backupVerified) throw new Error("Pre-v54 backup verification failed");
      }
    }
    let migrated = 0;
    const pgvector = await ensureRpeV5Schema(pg.sql, { onSupportingMigration: n => { migrated = n; } });
    await ensureSystemOpsSchema(pg.sql,pg.connectionUrl);
    await ensureGuidanceRevision(pg.sql);
    await syncGrants(pg.sql,dataDir);
    await ensureAcpSchema(pg.sql);
    if (!upgradeFromV50) await migrateV4(pg, supervisor, dataDir, false);
    await migrateV4SystemState(pg.sql, dataDir, { supervisor,connectionUrl:pg.connectionUrl });
    await runV53StartupHygiene(pg.sql,{flightLog});
    const hygiene = await runV54StartupHygiene(pg.sql, migrated);
    flightLog.info({ area:"migration", event:"migration.done", message:"Casting migration complete",
      data:{schemaVersion:RPE_SCHEMA_VERSION,...hygiene} });
    const providers = await createProviders(options.models,{sql:pg.sql,connectionUrl:pg.connectionUrl,
      supervisor,daemon:()=>rph,lifetime:lifetime.signal,log});
    const events={mcp:{changed:(b:string)=>remote?.changed(b)},lifetimeSignal:lifetime.signal,flightLog,notifyBranch:(b:string)=>bridge?.changed(b)};
    const tools = providers.tools = await hostTools(providers,()=>rph!,supervisor,dataDir,events);
    // RPH asks for listModels and defaultModel together on worker start.
    let pending:ReturnType<typeof defaultSavedModel>|undefined;
    const saved=()=>pending ??= defaultSavedModel(pg.sql).finally(()=>{pending=undefined;});
    const daemon = rph = await createRphDaemon({ dataDir,pg,listen:false,onError:log,hostTools:tools,
      hostModels:{
        async defaultModel(ask,ctx) {
          return await providers.hostModels.defaultModel?.(ask,ctx) ?? await saved() ?? null;
        },
        async listModels(ask,ctx) {
          const [models,selected]=await Promise.all([providers.hostModels.listModels!(ask,ctx),providers.model ? undefined : saved()]);
          if (!selected) return models;
          return [...models,...await savedModelList(rph!,selected,ask.sessionId,ctx)];
        },
        async resolve(ask,ctx) {
          // Only the daemon's HostModels facet receives signed-in transport
          // options. A saved connection ID takes precedence over catalog names.
          const {provider,modelId,sessionId}=ask;
          if (!(await pg.sql`select 1 from rpe_v5.rpe_connection where id=${provider} limit 1`).length)
            return providers.hostModels.resolve(ask,ctx);
          const session=await rph!.catalog.getSession(sessionId);
          if (!session || session.archived) return null;
          return resolveConnectionModel({sql:pg.sql,connectionUrl:pg.connectionUrl,supervisor,
            owner:{dataDir,daemon:rph!,kernel:supervisor,providers},params:{},session:sessionId,
            w:session.scope.worldId,b:session.scope.branchId,signal:ctx.abortSignal ? AbortSignal.any([lifetime.signal,ctx.abortSignal]) : lifetime.signal,
            viewer:{authenticated:true,principalKind:"owner",veilPolicy:"open",allowedPostures:["system"]}},
            provider,modelId);
        },
      },hostGuidance:providers.hostGuidance,
      ...!source && { workerMode:"prebuilt",workerBundlePath:resolve(import.meta.dir,"workers/rph-worker.js") } });
    installActionProjection(daemon,tools.projectSeats);
    await daemon.migrateLegacy();
    await provisionBranchSessions(daemon);
    await finalizeCampaignSessions(daemon);
    const chord = bridge = await chordBridge(daemon, log,b=>turnsFor(daemon).activity(b),flightLog);
    const auth = authentication(pg.sql, secret, chord.disconnect, dataDir);
    const inbound=remote=await mcp(daemon,{daemon,kernel:supervisor,providers,dataDir,...events},auth.authenticate);
    type RequestMeta={area:"http";worldId?:string;branchId?:string;turnSeq?:number;data:{path:string;method:string}};
    async function fetch(req: Request, server: Bun.Server<Viewer>,meta:RequestMeta) {
      const url = effectiveRequestUrl(req, server), path = url.pathname, method = req.method;
      if (method === "GET" && (path === "/" || path === "/ui" || path.startsWith("/ui/"))) return studio(uiDir, url);
      const origin = req.headers.get("origin");
      if (origin && origin !== url.origin) denied();
      if (method === "GET" && path === "/api/v1/status") {
        if (url.search) invalid();
        const { mode, status, pgVersion } = pg.status(), ready = !closing && status === "healthy";
        const resources = supervisor.resources();
        // CORE §1.3 prewarms both leaf pools. Only leased slots are active.
        const activeWorkers = Object.keys(daemon.workers.state()).length + (resources["worker-actor"]?.actors.length ?? 0)
          + (resources["worker-terminal"]?.leases.filter(l=>l.active).length ?? 0)
          + (resources["worker-blueprint"].leases?.filter(l=>l.active).length ?? 0);
        return json({ ok: ready, ready, version, storage: { mode, status, pgVersion, pgvector }, supervisor: {
          activeTasks: resources["control-main"].activeTasks, rssMiB: resources["control-main"].rssMiB }, activeWorkers });
      }
      if (path === "/mcp") {
        if (method==="GET") server.timeout(req,0);
        return inbound.handle(url.href === req.url ? req : new Request(url.href, req));
      }
      if (!path.startsWith("/api/v1/")) missing();
      const parts = pathParts(path.slice(7));
      const response = await auth.handle(req, url, parts);
      if (response) return response;
      const ws = path === "/api/v1/rph/chord-ws" && method === "GET";
      const { viewer } = await auth.authenticate(req, ws);
      if (ws || path === "/api/v1/rph/chord" && method === "POST") {
        authorizeRequest(viewer, "play", {}, {});
        if (url.search) invalid();
        if (!ws) return chord.relay(viewer, await readInput(req, url, true));
        const protocols = req.headers.get("sec-websocket-protocol")?.split(",").map(s => s.trim());
        if (protocols && !protocols.includes("rpe.chord")) invalid();
        if (server.upgrade(req, { data: viewer, headers: protocols ? { "sec-websocket-protocol": "rpe.chord" } : {} })) return;
        invalid("Open a WebSocket connection to use this address.");
      }
      if (method === "GET" && path === "/api/v1/runtime/resources") {
        authorizeRequest(viewer, "owner", {}, {},"/runtime/resources",method);
        if (url.search) invalid();
        return json(supervisor.resources());
      }
      const found = lookup(method, parts);
      if (!found) {
        if (viewer.principalKind !== "owner") denied();
        missing();
      }
      const { route, params } = found;
      meta.data.path="/api/v1"+route.path;
      const type=req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      const media=route.path.endsWith("/media"),bundle=route.path==="/worlds/import";
      const upload = method==="POST" && (bundle || media || route.path==="/backups/restore") &&
        (type==="application/octet-stream" || type==="application/gzip" || media && (type==="multipart/form-data" || type?.startsWith("image/")));
      if (upload && url.search) invalid();
      const turn=method==="POST" && /\/(?:turns\/(?:send|:turnSeq\/(?:swipe|revise|continue|recover))|table-turn\/resolve)$/.test(route.path);
      const stopTurn=method==="POST" && (route.path.endsWith("/turns/:turnSeq/abort") || route.path.endsWith("/live/stop"));
      if (upload || bundle || route.path.startsWith("/backups") || turn || stopTurn)
        server.timeout(req,0);
      if (upload || bundle || media) authorizeRequest(viewer,route.access,params,{},route.path,method);
      const input = upload ? {} : await readInput(req,url,false,bundle || media ? 128*1024*1024 : 65536,route.path);
      if (turn && input.async===undefined && req.headers.get("prefer")?.split(",")
        .some(p=>p.trim().split(";")[0].trim().toLowerCase()==="respond-async")) input.async=true;
      // Play requests only the fixed reading preferences without query parameters.
      const reading = method==="GET" && path==="/api/v1/settings/values" && !url.search;
      if (reading) input.keys = ["font","size","leading","ink","dialogueVoice","diegeticCards","mode","portraits","displayStyles","fontSize","lineHeight","measure","dialogueIntensity","theme","speakerColors"]
        .map(name=>"ui.reading."+name).concat(viewer.principalKind==="owner" ? ["ui.composerSnippets","ui.presentationRules"] : []).join(",");
      if (method==="GET" && route.path.includes("/live/")) for (const k of ["revision","byteOffset"])
        if (typeof input[k]==="string" && /^\d+$/.test(input[k])) input[k]=Number(input[k]);
      let routeViewer=viewer;
      if (viewer.principalKind==="owner" && viewer.veilPolicy==="down" && !viewer.seatId &&
          route.path.endsWith("/cast/:actorId/persona") && params.worldId && params.branchId &&
          checkId(params.worldId) && checkId(params.branchId)) {
        const pov=await branchPov({ sql:pg.sql,connectionUrl:pg.connectionUrl,supervisor,runSync:supervisor.runSync.bind(supervisor),
          w:params.worldId,b:branchKey(params.worldId,params.branchId),viewer,params,signal:req.signal }).catch(()=>undefined);
        if (pov?.activePovEntityId && pov.activePovEntityId===params.actorId) routeViewer={...viewer,seatId:pov.activePovEntityId};
      }
      authorizeRequest(routeViewer,reading?"play":route.access,params,input,route.path,method);
      for (const [name, value] of Object.entries(params)) {
        if (name==="seatRole" && value==="Stage Director" && route.path.endsWith("/company/:seatRole/context-preview")) continue;
        if (name === "docPath" ? value.length > 1024 : !checkId(value)) invalid();
        if (name === "turnSeq" && (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))) invalid();
      }
      if (params.worldId) meta.worldId=params.worldId;
      if (params.worldId && params.branchId) meta.branchId=branchKey(params.worldId,params.branchId);
      if (params.turnSeq) meta.turnSeq=Number(params.turnSeq);
      if (method==="POST" && (route.path.endsWith("/growth/:proposalId") ||
        params.kind==="cast_growth" && route.path.endsWith("/resolve"))) {
        const actorId=params.actorId ?? input.actorId;
        if (typeof actorId!=="string" || !checkId(actorId)) invalid();
        const branchId=branchKey(params.worldId,params.branchId);
        const [person]=await roster(pg.sql,{worldId:params.worldId,branchId},[],[actorId]);
        if (!person) missing();
        if (person.human) {
          const [grant]=await pg.sql`SELECT 1 FROM rpe_v5.rpe_seat_grant WHERE world_id=${params.worldId}
            AND branch_id=ANY(${[branchId,params.branchId]}::text[]) AND seat_id=${actorId} AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at>${Date.now()}) LIMIT 1`;
          assertGrowthAuthority(person,viewer.principalKind,viewer.seatId,!!grant);
        }
      }
      const data = await execute(daemon, supervisor, providers, dataDir, services, route, params, routeViewer, input, req.signal, upload ? req : undefined,events);
      if (method==="DELETE" && params.grantId) inbound.revoke(params.grantId);
      const preview=input.dryRun===true || input.testPreview===true ||
        data && typeof data==="object" && "dryRun" in data && data.dryRun===true ||
        method==="POST" && /\/(?:skip-preview|waking-context-preview|context-preview|sensory-preview|preview-delivery|strike-preview|preflight)$/.test(route.path);
      if (!preview && (route.path.endsWith("/config") || route.path.endsWith("/evolve-commit")))
        inbound.changed(branchKey(params.worldId,params.branchId ?? String(input.branchId ?? "main")));
      if (!preview && method !== "GET" && params.branchId && !turn && !stopTurn) chord.changed(branchKey(params.worldId, params.branchId));
      if (method === "DELETE" && (parts.length === 2 || parts.length === 4 && parts[2] === "branches")) chord.disconnect(params);
      return data instanceof Response ? data : json(projectSystem(viewer,route.path,data));
    }
    const listener = http = Bun.serve<Viewer>({
      hostname: host, port, websocket: chord.websocket, maxRequestBodySize: Number.MAX_SAFE_INTEGER,
      async fetch(req, server) {
        const path=new URL(req.url).pathname,method=req.method,start=Date.now();
        const api=path.startsWith("/api/v1/");
        // Route templates omit invite tokens, document paths and other user input.
        const meta:RequestMeta={area:"http",data:{method,path:api ? "/api/v1/*":"other"}};
        const disconnect=()=>{
          const active=meta.branchId && turnsFor(daemon).active.get(meta.branchId);
          flightLog.log(method==="GET" || method==="HEAD" ? "debug" : "warn",{
            ...meta,event:"http.client_disconnect",message:"The client disconnected.",
            ...active && {turnSeq:active.turnSeq,takeId:active.takeId},durationMs:Date.now()-start});
        };
        if (api) {
          if (req.signal.aborted) disconnect();
          else req.signal.addEventListener("abort",disconnect,{once:true,passive:true});
        }
        const result = await fetch(req, server,meta).catch(e => {
          if (req.signal.aborted) return new Response(null,{status:499});
          if (Object.hasOwn(turnMessages,e?.code)) {
            const code=e.code as keyof typeof turnMessages;
            const details=e.artifactId ? {...e.details,artifactId:e.artifactId,turnSeq:e.turnSeq} : e.details;
            return failure(new ApiFault(code,turnMessages[code],details),log);
          }
          if (e instanceof LiveFault ||
            ["target_changed","already_answered","already_delivered","movement_not_ready","workflow_obligation_pending",
              "turn_lead_stop_confirm_required","promise_epoch_conflict","promise_state_conflict"].includes(e?.code))
            return Response.json({error:{code:e.code,message:e instanceof LiveFault ? e.message :
              "Review the current turn before continuing.",details:e.details}},{status:e.status ?? 409});
          return failure(e, log);
        })
          .finally(()=>req.signal.removeEventListener("abort",disconnect));
        if (api && method!=="GET" && method!=="HEAD" && result && result.status>=400)
          flightLog.log(result.status>=500 ? "error":"warn",{...meta,event:"http.fault",
            message:"Request failed.",status:result.status,durationMs:Date.now()-start});
        if (result) for (const [name, value] of Object.entries(security)) {
          if (name !== "cache-control" || !result.headers.has(name)) result.headers.set(name, value);
        }
        return result;
      },
      error: error => failure(error, log),
    });
    const url = listener.url.origin;
    return { url, port: listener.port!, host, pg, daemon, supervisor, close, [Symbol.asyncDispose]: close };
  } catch (error) {
    await close();
    throw error;
  }
}
