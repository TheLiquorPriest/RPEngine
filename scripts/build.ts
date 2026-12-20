// rpe_v5 distribution (CORE-LOGIC-SPEC §§1.2, 1.4, Overhaul §10.1).
// Only the new entries participate. Validate the complete stage before publishing it.
import { dlopen } from "bun:ffi";
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import pkg from "../package.json";

const ROOT = resolve(import.meta.dir, "..");
const DIST = join(ROOT, "dist");
const STAGE = join(DIST, ".next");
const HARNESS = join(ROOT, "node_modules/rp-harness");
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
`;
const STUDIO = "src/studio/index.html";
const ASSETS = ["rph-worker.js", "codemode-worker.js", "quickjs.wasm", "pi-images-worker.js", "photon_rs_bg.wasm"];
const SINGLETONS = ["preact", "@earendil-works/chord", "@earendil-works/pi-durable",
  "@earendil-works/pi-schema", "@earendil-works/pi-telemetry"];

// check-legacy-freeze --check-config holds these exclusions to the independent freeze list.
const config = JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8"));
const frozen: string[] = config.exclude.filter((p: string) => p.startsWith("src/"));

function rejectFrozen(path: string, importer: string) {
  const rel = relative(ROOT, path).split(sep).join("/").replace(/^src\/spindle-augment(?:\.js)?$/, "src/spindle-augment.ts");
  if (frozen.some(prefix => rel === prefix || rel.startsWith(prefix + "/"))) {
    throw new Error("quarantined legacy import: " + rel + " from " + importer);
  }
}

export const LEGACY_POISON_PLUGIN: Bun.BunPlugin = {
  name: "rpe-legacy-poison",
  setup(build) {
    build.onResolve({ filter: /^(?:[./#]|file:|src\/|lumi-rp-engine\/)/ }, ({ path, importer }) => {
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
      if (existsSync(resolved)) rejectFrozen(realpathSync(resolved), importer);
    });
  },
};

function singleton(spec: string) {
  const path = Bun.resolveSync(spec, ROOT);
  if (!path.startsWith(join(ROOT, "node_modules") + sep) &&
      !path.startsWith(realpathSync(join(ROOT, "node_modules")) + sep)) {
    throw new Error("outside RPE node_modules: " + spec + " resolved to " + path);
  }
  return path;
}

export const SINGLETON_PLUGIN: Bun.BunPlugin = {
  name: "rpe-singletons",
  setup(build) {
    build.onResolve({ filter: new RegExp("^(" + SINGLETONS.join("|") + ")(/|$)") },
      ({ path }) => ({ path: singleton(path) }));
  },
};

const plugins = [LEGACY_POISON_PLUGIN, SINGLETON_PLUGIN];

// Exercise the actual plugin chain even before the first application entry lands.
async function checkPlugins() {
  for (const spec of [...SINGLETONS, "preact/hooks"]) singleton(spec);
  const probes = frozen.map(prefix => prefix.endsWith(".ts") ? prefix : prefix + "/probe.ts");
  const entry = "rpe-quarantine-check.ts";
  const source = probes.map(p => "import " + JSON.stringify("./" + p) + ";").join("\n");
  const result = await Bun.build({ entrypoints: [entry], files: { [entry]: source }, target: "bun", plugins, throw: false });
  const missing = probes.filter(p => !result.logs.some(log => log.message.includes("quarantined legacy import: " + p + " ")));
  if (!probes.length || result.success || missing.length) {
    throw new Error("LEGACY_POISON_PLUGIN failed to block " + missing.join(", "));
  }
}

function buildId() {
  if (!existsSync(join(ROOT, ".git"))) return "unversioned";
  const git = Bun.spawnSync(["git", "rev-parse", "--short=8", "HEAD"], { cwd: ROOT });
  if (git.exitCode !== 0) throw new Error(git.stderr.toString());
  return git.stdout.toString().trim();
}

async function bundle(entry: string, outdir: string, name: string, id: string) {
  const beside = entry === MAIN ? "./" : "../";
  const result = await Bun.build({
    entrypoints: [join(ROOT, entry)], outdir, plugins,
    // The HTML template also serves the isolated component showcase. Ship the full Studio entry.
    ...(entry === STUDIO && { files: { [join(ROOT,entry)]:readFileSync(join(ROOT,entry),"utf8")
      .replace("./showcase/main.tsx","./shell/main.tsx") } }),
    // Keep main.ts the entrypoint so its import.meta.main guard stays intact.
    ...(entry === MAIN && { files: { [join(ROOT, entry)]: readFileSync(join(ROOT, entry), "utf8") + workerExports } }),
    jsx: { runtime: "automatic", importSource: "preact", development: false },
    define: {
      "process.env.LRE_BUILD_ID": JSON.stringify(id),
      "process.env.RPH_GUIDANCE_DIR": JSON.stringify(beside + "guidance-harness/"),
    },
    ...(entry === STUDIO
      ? { target: "browser", root: join(ROOT,"src/studio"), minify: true, splitting: true }
      : { target: "bun", naming: name, ignoreDCEAnnotations: true }),
    throw: false,
  });
  if (!result.success || !existsSync(join(outdir, name))) {
    throw new Error("failed to bundle " + entry + "\n" + result.logs.join("\n"));
  }
}

export async function bundleServer(out: string, id: string) {
  const workers = join(out, "workers");
  mkdirSync(workers, { recursive: true });
  for (const name of ASSETS) {
    const from = join(HARNESS, "dist/workers", name);
    if (!statSync(from).size) throw new Error("empty worker asset: " + from);
    copyFileSync(from, join(workers, name));
  }
  for (const kind of ["actor", "terminal", "blueprint"]) {
    const entry = "src/supervisor/pools/" + kind + "-worker-entry.ts";
    await bundle(entry, workers, kind + "-worker-entry.js", id);
  }
  if (existsSync(join(ROOT, MAIN))) {
    await bundle(MAIN, out, "rpe.js", id);
    const version = Bun.spawnSync([process.execPath, join(out, "rpe.js"), "--version"], { cwd: out });
    if (version.exitCode !== 0 || version.stdout.toString().trim() !== "rpe " + id) {
      throw new Error("expected rpe " + id + " from --version, got " + version.stdout + version.stderr);
    }
  } else {
    console.log(MAIN + " is absent. Validated plugins and staged assets without rpe.js.");
  }
}

async function assemble(out: string, id: string, pages: boolean) {
  await bundleServer(out, id);
  for (const [from, to] of [
    [join(ROOT, "guidance"), "guidance"], [join(HARNESS, "guidance"), "guidance-harness"],
    [join(ROOT, "docs"), "ui/_docs/rpe"], [join(HARNESS, "docs"), "ui/_docs/rph"],
  ]) cpSync(from, join(out, to), { recursive: true });
  if (pages && existsSync(join(ROOT, STUDIO))) await bundle(STUDIO, join(out, "ui"), "index.html", id);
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
  if (args.includes("--require-app") && !existsSync(join(ROOT, MAIN))) throw new Error("missing " + MAIN);
  const id = buildId();
  await checkPlugins();
  mkdirSync(DIST, { recursive: true });
  mkdirSync(STAGE); // Exclusive until exchange. A concurrent build must not remove this stage.
  let published = false;
  try {
    const out = join(STAGE, "output");
    await assemble(out, id, !args.includes("--no-pages"));
    mkdirSync(join(ROOT, ".scratch"), { recursive: true });
    const scratch = mkdtempSync(join(ROOT, ".scratch/dist-"));
    try {
      const next = join(scratch, "next");
      renameSync(out, next);
      if (exchange(next) !== 0) throw new Error("could not atomically exchange dist with " + next);
      published = true;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  } finally {
    if (!published) rmSync(STAGE, { recursive: true, force: true });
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
