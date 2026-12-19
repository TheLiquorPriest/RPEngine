// §4.6. This script has to run even when neither installed program starts.
// It trusts only owner-controlled paths and fixed commands. On a retry each
// generation is identified by its statement before moving it again.
// SHA-256 of the managed script shipped in 3.2.2.5.00 through .02.
export const PREVIOUS_START_HASH = "1ed9a93600bb125e614495c2f7fdb606c5b4703d2ad2ad708c17ecbdc602a923";

// Each shipped updater can leave its own script in place for the incoming runtime.
export const PREVIOUS_START_HASHES = [
  PREVIOUS_START_HASH,
  "8fd6799c8ad330f3051ada051a3f731e3fe9466ea98af8dcc6bbd94cd3311c25",
  "f8c8d1d4503a82d1f2c696f3cb266edd03a363096a21868e28093df08286f8d9",
] as const;

export function preStart(legacyHash: string) {
  return String.raw`import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { Database } from "bun:sqlite";
const { closeSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } = fs;
import { dirname, join } from "node:path";
const [, , data, tries] = process.argv;
const app = join(data, "app");
const check = yes => { if (!yes) throw Error("Unsafe service transition."); };
const uid = process.getuid();
const gid = process.getgid();
const stat = path => lstatSync(path, { throwIfNoEntry: false, bigint: true });
const safe = (path, dir = false, owner = uid) => {
  check(realpathSync(path) === path);
  for (let p = path; ; p = dirname(p)) {
    const s = stat(p);
    const okMode = !(s.mode & 0o002n) && (Number(s.uid) === owner || s.uid === 0n) &&
      (!(s.mode & 0o020n) || (s.uid !== 0n && Number(s.uid) === owner && (Number(s.gid) === owner || Number(s.gid) === gid)));
    check(okMode);
    if (p === path) check(dir ? s.isDirectory() : s.isFile() && s.nlink === 1n);
    if (p === dirname(p)) return;
  }
};
const read = file => { if (!stat(file)) return null; safe(file); return readFileSync(file, "utf8"); };
const sync = path => { const fd = openSync(path, "r"); try { fsyncSync(fd); } finally { closeSync(fd); } };
const write = (file, text, mode = 0o600) => {
  if (text === null) rmSync(file, { force: true });
  else {
    const tmp = file + "." + randomUUID();
    writeFileSync(tmp, text, { mode, flag: "wx" });
    sync(tmp);
    renameSync(tmp, file);
  }
  sync(dirname(file));
};
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const stamp = root => {
  const s = stat(root);
  check(s?.isDirectory());
  return [s.dev, s.ino].join("/");
};
function verify(root, tree) {
  safe(root, true);
  const manifest = join(root, "rpe.files.json");
  const raw = read(manifest);
  check(sha(raw) === tree.hash);
  const { build, files } = JSON.parse(raw);
  check(build === tree.build && files["rpe.js"]);
  const entries = new Set(Object.keys(files));
  for (const path of readdirSync(root, { recursive: true })) {
    const file = join(root, path);
    if (stat(file).isDirectory() || file === manifest) continue;
    safe(file);
    check(entries.delete(path) && sha(readFileSync(file)) === files[path]);
  }
  check(entries.size === 0);
}
function readSchemaVersion(dbPath) {
  if (!stat(dbPath)) return null;
  safe(dbPath);
  const reader = new Database(dbPath, { readonly: true });
  try {
    const userVersion = reader.query("PRAGMA user_version").get()?.user_version ?? 0;
    const hasMigration = !!reader.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migration'").get();
    const maxMigration = hasMigration ? (reader.query("SELECT max(version) AS v FROM migration").get()?.v ?? 0) : 0;
    const maxBuildRow = hasMigration ? reader.query("SELECT build FROM migration ORDER BY at DESC, version DESC LIMIT 1").get() : null;
    const schemaVersion = Math.max(Number(userVersion) || 0, Number(maxMigration) || 0);
    return { schemaVersion, userVersion: Number(userVersion) || 0, maxMigration: Number(maxMigration) || 0, build: maxBuildRow?.build ?? null };
  } finally {
    reader.close();
  }
}
function compareBuilds(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return null;
  const parse = s => {
    const parts = s.split(".");
    if (!parts.length || parts.some(p => !/^\d+$/.test(p))) return null;
    return parts.map(Number);
  };
  const pa = parse(a), pb = parse(b);
  if (!pa || !pb) return null;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0, db = pb[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}
function assertNoSchemaDowngrade(targetDir, targetBuild, expectedSchema) {
  const state = read(join(data, "pg", "schema-state.json"));
  const stored = state === null ? readSchemaVersion(join(data, "rpe.db")) : JSON.parse(state);
  if (state !== null) {
    check(stored && Number.isSafeInteger(stored.schemaVersion) && stored.schemaVersion >= 0 &&
      typeof stored.build === "string" && stored.build.trim().length > 0);
  }
  if (!stored) return;
  if (typeof expectedSchema === "number" && Number.isSafeInteger(expectedSchema) && stored.schemaVersion > expectedSchema) {
    throw Error("Refusing unsafe schema downgrade.");
  }
  const manifestRaw = stat(targetDir) ? read(join(targetDir, "rpe.files.json")) : null;
  const manifest = manifestRaw ? JSON.parse(manifestRaw) : null;
  const targetSchema = manifest?.schemaVersion;
  if (typeof targetSchema === "number" && Number.isSafeInteger(targetSchema) && stored.schemaVersion > targetSchema) {
    throw Error("Refusing unsafe schema downgrade.");
  }
  // A packaged release's build id is a commit prefix. Its ordered version is in
  // the identity covered by the target's own statement.
  const header = "ui/_runtime/identity.json";
  if (state !== null && manifest?.files?.[header] && /^[0-9a-f]{8,40}$/.test(targetBuild)) {
    const raw = read(join(targetDir, header));
    check(manifest.build === targetBuild && raw && sha(raw) === manifest.files[header]);
    const release = JSON.parse(raw);
    if (release.state === "verified") {
      check(release.id === targetBuild && release.identity.commit.startsWith(targetBuild));
      targetBuild = release.identity.version;
      check(typeof targetBuild === "string" && /^\d+\.\d+\.\d+\.\d+\.\d{2}$/.test(targetBuild));
    }
  }
  const cmp = stored.build && targetBuild ? compareBuilds(stored.build, targetBuild) : null;
  if (cmp !== null && cmp > 0) {
    throw Error("Refusing unsafe schema downgrade.");
  }
}
function manager(t) {
  const { file, unit } = t.service;
  check(/^rpe-[a-zA-Z0-9_.:-]+\.service$/.test(unit) && file.endsWith("/" + unit));
  check(Number.isSafeInteger(t.wait) && t.wait > 0 && t.bun === process.execPath && uid > 0);
  const exe = "/usr/bin/systemctl";
  safe(exe, false, 0);
  const ctl = (...args) => {
    const r = Bun.spawnSync([exe, "--user", ...args], {
      env: { LANG: "C", SYSTEMD_COLORS: "0", SYSTEMD_PAGER: "", XDG_RUNTIME_DIR: "/run/user/" + uid },
      stderr: "ignore", timeout: t.wait
    });
    check(r.exitCode === 0);
    return r.stdout.toString().split("\n");
  };
  const show = () => {
    const out = ctl("show", "--all", "--no-pager", "--property=Id,FragmentPath,DropInPaths,LoadState,NeedDaemonReload,ExecCondition,ExecStartPre,ExecStart,ExecStartPost,ExecReload,ExecStop,ExecStopPost,Type,Restart,RestartUSec,TimeoutStopUSec,MemoryMax,MemoryHigh,StartLimitBurst,StartLimitIntervalUSec,UnitFileState", unit);
    const names = out.filter(Boolean).map(line => line.slice(0, line.indexOf("=")));
    check(new Set(names).size === names.length);
    const get = key => {
      const found = out.filter(line => line.startsWith(key + "="));
      check(found.length === 1);
      return found[0].slice(key.length + 1);
    };
    check(get("Id") === unit && get("FragmentPath") === file && !get("DropInPaths") && get("LoadState") === "loaded" && get("UnitFileState") === "enabled");
    for (const key of ["ExecCondition", "ExecStartPost", "ExecReload", "ExecStop", "ExecStopPost"])
      check(!out.some(line => line.startsWith(key + "=") && line !== key + "="));
    const action = (name, args) => {
      const head = "{ path=" + t.bun + " ; argv[]=" + [t.bun, ...args].join(" ") + " ; ignore_errors=no ; ";
      const value = get(name);
      check(value.startsWith(head) && /^start_time=\[[^\[\]\n]*\] ; stop_time=\[[^\[\]\n]*\] ; pid=\d+ ; code=[\w()-]+ ; status=\d+(?:\/[\w+-]*)? \}$/.test(value.slice(head.length)));
    };
    action("ExecStart", [join(current, "rpe.js"), "serve", "--data", data]);
    action("ExecStartPre", [join(app, "before-start.mjs"), data, String(Number(get("StartLimitBurst")) - 1)]);
    return get;
  };
  return { file, ctl, show };
}
function readback(get, limits) {
  check(get("NeedDaemonReload") === "no");
  for (const name of ["MemoryMax", "MemoryHigh", "TimeoutStopUSec", "StartLimitBurst", "StartLimitIntervalUSec", "RestartUSec", "Restart", "Type"])
    check(get(name) === limits[name]);
}
safe(app, true);
const marker = join(app, "swapped.json"), journal = join(app, "transition.json");
const good = join(app, "known-good"), current = join(app, "current"), next = join(app, "next");
const prior = join(app, "previous-good"), back = join(app, "fell-back.json");
const t = JSON.parse(read(journal));
const m = JSON.parse(read(marker));
if (t?.phase === "confirmed" && !t.cutover || (!t && !m)) process.exit(0);
check(/^[1-9]\d*$/.test(tries) && Number.isSafeInteger(+tries));
if (t) {
  check(t.kind === "update" || t.kind === "install" || t.kind === "migration");
  const script = read(join(app, "before-start.mjs"));
  const priorHashes = new Set(${JSON.stringify([legacyHash, ...PREVIOUS_START_HASHES])});
  check(!t.previous || script === t.pre || priorHashes.has(sha(t.pre)));
  // Only the switch owner may spend a start on the uncommitted data.
  // Never start a fallback over a migration's still-published account.
  if (t.cutover && t.phase !== "returning") {
    const launch = t.cutover.launch;
    check((t.phase === "testing" || t.phase === "confirmed" && launch?.owner.what === "repair" && !t.cutover.admission) &&
      launch && !launch.process && launch.starts === m?.starts);
  }
  if (t.phase === "returning") {
    check(!m && t.original && t.previous && read(t.service.file) === t.previous.text);
    check(stamp(current) === t.originalStamp);
    verify(current, t.original);
    readback(manager(t).show(), t.limits);
    process.exit(0);
  }
}
// Autonomous retries, including the counter increment, serialize with the
// installer. During a CLI start the caller owns the lock and only delegates
// validation and a single attempt. Restoring a tree always requires ownership.
const lock = join(data, ".service", "lock.pid");
const isAlive = pid => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === "EPERM"; }
};
const readLockPid = file => {
  if (!stat(file)) return null;
  safe(file);
  const raw = readFileSync(file, "utf8").trim();
  const pid = Number(raw.split(/\s+/)[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
};
// A persisted intention is not a delegation after its writer has gone.
function delegated(owner) {
  const holder = join(data, ".service", "lock.holder");
  const same = () => {
    const text = read(holder);
    const current = JSON.parse(text);
    const s = stat(holder);
    const receipt = current && sha(JSON.stringify({ text, stamp: [s.dev, s.ino, s.ctimeNs].join("/"), mode: Number(s.mode & 0o777n) }));
    return current && receipt === t.cutover.launch.lease && current.pid === owner.pid && current.since === owner.since && current.what === owner.what;
  };
  check(["migration", "repair"].includes(owner.what) && same());
  const pid = readLockPid(lock);
  return pid === owner.pid && isAlive(pid) && same();
}
let heldLock = false;
function reserve() {
  if (heldLock) return;
  if (!stat(join(data, ".service"))) {
    check(!stat(join(data, ".service", "return")));
    return;
  }
  const existing = readLockPid(lock);
  if (existing !== null && existing !== process.pid) {
    check(!isAlive(existing));
    rmSync(lock, { force: true });
  }
  const fd = openSync(lock, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR, 0o600);
  try { writeFileSync(fd, process.pid + "\n"); } finally { closeSync(fd); }
  heldLock = true;
  process.on("exit", () => { try { if (readLockPid(lock) === process.pid) rmSync(lock, { force: true }); } catch {} });
  check(JSON.stringify(t) === read(journal) && JSON.stringify(m) === JSON.stringify(JSON.parse(read(marker))));
}
if (t?.kind === "update") reserve();
const starts = m?.starts ?? t?.failedStarts ?? 0;
check(Number.isSafeInteger(starts) && starts >= 0);
let damaged = false;
if (!t || t.phase === "testing" || t.phase === "confirmed") {
  check(m && starts <= +tries);
  if (t) {
    check(m.from === (t.original?.build ?? "") && m.to === t.candidate.build && read(t.service.file) === t.text);
    const s = stat(t.service.file);
    check([s.dev, s.ino, s.ctimeNs].join("/") === (t.written ?? t.previous).stamp);
    readback(manager(t).show(), t.candidateLimits);
    check(+tries + 1 === Number(t.candidateLimits.StartLimitBurst));
    check(stamp(current) === t.candidateStamp);
    try { verify(current, t.candidate); } catch { damaged = true; }
  }
  if (!damaged && starts < +tries) {
    if (t?.cutover) check(delegated(t.cutover.launch.owner) &&
      JSON.stringify(t) === read(journal) && JSON.stringify(m) === read(marker));
    if (t?.candidate) assertNoSchemaDowngrade(current, t.candidate.build, t.candidate.schemaVersion);
    write(marker, JSON.stringify({ ...m, starts: starts + 1 }));
    process.exit(0);
  }
}
check(!t?.cutover);
if (!t) {
  // A non-managed copy (or a marker left by the earlier updater).
  check(stat(good)?.isDirectory() && !stat(next));
  assertNoSchemaDowngrade(good, m?.from, m?.schemaVersion);
  renameSync(current, next);
  renameSync(good, current);
} else {
  check(t.original && t.previous && t.bun === process.execPath && uid > 0);
  reserve();
  check(["prepared", "testing", "restoring"].includes(t.phase));
  if (t.original) assertNoSchemaDowngrade(stat(current) && stamp(current) === t.originalStamp ? current : good, t.original.build, t.original.schemaVersion);
  const { file, ctl, show } = manager(t);
  const loaded = show();
  check(loaded("NeedDaemonReload") === "no" || t.phase !== "testing");
  const was = read(file);
  check(was === t.text || was === t.previous.text);
  if (was === t.text && was !== t.previous.text && !t.written) {
    const s = stat(file);
    check([s.dev, s.ino].join("/") === t.publishing);
  }
  if (was === t.text && t.written || was === t.previous.text && t.phase !== "restoring") {
    const s = stat(file);
    check([s.dev, s.ino, s.ctimeNs].join("/") === (t.written ?? t.previous).stamp);
  }
  write(journal, JSON.stringify({ ...t, phase: "restoring", failedStarts: starts, damaged: damaged || t.damaged }));
  if (t.replace && stat(current) && !stat(next)) {
    check(stamp(current) === t.candidateStamp);
    renameSync(current, next);
  }
  if (!stat(current)) {
    check(stamp(good) === t.originalStamp);
    verify(good, t.original);
    renameSync(good, current);
  }
  check(stamp(current) === t.originalStamp);
  verify(current, t.original);
  if (stat(prior)) {
    check(!stat(good) && stamp(prior) === t.copies.find(item => item.index === 1)?.stamp);
    renameSync(prior, good);
  }
  const source = join(app, "source.json");
  check([t.nextSource, t.source].includes(read(source)));
  write(source, t.source);
  check(read(file) === was);
  if (was !== t.previous.text) write(file, t.previous.text, t.previous.mode);
  ctl("daemon-reload");
  const get = show();
  check(get("NeedDaemonReload") === "no" && read(file) === t.previous.text);
  readback(get, t.limits);
}
const evidence = { from: m?.to ?? t.candidate.build, to: m?.from ?? t.original.build, starts, at: Date.now() };
if (t) Object.assign(evidence, { fromHash: t.candidate.hash, toHash: t.original.hash });
write(back, t && !starts && !damaged ? t.fallback : JSON.stringify(evidence));
write(marker, null);
if (t) {
  if (read(join(app, "before-start.mjs")) !== t.pre) write(join(app, "before-start.mjs"), t.pre);
  // Retain authoritative rollback facts until the returning runtime has
  // proved its own invocation and restored any enrolled generation.
  if (t.approval || t.memory || stat(join(data, ".service", "return"))) {
    const restored = stat(t.service.file);
    write(journal, JSON.stringify({ ...t, phase: "returning", failedStarts: starts, damaged: damaged || t.damaged,
      restored: { ...t.previous, stamp: [restored.dev, restored.ino, restored.ctimeNs].join("/") } }));
  } else write(journal, null);
}
`;
}
