// API §12.4, CORE §§1 and 13. Local administrator records have one
// writer per data directory. A diagnostic never bootstraps a missing schema.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createPostgresPool, ensurePostgresConnection } from "rp-harness";
import type { Sql } from "postgres";
import { RPE_SCHEMA_VERSION, RPE_V5_CORE_TABLES } from "../../kernel/ddl";
import { isV50 } from "../../kernel/migrate/legacy-compiler/backup";
import { restartCommand } from "../../kernel/update/restart";
import { TrackedTimerRegistry } from "../../supervisor";
import { ownerKey } from "../auth";
import { createRpeV5Server, type RpeV5Options } from "../server";

interface Grant { configFingerprint?: string; capability: string; fingerprint: string; grantedAt: number; label: string }
interface OwnerRecord { id: string; sha256: string; createdAt: number }
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export async function privateWrite(path: string, data: string) {
  const temp = path + "." + crypto.randomUUID();
  await writeFile(temp, data, { mode: 0o600, flag: "wx" });
  try { await rename(temp, path); }
  finally { await unlink(temp).catch(e => { if (e.code !== "ENOENT") throw e; }); }
}

export async function exclusive<T>(dir: string, fn: () => Promise<T>) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, ".admin.lock");
  await writeFile(lock, String(process.pid), { mode: 0o600, flag: "wx" });
  try { return await fn(); } finally { await unlink(lock); }
}

// Reserve the gap between starting the daemon and PostgreSQL publishing its
// pid file. A concurrent offline operation must never take over that cluster.
export function startServer(options: RpeV5Options) {
  return exclusive(options.dataDir, async () => {
    if (await runningDatabase(options.dataDir))
      throw Error("Connect to the running server for this data folder.");
    return createRpeV5Server(options);
  });
}

export async function readOptional(path: string) {
  try { return await readFile(path, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}
export async function readObject(dir: string, name: string) {
  const text = await readOptional(join(dir, name));
  if (text === undefined) return;
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch { /* Report the file name without including its contents. */ }
  throw Error("Check the JSON object in " + name + ".");
}
export async function keys(dir: string): Promise<OwnerRecord[]> {
  const file = await readObject(dir, "owner-keys.json");
  if (!file) return [];
  if (file.version !== 1 || !Array.isArray(file.keys) || !file.keys.every((k: OwnerRecord) =>
    /^[a-f0-9]{64}$/.test(k?.sha256) && k.id === k.sha256.slice(0,16) && Number.isSafeInteger(k.createdAt)))
    throw Error("Check owner-keys.json.");
  return file.keys;
}
async function grants(dir: string): Promise<Grant[]> {
  const file = await readObject(dir, "consents.json");
  if (!file) return [];
  if (file.version !== 1 || !Array.isArray(file.grants) || !file.grants.every((g: Grant) =>
    typeof g?.capability === "string" && typeof g.fingerprint === "string" &&
    typeof g.label === "string" && Number.isSafeInteger(g.grantedAt))) throw Error("Check consents.json.");
  return file.grants;
}

export function changeKeys(dir: string, action?: string, id?: string) {
  return exclusive(dir, async () => {
    const primary = await ownerKey(dir);
    if (!action) return primary;
    const all = await keys(dir);
    const first = hash(primary).slice(0,16);
    if (action === "list") return [{ id: first, bootstrap: true }, ...all.map(({id,createdAt}) => ({id,createdAt}))];
    const path = join(dir, "owner-keys.json");
    const save = (keys: OwnerRecord[]) => privateWrite(path, JSON.stringify({ version: 1, keys }));
    const fresh = randomBytes(32).toString("base64url");
    const sha256 = hash(fresh);
    const next = { id: sha256.slice(0,16), sha256, createdAt: Date.now() };
    if (action === "create") {
      await save([...all, next]);
      return { id: next.id, key: fresh };
    }
    if (first === id) {
      await privateWrite(join(dir, "owner-key.txt"), fresh);
      return { revoked: id, bootstrap: next.id };
    }
    if (!all.some(k => k.id === id)) throw Error("Unknown owner key.");
    await save(all.filter(k => k.id !== id));
    return { revoked: id };
  });
}
export function consent(dir: string, action: string, capability?: string, fingerprint = "") {
  return exclusive(dir, async () => {
    const current = await grants(dir);
    if (!capability) return { version: 1, grants: current };
    const restart=capability==="restart-command";
    if (restart && action==="allow") {
      const command=await restartCommand(dir);
      if (!command) throw Error("Set update.restartCommand in config.json before allowing it.");
      fingerprint=command.configFingerprint;
    }
    const next = current.filter(g => g.capability !== capability ||
      (!restart && action === "allow" && g.fingerprint !== fingerprint));
    if (action === "allow") next.push({ capability, fingerprint, ...restart && {configFingerprint:fingerprint}, grantedAt: Date.now(), label: capability });
    const value = { version: 1, grants: next };
    await privateWrite(join(dir, "consents.json"), JSON.stringify(value));
    return value;
  });
}

export async function localPg(dataDir: string, databaseUrl = "", maxConnections = 2) {
  const platform = (process.arch === "arm64" ? "aarch64" : "x86_64") +
    (process.platform === "darwin" ? "-apple-darwin" : "-unknown-linux-gnu");
  const pgBinDir = process.env.RPE_PG_BIN || process.env.RPH_PG_BIN || undefined;
  // CORE §15.6.1. Only an operator-selected installation bypasses portable
  // companion provisioning. Prefer an existing installation-local cache.
  const local = join(dataDir, "pg-bin"), shared = join(homedir(), ".local/share/rpe/pg-bin");
  const binary = join("17.12.0-" + platform, "bin", "postgres");
  const pgCacheDir = !pgBinDir && local !== shared && !await Bun.file(join(local,binary)).exists() &&
    await Bun.file(join(shared,binary)).exists() ? shared : local;
  const options = { dataDir, databaseUrl, pgBinDir, pgCacheDir, maxConnections };
  // The 4.1.1 installation owns "rpe". Earlier standalone v5 installations
  // used the harness default "rph". Never bootstrap over a populated sibling.
  const existing = !databaseUrl && await Bun.file(join(dataDir,"pg/data/PG_VERSION")).exists();
  const pg = await ensurePostgresConnection({ ...options, databaseName: "rpe" });
  if (!existing) return pg;
  try {
    const [other] = await pg.sql`select 1 from pg_database where datname='rph'
      and to_regnamespace('rpe_v5') is null and to_regclass('public.migration') is null
      and to_regclass('public.world') is null and to_regclass('public.chat') is null
      and to_regclass('public.page_token') is null limit 1`;
    if (!other) return pg;
  } catch (e) { await pg.close(); throw e; }
  await pg.close();
  return ensurePostgresConnection({ ...options, databaseName: "rph" });
}

export async function pendingSchema(dataDir: string) {
  const state = await readObject(dataDir,"pg/schema-state.json");
  return typeof state?.schemaVersion === "number" && state.schemaVersion < RPE_SCHEMA_VERSION;
}
function awaiting(v50: boolean, version?: string) {
  const status = v50 ? "Awaiting Legacy Compiler schema upgrade" : "Awaiting 4.1.1 -> rpe_v5 boot migration";
  return {schema:"rpe_v5",version,status,missing:[],needsMigration:true,ok:true};
}
export async function databaseCheck(dataDir: string, databaseUrl?: string, migration = false) {
  if (!databaseUrl && !await Bun.file(join(dataDir,"pg/data/PG_VERSION")).exists()) {
    if (await pendingSchema(dataDir)) return awaiting(true);
    if (await Bun.file(join(dataDir,"rpe.db")).exists()) return awaiting(false);
    return { schema: "rpe_v5", status: "Awaiting first boot", needsMigration:false, ok: true };
  }
  if (databaseUrl) return inspect(dataDir,databaseUrl,migration);
  return exclusive(dataDir, () => inspect(dataDir,undefined,migration));
}

// Match the harness's two local transports. A listener still owns the cluster
// even when PostgreSQL is refusing queries during startup or shutdown.
function databaseEndpoint(url: URL) {
  const host = url.searchParams.get("host"), port = Number(url.port || 5432);
  return host?.startsWith("/") ? { path: join(host, ".s.PGSQL." + port) }
    : { host: url.hostname.replace(/^\[|\]$/g, ""), port };
}
async function listening(endpoint: ReturnType<typeof databaseEndpoint>) {
  const socket = connect(endpoint);
  using timers = new TrackedTimerRegistry();
  try {
    return await new Promise<boolean>((resolve, reject) => {
      timers.scheduleTimeout(() => resolve(false), 1200);
      socket.once("connect", () => resolve(true));
      socket.once("error", (error: NodeJS.ErrnoException) => {
        if (["ECONNREFUSED", "ENOENT", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH"].includes(error.code ?? "")) resolve(false);
        else reject(error);
      });
    });
  } finally { socket.destroy(); }
}

export async function runningDatabase(dataDir: string) {
  const path = join(dataDir,"pg/data/postmaster.pid");
  const pid = await readOptional(path);
  if (!pid) return;
  const [processId,,,port,socket] = pid.split(/\r?\n/);
  if (!Number.isSafeInteger(+processId) || +processId < 1) throw Error("Check postmaster.pid.");
  let gone = false;
  try { process.kill(+processId, 0); }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ESRCH") gone = true;
    else if (code !== "EPERM") throw e;
  }
  const connection = await readObject(dataDir,"pg/connection.json");
  const saved = connection?.connectionUrl;
  const endpoint = saved ? databaseEndpoint(new URL(saved)) : undefined;
  if (endpoint && await listening(endpoint)) return String(saved);
  // A new postmaster may already have published a different endpoint before
  // connection.json was refreshed. Check its own address before cleanup.
  const url = Number.isInteger(+port) && +port > 0 && +port <= 65535
    ? new URL("postgres://rph@127.0.0.1:" + port + "/postgres") : undefined;
  if (url && socket?.startsWith("/")) url.searchParams.set("host",socket.trim());
  if (!url && !saved && !gone) throw Error("Wait until PostgreSQL is ready.");
  const fallback = url && databaseEndpoint(url);
  const same = fallback && endpoint && fallback.path === endpoint.path &&
    fallback.host === endpoint.host && fallback.port === endpoint.port;
  if (!url || !fallback || same || !await listening(fallback)) {
    // All callers hold the local admin lease. Don't unlink a new owner's
    // records if either file changed while we were probing a recycled PID.
    if (await readOptional(path) !== pid || (await readObject(dataDir,"pg/connection.json"))?.connectionUrl !== saved)
      throw Error("Wait until PostgreSQL is ready.");
    if (connection) await unlink(join(dataDir,"pg/connection.json"));
    await unlink(path);
    return;
  }
  const admin = createPostgresPool(url.href,{max:1});
  try {
    const [db] = await admin`select datname from pg_database where datname in ('rpe','rph') order by datname limit 1`;
    if (!db) throw Error("Wait until PostgreSQL is ready.");
    url.pathname = "/" + db.datname;
    return url.href;
  } finally { await admin.end(); }
}

async function inspect(dataDir: string, databaseUrl: string | undefined, migration: boolean) {
  const url = databaseUrl || await runningDatabase(dataDir);
  // Attaching to a live installation must neither take ownership nor run
  // the harness's optional CREATE EXTENSION probe in the source database.
  if (url) {
    const sql = createPostgresPool(url,{max:1});
    try {
      const [row] = await sql`show server_version`;
      return await inspectSchema(sql,row.server_version,dataDir,migration);
    } finally { await sql.end(); }
  }
  const pg = await localPg(dataDir);
  try { return await inspectSchema(pg.sql,pg.pgVersion,dataDir,migration); }
  finally { await pg.close(); }
}

async function inspectSchema(sql:Sql, version:string|undefined, dataDir:string, migration:boolean) {
  const [pending,legacy] = await Promise.all([pendingSchema(dataDir),isV50(sql)]);
  if (pending || legacy) return awaiting(true,version);
  const rows = await sql`select table_name from information_schema.tables
    where table_schema='rpe_v5' and table_name=any(${[...RPE_V5_CORE_TABLES]}::text[]) limit ${RPE_V5_CORE_TABLES.length}`;
  const names = new Set(rows.map(row => row.table_name));
  const reports = migration && names.has("rpe_migration_report") ?
    await sql`select migration_id,source_kind,status,schema_pointer_flipped,started_at,completed_at,error_message
      from rpe_v5.rpe_migration_report order by started_at desc,migration_id desc limit 10` : undefined;
  if (version?.startsWith("17.")) {
    // The old source remains after publication. Match migrateV4's two
    // cutover markers, including an installation whose last world was removed.
    const [state] = await sql`select to_regnamespace('rpe_v5') is null as fresh,
      ${names.has("rpe_world") ? sql`exists(select 1 from rpe_v5.rpe_world limit 1)` : false}
      or ${names.has("rpe_migration_report") ?
        sql`exists(select 1 from rpe_v5.rpe_migration_report where schema_pointer_flipped limit 1)` : false} as ready,
      to_regclass('public.world') is not null or to_regclass('public.chat') is not null
      or to_regclass('public.world_part') is not null or to_regclass('public.world_file') is not null
      or to_regclass('public.migration') is not null as has_legacy`;
    if (!state.ready && (state.has_legacy || await Bun.file(join(dataDir,"rpe.db")).exists()))
      return {...awaiting(false,version),reports,ok:reports?.[0]?.status!=="aborted"};
    if (state.fresh) return {schema:"rpe_v5",version,status:"Awaiting first boot",needsMigration:false,missing:[],ok:true};
  }
  const missing = RPE_V5_CORE_TABLES.filter(t => !names.has(t));
  return { schema: "rpe_v5", version, missing, reports, needsMigration:false,
    ok: !missing.length && version?.startsWith("17.") === true && reports?.[0]?.status !== "aborted" };
}

export async function assets(expected?: Record<string,string>) {
  const source = import.meta.url.endsWith(".ts");
  const root = resolve(import.meta.dir, source ? "../../../node_modules/rp-harness/dist/workers" : "workers");
  const files = ["rph-worker.js", "codemode-worker.js", "quickjs.wasm", "pi-images-worker.js", "photon_rs_bg.wasm", "re2.wasm"];
  if (!source) files.push("actor-worker-entry.js", "terminal-worker-entry.js", "blueprint-worker-entry.js");
  const manifest = expected ?? await readObject(root, "sha256.json");
  const digests: Record<string,string> = {};
  for (const file of files) {
    const blob = Bun.file(join(root,file));
    if (!blob.size) throw Error("Missing worker asset " + file);
    if (file.endsWith(".wasm") && (await blob.slice(0,4).text()) !== "\0asm") throw Error("Invalid WebAssembly asset " + file);
    const sha = createHash("sha256");
    for await (const chunk of blob.stream()) sha.update(chunk);
    digests[file] = sha.digest("hex");
    if (manifest && manifest[file] !== digests[file]) throw Error("Worker checksum mismatch for " + file);
  }
  return { digests, manifestVerified: !!manifest };
}

export async function checkInstallation(dataDir: string, databaseUrl?: string, digests?: Record<string,string>,
  {into,within}: {into?:string;within?:number} = {}) {
  const started = performance.now();
  if (into && !(await stat(into)).isDirectory()) throw Error("Choose a check directory.");
  const files: Record<string,string> = {};
  const errors: string[] = [];
  async function check<T>(fn: () => Promise<T>) {
    try { return await fn(); }
    catch (e) { errors.push((e as Error).message); }
  }
  for (const file of ["config.json","secrets.json","owner-keys.json","consents.json"]) {
    await check(async () => {
      if (!await readObject(dataDir,file)) { files[file] = "Absent"; return; }
      if (file === "consents.json") await grants(dataDir);
      if (file === "owner-keys.json") await keys(dataDir);
      if (file !== "config.json" && ((await stat(join(dataDir,file))).mode & 0o077))
        throw Error("Restrict access to " + file + " to its owner.");
      files[file] = "OK";
    });
  }
  const storage = await check(() => databaseCheck(dataDir,databaseUrl));
  const workers = await check(() => assets(digests));
  if (within && performance.now() - started > within * 1000) errors.push("Installation check exceeded its time budget.");
  return { ok: storage?.ok === true && !errors.length, files, storage, workers, errors };
}
