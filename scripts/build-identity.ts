// Offline packaging (§5.8). Only a release supplies independently checked tag evidence.
// Verify the installed source before importing the public contract. Never load candidate code.
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import {
  compareVersions, decodeBuild, isChannel, isHarnessIdentity, tagOf, validDate, validName, versionParts,
  type BuildRead, type ChangeEntry, type History, type Section,
} from "../src/shared/build-identity";
import { isRecord } from "../src/shared/json";
import { manifestName, pinProblems, WHOLE_COMMIT } from "./proof/gate/pin";

function read(root: string, file: string): string {
  const path = join(root, file);
  if (!lstatSync(path).isFile()) throw new Error(file);
  return readFileSync(path, "utf8");
}

export function buildNames(version: string, names: unknown) {
  const parts = versionParts(version);
  if (!parts) throw new Error("VERSION");
  if (!isRecord(names) || !isRecord(names.series) || !isRecord(names.releases)) throw new Error("names.json");
  const series = names.series[parts.slice(0, 2).join(".")];
  const release = names.releases[parts.slice(0, 3).join(".")];
  const builds = names.builds;
  if (!validName(series) || !validName(release) || !Array.isArray(builds) || !builds.length ||
      !builds.every(validName) || new Set(builds).size !== builds.length) throw new Error("names.json");
  return { series, release, build: builds[(parts[3] - 1) % builds.length] };
}

const sections = new Map<string, Section["kind"]>([
  ["Added", "added"], ["Changed", "changed"], ["Mended", "mended"],
  ["To know before you update", "upgrade"], ["For a host", "host"],
]);

/** Preserve prose and unknown headings literally. Only a version heading can open another entry. */
export function parseChangelog(source: string, names: unknown): History {
  const entries: ChangeEntry[] = [];
  let parts: Section[] = [];
  let kind: Section["kind"] = "text";
  let lines: string[] = [];
  function flush() {
    const text = lines.join("\n").trim();
    if (text) parts.push({ kind, text });
    lines = [];
  }
  for (const line of source.split(/\r?\n/)) {
    if (/^##\s+\d/.test(line)) {
      flush();
      const heading = /^## (\S+) (?:"([^"]+)" \((\w+)\)|\(patch(?: of "([^"]+)")?, (\w+)\)), (.+)$/.exec(line);
      if (!heading) throw new Error("CHANGELOG.md heading");
      const [, version, title, channel, patchTitle, patchChannel, date] = heading;
      const type = channel ?? patchChannel;
      const { build } = buildNames(version, names);
      // Early patches named only the channel. They inherit the base build's name too.
      if (!isChannel(type) || !validDate(date) || (patchChannel && version.endsWith(".00")) ||
          (title ?? patchTitle ?? build) !== build) throw new Error("CHANGELOG.md heading");
      parts = [];
      kind = "text";
      entries.push({ version, type, date, build, sections: parts });
    } else if (entries.length) {
      const label = /^(?:\*\*(.+)\*\*|### (.+))$/.exec(line);
      if (label || line.startsWith("## ")) {
        flush();
        const section = label && sections.get(label[1] ?? label[2]);
        kind = section || "text";
        if (section) continue;
      }
      lines.push(line);
    }
  }
  flush();
  if (!entries.length || entries.some((item, i) => !item.sections.length ||
      (i > 0 && compareVersions(entries[i - 1], item) !== 1))) throw new Error("CHANGELOG.md history");
  return entries;
}

export function lockedCommit(manifest: unknown, lock: unknown): string {
  const pin = manifestName(manifest);
  function singlePin(value: unknown) {
    return isRecord(value) && isRecord(value.devDependencies) && value.devDependencies["rp-harness"] === pin?.name &&
      !["dependencies", "optionalDependencies", "peerDependencies"].some(key => isRecord(value[key]) && "rp-harness" in value[key]);
  }
  if (!pin?.commit || !WHOLE_COMMIT.test(pin.commit) || pin.name !== "github:TheLiquorPriest/RPHarness#" + pin.commit ||
      !singlePin(manifest) || !isRecord(lock) || !isRecord(lock.workspaces) || !singlePin(lock.workspaces[""]) ||
      !isRecord(lock.packages) || Object.keys(lock.packages).some(key => key.endsWith("/rp-harness"))) {
    throw new Error("rp-harness pin");
  }
  // Bun stores the full pin in the workspace and abbreviates it in the resolved package.
  const row = lock.packages["rp-harness"];
  const short = pin.commit.slice(0, 7);
  if (!Array.isArray(row) || row[0] !== "rp-harness@github:TheLiquorPriest/RPHarness#" + short ||
      row[2] !== "TheLiquorPriest-RPHarness-" + short) throw new Error("rp-harness resolution");
  return pin.commit;
}

function git(repo: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "--no-replace-objects", "-C", repo, ...args], { stderr: "ignore" });
  if (result.exitCode !== 0) throw new Error("rp-harness provenance");
  return result.stdout.toString().trimEnd();
}

function verifySource(root: string, repo: string, commit: string, tag: string, tagObject: string) {
  const installed = join(root, "node_modules", "rp-harness");
  if (realpathSync(installed) !== installed || !lstatSync(installed).isDirectory() ||
      !isAbsolute(repo) || realpathSync(repo).startsWith(installed)) throw new Error("rp-harness installation");
  const ref = "refs/tags/" + tag;
  if (git(repo, "replace", "-l") || git(repo, "rev-parse", "--verify", ref) !== tagObject ||
      git(repo, "rev-parse", "--verify", ref + "^{commit}") !== commit ||
      !git(repo, "cat-file", "tag", tagObject).startsWith("object " + commit + "\ntype commit\ntag " + tag + "\n")) {
    throw new Error("rp-harness tag");
  }

  // pinProblems compares every tracked blob. Also exclude links, checkouts and extra files
  // (including untracked modules that could win resolution before a tracked file).
  const expected = new Set(git(repo, "ls-tree", "-rz", "--name-only", commit).split("\0"));
  expected.add(".bun-tag");
  for (const file of readdirSync(installed, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    if (!file.isFile() || !expected.has(relative(installed, join(file.parentPath, file.name)))) {
      throw new Error("rp-harness contents");
    }
  }
  if (read(installed, ".bun-tag").trim() !== "TheLiquorPriest-RPHarness-" + commit.slice(0, 7) ||
      pinProblems(root, repo, "after-publishing").length) throw new Error("rp-harness source");
  const pkg = JSON.parse(read(installed, "package.json"));
  const path = join(installed, pkg.exports["./contracts"]);
  if (!expected.has(relative(installed, path)) || Bun.resolveSync("rp-harness/contracts", import.meta.dir) !== path ||
      Bun.resolveSync("rp-harness/package.json", import.meta.dir) !== join(installed, "package.json")) {
    throw new Error("rp-harness contract resolution");
  }
  return installed;
}

export async function packageIdentity(root: string, id: string, commit: string | null, proof?: string): Promise<BuildRead> {
  const version = read(root, "VERSION").replace(/\r?\n$/, "");
  const names: unknown = JSON.parse(read(root, "names.json"));
  const labels = buildNames(version, names);
  const engine = parseChangelog(read(root, "CHANGELOG.md"), names);
  // A working tree can already name the next cut. Its previous entry is never its identity.
  if (proof === undefined) return Object.freeze({ state: "unverified", id });

  const release: unknown = JSON.parse(proof);
  if (!isRecord(release) || release.version !== version || !isChannel(release.type) ||
      engine[0].version !== version || engine[0].type !== release.type ||
      !commit || release.commit !== commit || !WHOLE_COMMIT.test(commit) || !commit.startsWith(id) ||
      !/^[a-f0-9]{8,40}$/.test(id) || typeof release.repository !== "string" || !isRecord(release.harness)) {
    throw new Error("Engine release provenance");
  }
  const pin = lockedCommit(JSON.parse(read(root, "package.json")), Bun.JSONC.parse(read(root, "bun.lock")));
  const h = release.harness;
  if (typeof h.version !== "string" || !versionParts(h.version) || !isChannel(h.type) ||
      h.tag !== tagOf({ version: h.version, type: h.type }) || typeof h.tag !== "string" ||
      h.tagCommit !== pin || typeof h.tagObject !== "string" || !WHOLE_COMMIT.test(h.tagObject)) {
    throw new Error("Harness release provenance");
  }
  const installed = verifySource(root, release.repository, pin, h.tag, h.tagObject);
  const contract = await import("rp-harness/contracts");
  if (!("buildIdentity" in contract) || typeof contract.buildIdentity !== "function") throw new Error("rp-harness contract");
  const harness: unknown = contract.buildIdentity({ version: h.version, type: h.type, commit: pin, tag: h.tag, tagCommit: h.tagCommit });
  if (!isHarnessIdentity(harness) || harness.commit !== pin || harness.tag !== h.tag) throw new Error("rp-harness identity");
  const identity = { version, type: release.type, commit, ...labels, harness };
  const log = parseChangelog(read(installed, "CHANGELOG.md"), JSON.parse(read(installed, "names.json")));
  const build = decodeBuild({ state: "verified", id, identity, engine, harness: log }, id);
  if (build.state !== "verified") throw new Error("release history");
  return build;
}

/** The app stamp and its statement-covered copies come from the very same object. */
export function stageIdentity(stage: string, build: BuildRead): void {
  const folder = join(stage, "ui", "_runtime");
  mkdirSync(folder, { recursive: true });
  const write = (name: string, data: unknown) => writeFileSync(join(folder, name + ".json"), JSON.stringify(data) + "\n");
  if (build.state !== "verified") return write("identity", build);
  write("identity", { id: build.id, state: build.state, identity: build.identity });
  write("engine", build.engine);
  write("harness", build.harness);
}
