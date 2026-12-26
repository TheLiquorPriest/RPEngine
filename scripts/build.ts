// rpe_v5 distribution (CORE-LOGIC-SPEC §§1.2, 1.4, Overhaul §10.1).
// Only the new entries participate. Validate the complete stage before publishing it.
import { dlopen } from "bun:ffi";
import { createPublicKey } from "node:crypto";
import {
  copyFile, cp, mkdir, mkdtemp, readFile, realpath,
  rename, rm, stat,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { RPE_SCHEMA_VERSION } from "../src/kernel/ddl/registry";
import { fileURLToPath } from "node:url";
import pkg from "../package.json";
import { packageIdentity, stageIdentity } from "./build-identity";
import { scanRuntimeStage } from "./install-scan";

const ROOT = resolve(import.meta.dir, "..");
const DIST = join(ROOT, "dist");
const STAGE = join(DIST, ".next");
const HARNESS = join(ROOT, "node_modules/rp-harness");
const CLI = "src/api/cli/lumirpengine-cli.ts";
const MAIN = "src/api/server/main.ts";
// Worker requests carry the declaring module's import.meta.url. After bundling
// that URL names rpe.js. Keep all operation barrels visible to the worker
// bootstrap as operations are added, including re-exports from domain files.
const workerExports = `
  export * from "../../kernel";
  export * from "../../blueprints";
  export * from "../../macros";
  export * from "../../minds";
  export * from "../../pipeline";
  export * from "../../wiki";
  export * from "../../ingestion";
  export * from "../../guidance";
  export * from "../../kernel/backups";
  export * from "../../kernel/update";
  export { crystallizeCastOp } from "../routes/ingestion-epoch";
  export { fileRequestOp, mediaProviderOp, undoJobOp } from "../system";
`;
const STUDIO = "src/studio/index.html";
const ASSETS = ["rph-worker.js", "codemode-worker.js", "quickjs.wasm", "pi-images-worker.js", "photon_rs_bg.wasm", "re2.wasm"];
const SINGLETONS = ["preact", "@earendil-works/chord", "@earendil-works/pi-durable",
  "@earendil-works/pi-schema", "@earendil-works/pi-telemetry"];

// Keep rejecting these import roots after the files and tsconfig exclusions disappear.
export const TOMBSTONED_LEGACY_PATHS = ["src/turn", "src/cast", "src/iface", "src/packs", "src/migrate", "src/adapter", "src/ext", "src/frontend", "src/ui", "src/store", "src/engine", "src/places", "src/quests", "src/lore", "src/secrecy", "src/story", "src/worlds", "src/build", "src/play", "src/company", "src/agents", "src/assistant", "src/tree", "src/search", "src/worker", "src/app", "src/cli", "src/shared", "src/spindle-augment.ts"] as const;

async function exists(path:string) {
  try { await stat(path); return true; }
  catch (e) {
    if (["ENOENT","ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return false;
    throw e;
  }
}

function rejectFrozen(path: string, importer: string) {
  const rel = relative(ROOT, path).split(sep).join("/").replace(/^src\/spindle-augment(?:\.js)?$/, "src/spindle-augment.ts");
  if (TOMBSTONED_LEGACY_PATHS.some(prefix => rel === prefix || rel.startsWith(prefix + "/"))) {
    throw new Error("quarantined legacy import: " + rel + " from " + importer);
  }
}

export const LEGACY_POISON_PLUGIN: Bun.BunPlugin = {
  name: "rpe-legacy-poison",
  setup(build) {
    build.onResolve({ filter: /^(?:[./#]|file:|src\/|lumi-rp-engine\/)/ }, async ({ path, importer }) => {
      const spec = path.startsWith("file:") ? fileURLToPath(path) : path.split(/[?#]/, 1)[0] || path;
      const base = spec.startsWith("src/") ? ROOT : dirname(resolve(ROOT, importer));
      // Test even missing targets, including references after tombstone removal.
      rejectFrozen(resolve(base, spec), importer);
      let resolved: string;
      try {
        resolved = Bun.resolveSync(spec, base);
      } catch {
        return; // Bun handles missing modules, CSS URLs and virtual inputs.
      }
      rejectFrozen(resolved, importer);
      if (await exists(resolved)) rejectFrozen(await realpath(resolved), importer);
    });
  },
};

async function singleton(spec: string) {
  const path = Bun.resolveSync(spec, ROOT);
  if (!path.startsWith(join(ROOT, "node_modules") + sep) &&
      !path.startsWith(await realpath(join(ROOT, "node_modules")) + sep)) {
    throw new Error("outside RPE node_modules: " + spec + " resolved to " + path);
  }
  return path;
}

export const SINGLETON_PLUGIN: Bun.BunPlugin = {
  name: "rpe-singletons",
  setup(build) {
    build.onResolve({ filter: new RegExp("^(" + SINGLETONS.join("|") + ")(/|$)") },
      async ({ path }) => ({ path: await singleton(path) }));
  },
};

const plugins = [LEGACY_POISON_PLUGIN, SINGLETON_PLUGIN];

// Exercise the actual plugin chain even before the first application entry lands.
async function checkPlugins() {
  for (const spec of [...SINGLETONS, "preact/hooks"]) await singleton(spec);
  const probes = TOMBSTONED_LEGACY_PATHS.map(prefix => prefix.endsWith(".ts") ? prefix : prefix + "/probe.ts");
  const entry = "rpe-quarantine-check.ts";
  const source = probes.map(p => "import " + JSON.stringify("./" + p) + ";").join("\n");
  const result = await Bun.build({ entrypoints: [entry], files: { [entry]: source }, target: "bun", plugins, throw: false });
  const missing = probes.filter(p => !result.logs.some(log => log.message.includes("quarantined legacy import: " + p + " ")));
  if (!probes.length || result.success || missing.length) {
    throw new Error("LEGACY_POISON_PLUGIN failed to block " + missing.join(", "));
  }
}

function revision(...args: string[]) {
  const git = Bun.spawnSync(["git", "rev-parse", ...args], { cwd: ROOT });
  if (git.exitCode !== 0) throw new Error(git.stderr.toString());
  return git.stdout.toString().trim();
}

async function bundle(entry: string, outdir: string, name: string, id: string, statedHash?: string) {
  const executable = entry === MAIN || entry === CLI;
  const beside = executable ? "./" : "../";
  const result = await Bun.build({
    entrypoints: [join(ROOT, entry)], outdir, plugins,
    // The HTML template also serves the isolated component showcase. Ship the full Studio entry.
    ...(entry === STUDIO && { files: { [join(ROOT,entry)]:(await readFile(join(ROOT,entry),"utf8"))
      .replace("./showcase/main.tsx","./shell/main.tsx") } }),
    // Keep main.ts the entrypoint so its import.meta.main guard stays intact.
    ...(entry === MAIN && { files: { [join(ROOT, entry)]: await readFile(join(ROOT, entry), "utf8") + workerExports } }),
    jsx: { runtime: "automatic", importSource: "preact", development: false },
    define: {
      "process.env.LRE_BUILD_ID": JSON.stringify(id),
      ...(statedHash && { "process.env.RPE_STATED_HASH": JSON.stringify(statedHash) }),
      "process.env.RPH_GUIDANCE_DIR": JSON.stringify(beside + "guidance-harness/"),
    },
    ...(entry === STUDIO
      ? { target: "browser", root: join(ROOT,"src/studio"), minify: true, splitting: true, naming:{asset:"[name].[ext]"} }
      : { target: entry.endsWith(".tsx") ? "browser" : "bun", naming: name, ignoreDCEAnnotations: true }),
    throw: false,
  });
  if (!result.success || !await exists(join(outdir, name))) {
    throw new Error("failed to bundle " + entry + "\n" + result.logs.join("\n"));
  }
}

async function copyAsset(from: string, to: string) {
  if (!(await stat(from)).size) throw new Error("empty harness asset: " + from);
  await copyFile(from, to);
}

export async function bundleServer(out: string, id: string) {
  const workers = join(out, "workers");
  await mkdir(workers, { recursive: true });
  for (const name of ASSETS) {
    await copyAsset(join(HARNESS, "dist/workers", name), join(workers, name));
  }
  for (const kind of ["actor", "terminal", "blueprint"]) {
    const entry = "src/supervisor/pools/" + kind + "-worker-entry.ts";
    await bundle(entry, workers, kind + "-worker-entry.js", id);
  }
  const sums: Record<string,string> = {};
  for (const file of Array.from(new Bun.Glob("*").scanSync(workers)).sort()) {
    sums[file] = Bun.SHA256.hash(await Bun.file(join(workers,file)).arrayBuffer(),"hex");
  }
  await Bun.write(join(workers,"sha256.json"), JSON.stringify(sums));
  for (const [entry,name] of [[MAIN,"rpe"],[CLI,"lumirpengine"]]) {
    await bundle(entry, out, name + ".js", id);
    const version = Bun.spawnSync([process.execPath, join(out, name + ".js"), "--version"], { cwd: out });
    if (version.exitCode !== 0 || version.stdout.toString().trim() !== name + " " + id)
      throw new Error("Unexpected " + name + " version: " + version.stdout + version.stderr);
  }
}

export async function assemble(out: string, id: string, pages: boolean, identity?: Awaited<ReturnType<typeof packageIdentity>>) {
  await bundleServer(out, id);
  for (const [from, to] of [
    [join(ROOT, "guidance"), "guidance"], [join(HARNESS, "guidance"), "guidance-harness"],
    [join(HARNESS, "dist/pgvector"), "pgvector"],
    [join(ROOT, "docs"), "ui/_docs/rpe"], [join(HARNESS, "docs"), "ui/_docs/rph"],
  ]) await cp(from, join(out, to), { recursive: true, filter: path => !path.endsWith(sep + ".DS_Store") });
  if (pages) {
    await bundle(STUDIO, join(out, "ui"), "index.html", id);
    await copyAsset(join(HARNESS, "dist/ui/re2.wasm"), join(out, "ui/re2.wasm"));
    await copyFile(join(ROOT,"src/studio/manifest.webmanifest"), join(out,"ui/manifest.webmanifest"));
  }
  if (identity) stageIdentity(out, identity);
  const key = join(out, "update-public.pem");
  await copyAsset(join(ROOT, "src/kernel/update/update-public.pem"), key);
  // A cut supplies only the public half of the external signing key to both
  // builds. Seal it before computing the statement and the HUD digest.
  if (identity?.state === "verified" && process.env.RPE_RELEASE_PUBLIC_PEM)
    await Bun.write(key, createPublicKey(process.env.RPE_RELEASE_PUBLIC_PEM).export({ type: "spki", format: "pem" }));
  if (createPublicKey(await readFile(key)).asymmetricKeyType !== "ed25519")
    throw Error("Expected an Ed25519 update verification key");
  const statedHash = await statement(out, id, identity?.state === "verified" ? identity.identity.type : "alpha");
  if (pages) for (const name of ["backend", "frontend", "widget"]) {
    await bundle("src/studio/hud/" + name + (name === "backend" ? ".ts" : ".tsx"), out, name + ".js", id, statedHash);
  }
}

// CORE §13.3. The installed updater copies exactly these roots. Include the
// staged identity, but keep the extension that announces the digest outside it.
async function statement(out: string, build: string, channel: string) {
  const paths = ["rpe.js", "update-public.pem"];
  for (const dir of ["guidance", "guidance-harness", "pgvector", "ui", "workers"]) {
    for await (const path of new Bun.Glob("**/*").scan({ cwd: join(out, dir), dot: true, onlyFiles: true })) {
      paths.push(dir + "/" + path.split(sep).join("/"));
    }
  }
  const files: Record<string, string> = {};
  for (const path of paths.sort()) files[path] = Bun.SHA256.hash(await readFile(join(out, path)), "hex");
  const version = (await readFile(join(ROOT, "VERSION"), "utf8")).trim();
  const releaseSeq = Number(process.env.RPE_RELEASE_SEQ ?? 1);
  if (!Number.isSafeInteger(releaseSeq) || releaseSeq < 1) throw Error("Invalid RPE_RELEASE_SEQ");
  const text = JSON.stringify({ build, version, channel, schemaVersion: RPE_SCHEMA_VERSION, releaseSeq, files }, null, 2) + "\n";
  await Bun.write(join(out, "rpe.files.json"), text);
  return Bun.SHA256.hash(text, "hex");
}

// Ordinary rename cannot replace a nonempty directory. Lift the completed tree
// outside its parent, then exchange both names in one filesystem operation.
function exchange(next: string) {
  const a = Buffer.from(next + "\0");
  const b = Buffer.from(DIST + "\0");
  if (process.platform === "darwin") {
    const lib = dlopen("libSystem.B.dylib", { renamex_np: { args: ["cstring", "cstring", "u32"], returns: "int" } });
    try {
      return lib.symbols.renamex_np(a, b, 2); // RENAME_SWAP
    } finally {
      lib.close();
    }
  }
  if (process.platform === "linux") {
    const lib = dlopen("libc.so.6", { renameat2: { args: ["int", "cstring", "int", "cstring", "u32"], returns: "int" } });
    try {
      return lib.symbols.renameat2(-100, a, -100, b, 2); // AT_FDCWD, RENAME_EXCHANGE
    } finally {
      lib.close();
    }
  }
  throw new Error("atomic distribution exchange unavailable on " + process.platform);
}

async function main(args: string[]) {
  for (const arg of args) if (!["--no-pages", "--require-app"].includes(arg)) throw new Error("unknown option " + arg);
  if (!Bun.semver.satisfies(Bun.version, pkg.engines.bun)) throw new Error("need Bun " + pkg.engines.bun);
  if (args.includes("--require-app") && !await exists(join(ROOT, MAIN))) throw new Error("missing " + MAIN);
  const commit = await exists(join(ROOT, ".git")) ? revision("HEAD") : null;
  const id = commit ? revision("--short=8", commit) : "unversioned";
  const proof = process.env.RPE_RELEASE_PROVENANCE;
  const identity = proof === undefined ? undefined : await packageIdentity(ROOT, id, commit, proof);
  await checkPlugins();
  await mkdir(DIST, { recursive: true });
  await mkdir(STAGE); // Exclusive until exchange. A concurrent build must not remove this stage.
  let published = false;
  try {
    const out = join(STAGE, "output");
    const pages = !args.includes("--no-pages");
    await assemble(out, id, pages, identity);
    const hits = scanRuntimeStage(out, pages);
    if (hits.length) throw new Error(hits.map(hit => hit.what + " near " + hit.near).join("\n"));
    await mkdir(join(ROOT, ".scratch"), { recursive: true });
    const scratch = await mkdtemp(join(ROOT, ".scratch/dist-"));
    try {
      const next = join(scratch, "next");
      await rename(out, next);
      if (exchange(next) !== 0) throw new Error("could not atomically exchange dist with " + next);
      published = true;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  } finally {
    if (!published) await rm(STAGE, { recursive: true, force: true });
  }
  console.log("build " + id + " OK");
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error("build FAILED:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
