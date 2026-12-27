// API §§1.3–1.4, 12.3 and CORE §12. One authentication boundary for HTTP, both Chord roads and MCP.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compile, num, obj, opt, str } from "@earendil-works/pi-schema";
import type { Sql } from "postgres";
import { ApiFault, branch, branchKey, checkId, denied, empty, id, invalid, json, key, label, locked,
  match, missing, one, readInput, required, shortId, wire, world, type Access, type Params, type Viewer } from "../server/wire";

const random = () => randomBytes(32).toString("base64url");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const equals = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sid = "rpe_sid";
const hour = 3600000;
const bootstrap: Viewer = { authenticated: true, principalKind: "owner",
  allowedPostures: ["play", "table", "showrun", "workshop", "system"], veilPolicy: "open" };

export async function ownerKey(dataDir: string, initial?: string) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "owner-key.txt");
  if (initial !== undefined && (!initial.trim() || initial.trim() !== initial || /\s/.test(initial))) invalid();
  if (!await Bun.file(file).exists()) {
    const temp = file + "." + key();
    await writeFile(temp, initial ?? random(), { flag: "wx", mode: 0o600 });
    try { await link(temp, file); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally { await unlink(temp); }
  }
  await chmod(file, 0o600);
  const value = (await readFile(file, "utf8")).trim();
  if (!value || (initial && !equals(hash(value), hash(initial)))) throw new Error("Check the owner key for this data folder.");
  return value;
}

const appSetting=(key:string)=>/^(ui\.|accessibility\.|general\.|retention\.|turn\.(pacing|autoMendOnFault|settlementPolicy)$)/.test(key);
export const createdUnderVeil=(viewer:Viewer)=>viewer.veilPolicy==="open"?"showrunner":"down";
export const appLogAreas=["runtime","migration","update","http","chord"] as const;
function appControl(path:string,method:string,input:Record<string,unknown>) {
  if (path==="/runtime/logs") {
    if (input.turnSeq!=null || input.jobId!=null || input.worldId!=null ||
      input.area!=null && String(input.area).toLowerCase().split(",").some(area=>!appLogAreas.some(a=>a===area))) locked();
    return method==="GET";
  }
  if (/^\/settings(?:\/values)?$/.test(path)) {
    const keys=[...String(input.key ?? input.keys ?? "").split(",").filter(Boolean),
      ...Object.keys(input.values ?? {}),...Array.isArray(input.resetToDefault)?input.resetToDefault:[]];
    if (keys.some(k=>!appSetting(k))) locked();
    return method==="GET" || method==="PUT" && path==="/settings/values";
  }
  if (path==="/runtime/resources" || path==="/status" || path==="/upgrade/report" ||
    path==="/usage" && input.groupBy!=="seat" && !input.seatRole) return method==="GET";
  if (/^\/(runtime\/(update|restart)|backups|storage|integrations\/pending-requests)(\/|$)/.test(path))
    return method==="GET" || method==="POST";
  if (path.startsWith("/connections/refused-requests")) locked();
  return /^\/connections(?:\/|$)/.test(path) && !/^\/connections\/(web|tts)\//.test(path);
}
export function projectSystem(viewer:Viewer,path:string,data:unknown):unknown {
  if (!data || typeof data!=="object" || data instanceof Response) return data;
  const result=data as Record<string,unknown>;
  if (path.startsWith("/assistant/threads")) {
    const stamp=(row:unknown)=>{
      const scope=(row as Record<string,unknown>).spoilerScope;
      if (scope!==undefined && scope!==viewer.veilPolicy) denied();
      return {...row as object,createdUnderVeil:createdUnderVeil(viewer)};
    };
    return Array.isArray(result.items)?{...result,items:result.items.map(stamp)}:stamp(data);
  }
  if (viewer.veilPolicy==="open") return data;
  if (path==="/settings" && Array.isArray(result.items))
    return {...result,items:result.items.filter(row=>appSetting(row.key))};
  if (path.startsWith("/connections")) {
    const clean=(value:unknown):unknown=>Array.isArray(value)?value.map(clean):value && typeof value==="object"?
      Object.fromEntries(Object.entries(value).filter(([key])=>key==="maxConcurrentAcpPrompts" || !/(role|binding|seat|prompt|refusedRequest)/i.test(key))
        .map(([key,v])=>[key,clean(v)])):value;
    return clean(result);
  }
  if (path.startsWith("/integrations/pending-requests")) {
    if (Array.isArray(result.results))
      return { approvedCount: result.approvedCount, conflictCount: result.conflictCount,
        results: result.results.map(({requestId,status,receiptId,headSeq,message})=>
          ({requestId,status,receiptId,headSeq,message})) };
    const safe=(q:Record<string,unknown>)=>({requestId:q.requestId,status:q.status,createdAt:q.createdAt,
      sourceProtocol:q.sourceProtocol,actionName:"External request"});
    return Array.isArray(result.items)?{items:result.items.map(safe),nextCursor:result.nextCursor}:safe(result);
  }
  return data;
}

export function authorizeRequest(viewer: Viewer, access: Access, params: Params, input: Record<string, unknown>,path="",method="") {
  const player = viewer.principalKind === "seat_player";
  if (viewer.principalKind === "hud_companion" && access !== "hud" && access !== "session") denied();
  if (player && (access === "simulate" || access === "owner" || access === "hud" || access === "open")) denied();
  for (const field of ["worldId", "branchId"] as const) {
    if (viewer[field] && [params[field], input[field]].some(v => v !== undefined && v !== viewer[field])) denied();
  }
  if (path.startsWith("/assistant/threads")) {
    assistantScope(viewer,input);
    delete input.createdUnderVeil;
  }
  if (viewer.veilPolicy==="down" && viewer.principalKind==="owner") {
    if (path.endsWith("/firing-log") || path.endsWith("/simulate-activation") || path.startsWith("/jobs") ||
      path==="/usage" && (input.groupBy==="seat" || input.seatRole)) locked();
    if (viewer.authenticated && appControl(path,method,input)) return;
  }
  if (access === "owner_any_veil") {
    if (!viewer.authenticated || viewer.principalKind !== "owner") denied();
    return;
  }
  if (viewer.veilPolicy === "open") return;
  const refuse = () => player ? denied() : locked();
  if (access === "owner" || access === "open") refuse();
  if (access === "mind" && params.actorId !== viewer.seatId) refuse();
  if (access === "desk" && params.actorId !== viewer.seatId) {
    throw new ApiFault("membrane_forbidden", "Only this character can open their private desk.");
  }
  if (input.lens === "omniscient" || input.branchScope === "all" ||
    input.lens === "character" && (!viewer.seatId || input.characterSeatId !== viewer.seatId) ||
    input.characterSeatId && input.characterSeatId !== viewer.seatId ||
    input.viewerSeatId && input.viewerSeatId !== viewer.seatId ||
    Array.isArray(input.layers) && input.layers.some(v => v !== 2 && v !== 3) ||
    Array.isArray(input.audiences) && input.audiences.some(a => a !== "spoiler_safe" &&
      (!viewer.seatId || a !== "character:" + viewer.seatId))) refuse();
}

// API §§1.4, 11. A thread URL has no branch parameters. Bind its address
// from the authenticated grant even for an unfiltered library or a direct link.
export function assistantScope(viewer:Viewer, input:Record<string,unknown>) {
  const {principalKind,seatId,worldId,branchId,veilPolicy:spoilerScope}=viewer;
  if (principalKind==="hud_companion" || !viewer.authenticated) denied();
  if (input.createdUnderVeil!==undefined && input.createdUnderVeil!==createdUnderVeil(viewer)) denied();
  if (input.seatId!==undefined && input.seatId!==seatId ||
      input.viewerSeatId!==undefined && input.viewerSeatId!==seatId ||
      input.spoilerScope!==undefined && input.spoilerScope!==spoilerScope) denied();
  if (principalKind==="seat_player") {
    if (spoilerScope!=="down" || !worldId || !branchId || !seatId ||
        input.scope!==undefined && input.scope!=="story" ||
        input.worldId!==undefined && input.worldId!==worldId ||
        input.branchId!==undefined && input.branchId!==branchId) denied();
    return {scope:"story" as const,worldId,branchId};
  }
}

const signin = compile(obj({ ownerKey: opt(str()), key: opt(str()), deviceLabel: opt(label) }));
const invite = compile(obj({ seatId: id, label, expiresInHours: opt(num({ exclusiveMinimum: 0, maximum: 24 * 3650 })) }));
const pair = compile(obj({ worldId: opt(str()), branchId: opt(str()), seatId: opt(id), registrationSecret: opt(str()) }));
const none = compile(empty);
const device = compile(obj({ deviceLabel: opt(label) }));

export function authentication(sql: Sql, secret: string, disconnect: (scope: Partial<Viewer>) => void, dataDir:string) {
  async function accepts(key:string) {
    const candidate = hash(key);
    const primary = (await readFile(join(dataDir,"owner-key.txt"),"utf8")).trim();
    if (primary && equals(candidate,hash(primary))) return true;
    const extra = await readFile(join(dataDir,"owner-keys.json"),"utf8").catch((e:NodeJS.ErrnoException)=>{
      if (e.code !== "ENOENT") throw e;
    });
    if (!extra) return false;
    const {version,keys} = JSON.parse(extra);
    return version === 1 && Array.isArray(keys) && keys.some(k=>typeof k?.sha256==="string" &&
      k.id===k.sha256.slice(0,16) && /^[a-f0-9]{64}$/.test(k.sha256) && equals(candidate,k.sha256));
  }
  const csrf = (token: string) => createHmac("sha256", secret).update(token).digest("base64url");
  const cookie = (url: URL, token: string, age: number) =>
    `${sid}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(age / 1000)}${url.protocol === "https:" ? "; Secure" : ""}`;

  async function issue(url: URL, kind: Viewer["principalKind"], name: string,
    scope?: { world_id: string; branch_id: string; seat_id?: string; grant_id?: string; expires_at?: string }) {
    const now = Date.now(), token = random(), sessionId = key(), csrfToken = csrf(token);
    const expiresAt = Math.min(now + (kind === "hud_companion" ? hour / 4 : 30 * 24 * hour), Number(scope?.expires_at ?? Infinity));
    await sql`insert into rpe_v5.rpe_auth_session
      (session_id,token_sha256,csrf_sha256,principal_kind,grant_id,world_id,branch_id,seat_id,device_label,created_at,last_seen_at,expires_at)
      values (${sessionId},${hash(token)},${hash(csrfToken)},${kind},${scope?.grant_id ?? null},${scope?.world_id ?? null},
        ${scope?.branch_id ?? null},${scope?.seat_id ?? null},${name},${now},${now},${expiresAt})`;
    const fields = { authenticated: true, sessionId, principalKind: kind, expiresAt, worldId: scope?.world_id,
      branchId: scope && shortId(scope.branch_id), seatId: scope?.seat_id };
    if (kind === "hud_companion") return json({ ...fields, token });
    return json({ ...fields, csrfToken }, { "set-cookie": cookie(url, token, expiresAt - now), "x-rpe-csrf": csrfToken });
  }

  async function authenticate(req: Request, ws = false) {
    const h = req.headers, auth = h.get("authorization");
    const protocol = ws && h.get("sec-websocket-protocol")?.split(",").map(s => s.trim()).find(s => s.startsWith("rpe.token."));
    const bearer = auth?.match(/^Bearer (\S+)$/i)?.[1] ?? (protocol ? protocol.slice(10) : undefined);
    if (auth && !bearer) required();
    const token = bearer ?? h.get("cookie")?.match(/(?:^|;\s*)rpe_sid=([^;]+)/)?.[1];
    if (!token) required();
    const offers = ws ? h.get("sec-websocket-protocol")?.split(",").map(v=>v.trim()) : undefined;
    const seat = offers?.find(v=>v.startsWith("rpe.seat."));
    const step = h.get("x-rpe-step-into-seat") ?? (seat ? Buffer.from(seat.slice(9),"base64url").toString() : null);
    const veil = h.get("x-rpe-veil") ?? (offers?.includes("rpe.down") ? "down" : null);
    if (step !== null && !checkId(step) || veil !== null && veil !== "down" && veil !== "open") invalid();
    const owner: Viewer = { ...bootstrap, veilPolicy: step || veil === "down" ? "down" : "open",
      ...(step && { seatId: step }) };
    if (bearer && await accepts(bearer)) return { viewer: owner };
    const now = Date.now();
    const [r] = await sql`select s.session_id,s.csrf_sha256,s.principal_kind,s.expires_at,s.grant_id,s.world_id,s.branch_id,s.seat_id,
      s.last_seen_at,g.expires_at as grant_expiry from rpe_v5.rpe_auth_session s
      left join rpe_v5.rpe_seat_grant g using(grant_id)
      where s.token_sha256=${hash(token)} and s.revoked_at is null and s.expires_at>${now}
      and (s.principal_kind<>'seat_player' or (g.revoked_at is null and (g.expires_at is null or g.expires_at>${now})
      and g.allowed_posture='table_player' and (g.world_id,g.branch_id,g.seat_id)=(s.world_id,s.branch_id,s.seat_id))) limit 1`;
    if (!r) required();
    if (r.principal_kind !== "owner" && (veil === "open" || (step && step !== r.seat_id))) denied();
    if (!bearer && req.method !== "GET" &&
      !equals(hash(h.get("x-rpe-csrf") ?? h.get("x-csrf-token") ?? ""), r.csrf_sha256)) denied();
    if (now - Number(r.last_seen_at) > 60000)
      await sql`update rpe_v5.rpe_auth_session set last_seen_at=${now} where session_id=${r.session_id} and last_seen_at<${now - 60000}`;
    const viewer: Viewer = { ...(r.principal_kind === "owner" ? owner : {
      authenticated: true, principalKind: r.principal_kind, veilPolicy: "down", seatId: r.seat_id ?? undefined,
      allowedPostures: [r.principal_kind === "seat_player" ? "table_player" : "hud"], worldId: r.world_id,
      branchId: shortId(r.branch_id), grantId: r.grant_id ?? undefined,
    }), sessionId: r.session_id, expiresAt: Math.min(Number(r.expires_at), Number(r.grant_expiry ?? Infinity)) };
    return { viewer, csrfToken: bearer ? undefined : csrf(token) };
  }

  async function handle(req: Request, url: URL, parts: string[]) {
    const path = "/" + parts.join("/"), method = req.method;
    const join = match("/auth/join/:token", parts), revoke = match("/auth/sessions/:sessionId", parts);
    const mint = match(branch + "/invites", parts), drop = match(world + "/invites/:grantId", parts);
    if (!mint && !drop && !join && !revoke && !["/auth/signin","/auth/signout","/auth/session","/auth/sessions","/hud/pair"].includes(path)) return;
    const input = await readInput(req, url);
    if (path === "/auth/signin" && method === "POST") {
      if (!signin.check(input) || (input.key && input.ownerKey)) invalid();
      const value = input.key ?? input.ownerKey ?? req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
      if (!value || !await accepts(value)) required();
      return issue(url, "owner", input.deviceLabel ?? "Browser");
    }
    if (join && method === "GET") {
      if (!none.check(input)) invalid();
      const [row] = await sql`select w.title,b.label as branch_label,g.label,
        coalesce(p.human_handle,p.canonical_name,g.label) as seat_name
        from rpe_v5.rpe_seat_grant g join rpe_v5.rpe_world w using(world_id)
        join rpe_v5.rpe_branch b using(world_id,branch_id)
        left join rpe_v5.rpe_kernel_head_ptr p on p.branch_id=g.branch_id and p.reality_id=b.active_reality_id
          and p.entity_id=g.seat_id and not p.deleted
        where g.token_sha256=${hash(join.token)} and g.revoked_at is null and g.allowed_posture='table_player'
          and (g.expires_at is null or g.expires_at>${Date.now()}) and b.disposition='live' and not w.archived limit 1`;
      if (!row) missing();
      return json({worldTitle:row.title,branchLabel:row.branch_label,seatName:row.seat_name,label:row.label});
    }
    if (join && method === "POST") {
      if (!device.check(input)) invalid();
      const [grant] = await sql`select world_id,branch_id,seat_id,grant_id,expires_at,label from rpe_v5.rpe_seat_grant
        where token_sha256=${hash(join.token)} and revoked_at is null and allowed_posture='table_player'
        and (expires_at is null or expires_at>${Date.now()}) limit 1`;
      if (!grant) required();
      return issue(url, "seat_player", input.deviceLabel ?? grant.label,
        { world_id: grant.world_id, branch_id: grant.branch_id, seat_id: grant.seat_id, grant_id: grant.grant_id, expires_at: grant.expires_at });
    }
    if (path === "/hud/pair" && method === "POST") {
      if (!pair.check(input)) invalid();
      if (input.registrationSecret !== undefined) {
        if (!await accepts(input.registrationSecret)) required();
      } else authorizeRequest((await authenticate(req)).viewer, "owner", {}, input);
      const {worldId,branchId} = input;
      if (!worldId && !branchId && input.registrationSecret) {
        const live = one(await sql<{world_id:string;branch_id:string}[]>`select world_id,branch_id from rpe_v5.rpe_branch
          where disposition='live' order by updated_at desc,branch_id asc limit 1`);
        return issue(url, "hud_companion", "Companion", { ...live, seat_id: input.seatId });
      }
      if (!checkId(worldId) || !checkId(branchId)) invalid();
      const b = branchKey(worldId, branchId);
      one(await sql`select 1 from rpe_v5.rpe_branch where world_id=${worldId} and branch_id=${b} and disposition='live'`);
      return issue(url, "hud_companion", "Companion", { world_id: worldId, branch_id: b, seat_id: input.seatId });
    }
    const { viewer, csrfToken } = await authenticate(req);
    if (!mint && !none.check(input)) invalid();
    if (path === "/auth/session" && method === "GET") return json({ ...viewer, csrfToken });
    if (path === "/auth/signout" && method === "POST") {
      if (!viewer.sessionId) required();
      await sql`update rpe_v5.rpe_auth_session set revoked_at=${Date.now()} where session_id=${viewer.sessionId}`;
      disconnect({ sessionId: viewer.sessionId });
      return json({ authenticated: false }, { "set-cookie": cookie(url, "", 0) });
    }
    const sessions=path==="/auth/sessions" && method==="GET" || !!revoke && method==="DELETE";
    authorizeRequest(viewer, sessions ? "owner_any_veil" : "owner", {}, input);
    const ownerOnly=viewer.veilPolicy==="down";
    if (path === "/auth/sessions" && method === "GET") {
      return json((await sql`select s.session_id,s.principal_kind,s.device_label,s.created_at,s.last_seen_at,s.expires_at
        ${ownerOnly ? sql`` : sql`,s.world_id,s.branch_id,s.seat_id`}
        from rpe_v5.rpe_auth_session s left join rpe_v5.rpe_seat_grant g using(grant_id)
        where s.revoked_at is null and s.expires_at>${Date.now()} and g.revoked_at is null and (g.expires_at is null or g.expires_at>${Date.now()})
          ${ownerOnly ? sql`and s.principal_kind='owner'` : sql``}
        order by s.last_seen_at desc,s.session_id limit 200`).map(wire));
    }
    if (revoke && method === "DELETE") {
      one(await sql`update rpe_v5.rpe_auth_session set revoked_at=${Date.now()} where session_id=${revoke.sessionId}
        ${ownerOnly ? sql`and principal_kind='owner'` : sql``}
        and revoked_at is null returning session_id`);
      disconnect({ sessionId: revoke.sessionId });
      return json({ revoked: revoke.sessionId });
    }
    if (mint && method === "POST") {
      if (!invite.check(input)) invalid();
      const token = random(), grantId = key(), now = Date.now();
      one(await sql`insert into rpe_v5.rpe_seat_grant (grant_id,token_sha256,world_id,branch_id,seat_id,label,expires_at,created_at)
        select ${grantId},${hash(token)},world_id,branch_id,${input.seatId},${input.label},
          ${input.expiresInHours ? now + Math.ceil(input.expiresInHours * hour) : null},${now}
        from rpe_v5.rpe_branch where world_id=${mint.worldId} and branch_id=${branchKey(mint.worldId,mint.branchId)}
          and disposition='live' returning grant_id`);
      return json({ grantId, joinUrl: "#/join/" + token, token });
    }
    if (drop && method === "DELETE") {
      const now = Date.now();
      await sql.begin(async tx => {
        one(await tx`update rpe_v5.rpe_seat_grant set revoked_at=${now} where world_id=${drop.worldId}
          and grant_id=${drop.grantId} and revoked_at is null returning grant_id`);
        await tx`update rpe_v5.rpe_auth_session set revoked_at=${now} where grant_id=${drop.grantId} and revoked_at is null`;
      });
      disconnect({ grantId: drop.grantId });
      return json({ revoked: drop.grantId });
    }
    missing();
  }
  return { authenticate, handle };
}
