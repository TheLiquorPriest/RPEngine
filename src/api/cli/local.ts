// API §12.4, CORE §§1 and 13. Local administrator records have one
// writer per data directory. A diagnostic never bootstraps a missing schema.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ensurePostgresConnection } from "rp-harness";
import { RPE_V5_CORE_TABLES } from "../../kernel/ddl";
import { ownerKey } from "../auth";
import { createRpeV5Server, type RpeV5Options } from "../server";

interface Grant { capability: string; fingerprint: string; grantedAt: number; label: string }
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
    if (await Bun.file(join(options.dataDir,"pg/data/postmaster.pid")).exists())
      throw Error("Connect to the running server for this data folder.");
    return createRpeV5Server(options);
  });
}

export async function readOptional(path: string) {
  try { return await readFile(path, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}
async function readObject(dir: string, name: string) {
  const text = await readOptional(join(dir, name));
  if (text === undefined) return;
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch { /* Report the file name without including its contents. */ }
  throw Error("Check the JSON object in " + name + ".");
}
async function keys(dir: string): Promise<OwnerRecord[]> {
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
    const next = current.filter(g => g.capability !== capability ||
      (action === "allow" && g.fingerprint !== fingerprint));
    if (action === "allow") next.push({ capability, fingerprint, grantedAt: Date.now(), label: capability });
    const value = { version: 1, grants: next };
    await privateWrite(join(dir, "consents.json"), JSON.stringify(value));
    return value;
  });
}

export async function localPg(dataDir: string, databaseUrl = "") {
  const platform = (process.arch === "arm64" ? "aarch64" : "x86_64") +
    (process.platform === "darwin" ? "-apple-darwin" : "-unknown-linux-gnu");
  const cached = join(homedir(), ".local/share/rpe/pg-bin", "17.12.0-" + platform, "bin");
  const pgBinDir = process.env.RPE_PG_BIN || process.env.RPH_PG_BIN ||
    (await Bun.file(join(cached, "postgres")).exists() ? cached : undefined);
  return ensurePostgresConnection({ dataDir, databaseUrl, pgBinDir, pgCacheDir: join(dataDir, "pg-bin"), maxConnections: 2 });
}

export async function databaseCheck(dataDir: string, databaseUrl?: string, migration = false) {
  if (!databaseUrl && !await Bun.file(join(dataDir,"pg/data/PG_VERSION")).exists())
    return { schema: "rpe_v5", status: "Awaiting first boot", ok: true };
  if (databaseUrl) return inspect(dataDir,databaseUrl,migration);
  return exclusive(dataDir, () => inspect(dataDir,undefined,migration));
}

async function inspect(dataDir: string, databaseUrl: string | undefined, migration: boolean) {
  if (!databaseUrl) {
    const connection = await readObject(dataDir, "pg/connection.json");
    if (await Bun.file(join(dataDir, "pg/data/postmaster.pid")).exists()) {
      if (!connection?.connectionUrl) throw Error("Wait until PostgreSQL is ready.");
      databaseUrl = connection.connectionUrl;
    }
  }
  const pg = await localPg(dataDir, databaseUrl);
  try {
    const { sql } = pg;
    const rows = await sql`select table_name from information_schema.tables
      where table_schema='rpe_v5' and table_name=any(${[...RPE_V5_CORE_TABLES]}::text[]) limit ${RPE_V5_CORE_TABLES.length}`;
    const names = new Set(rows.map(row => row.table_name));
    const missing = RPE_V5_CORE_TABLES.filter(t => !names.has(t));
    const reports = migration && names.has("rpe_migration_report") ?
      await sql`select migration_id,source_kind,status,schema_pointer_flipped,started_at,completed_at,error_message
        from rpe_v5.rpe_migration_report order by started_at desc,migration_id desc limit 10` : undefined;
    return { schema: "rpe_v5", version: pg.pgVersion, missing, reports,
      ok: !missing.length && pg.pgVersion?.startsWith("17.") === true && reports?.[0]?.status !== "aborted" };
  } finally { await pg.close(); }
}

async function assets(expected?: Record<string,string>) {
  const source = import.meta.url.endsWith(".ts");
  const root = resolve(import.meta.dir, source ? "../../../node_modules/rp-harness/dist/workers" : "workers");
  const files = ["rph-worker.js", "codemode-worker.js", "quickjs.wasm", "pi-images-worker.js", "photon_rs_bg.wasm"];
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

export async function checkInstallation(dataDir: string, databaseUrl?: string, digests?: Record<string,string>) {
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
  return { ok: storage?.ok === true && !errors.length, files, storage, workers, errors };
}
