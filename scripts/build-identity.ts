// Offline release identity and history (Overhaul §10.3). Authenticate the installed
// harness and its annotated tag before loading its public contract.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

const WHOLE_COMMIT = /^[0-9a-f]{40}$/;

function manifestName(manifest: unknown) {
  if (!isRecord(manifest) || !isRecord(manifest.devDependencies)) return null;
  const name = manifest.devDependencies["rp-harness"];
  if (typeof name !== "string") return null;
  return { name, commit: /#([0-9a-f]+)$/.exec(name)?.[1] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const v of Object.values(value)) deepFreeze(v);
  return value;
}

const CHANNELS = ["alpha", "beta", "rc", "stable"];
export type Channel = "alpha" | "beta" | "rc" | "stable";
export type Version = Readonly<{ version: string; type: Channel }>;
export type NamedBuild = Version & Readonly<{ commit: string; series: string; release: string; build: string }>;
export type HarnessIdentity = NamedBuild & Readonly<{ tag: string }>;
export type BuildIdentity = NamedBuild & Readonly<{ harness: HarnessIdentity }>;
export type Section = Readonly<{ kind: "added" | "changed" | "mended" | "upgrade" | "host" | "text"; text: string }>;
export type ChangeEntry = Version & Readonly<{ build: string; date: string; sections: readonly Section[] }>;
export type History = readonly ChangeEntry[];
type Identified = Readonly<{ state: "verified"; id: string; identity: BuildIdentity }>;
type Unavailable = Readonly<{ state: "unknown" | "unverified"; id: string | null }>;
export type MatchedBuild = Identified & Readonly<{ engine: History; harness: History }>;
export type BuildRead = MatchedBuild | Unavailable;

export function versionParts(version: string): number[] | null {
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.[1-9]\d*\.\d{2}$/.test(version)) return null;
  const parts = version.split(".").map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

export function isChannel(value: unknown): value is Channel {
  return typeof value === "string" && CHANNELS.includes(value);
}

export function tagOf({ version, type }: Version): string {
  return "v" + version + (type === "stable" ? "" : "-" + type);
}

export function compareVersions(a: Version, b: Version): number | null {
  const left = versionParts(a.version);
  const right = versionParts(b.version);
  if (!left || !right || !isChannel(a.type) || !isChannel(b.type)) return null;
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  return Math.sign(CHANNELS.indexOf(a.type) - CHANNELS.indexOf(b.type));
}

export function validName(value: unknown): value is string {
  return typeof value === "string" && value.trim() === value && /^[\p{L}\p{M} '-]+$/u.test(value) && /\p{L}/u.test(value);
}

export function validDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/.exec(value);
  if (!match) return false;
  const month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ").indexOf(match[2]);
  return month >= 0 && Number(match[1]) > 0 && Number(match[1]) <= new Date(Date.UTC(Number(match[3]), month + 1, 0)).getUTCDate();
}

function named(value: unknown): value is NamedBuild {
  return isRecord(value) && typeof value.version === "string" && versionParts(value.version) !== null &&
    isChannel(value.type) && typeof value.commit === "string" && /^[a-f0-9]{40}$/.test(value.commit) &&
    validName(value.series) && validName(value.release) && validName(value.build);
}

export function isHarnessIdentity(value: unknown): value is HarnessIdentity {
  return named(value) && Object.keys(value).length === 7 && "tag" in value && value.tag === tagOf(value);
}

export function isChangeEntry(value: unknown): value is ChangeEntry {
  return isRecord(value) && Object.keys(value).length === 5 && typeof value.version === "string" &&
    versionParts(value.version) !== null && isChannel(value.type) && validDate(value.date) && validName(value.build) &&
    Array.isArray(value.sections) && value.sections.length > 0 && value.sections.every((part: unknown) =>
      isRecord(part) && Object.keys(part).length === 2 && typeof part.kind === "string" &&
      ["added", "changed", "mended", "upgrade", "host", "text"].includes(part.kind) &&
      typeof part.text === "string" && part.text.trim() !== "");
}

function history(value: unknown, current: NamedBuild): value is History {
  if (!Array.isArray(value) || !value.every(isChangeEntry) || !value.length) return false;
  return value[0].build === current.build && compareVersions(value[0], current) === 0 &&
    value.every((item, i) => i === 0 || compareVersions(value[i - 1], item) === 1);
}

/** The header alone permits a pages/server comparison. Decoding does not authenticate its source. */
export function decodeHeader(value: unknown, id: string): Identified | Unavailable {
  if (isRecord(value) && value.state === "verified" && value.id === id && /^[a-f0-9]{8,40}$/.test(id)) {
    const identity = value.identity;
    if (named(identity) && Object.keys(identity).length === 7 && identity.commit.startsWith(id) &&
        "harness" in identity && isHarnessIdentity(identity.harness)) {
      return deepFreeze({ state: "verified", id, identity: { ...identity, harness: identity.harness } });
    }
  }
  return Object.freeze({ state: "unverified", id });
}

/** Decode only after checking the statement or from the application's own stamp. */
export function decodeBuild(value: unknown, id: string): BuildRead {
  const header = decodeHeader(value, id);
  if (header.state !== "verified") return header;
  if (!isRecord(value) || !history(value.engine, header.identity) || !history(value.harness, header.identity.harness)) {
    return Object.freeze({ state: "unverified", id });
  }
  return deepFreeze({ ...header, engine: value.engine, harness: value.harness });
}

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

export function verifySource(root: string, repo: string, commit: string, tag: string, tagObject: string) {
  const installed = join(root, "node_modules", "rp-harness");
  if (realpathSync(installed) !== installed || !lstatSync(installed).isDirectory() ||
      !isAbsolute(repo) || realpathSync(repo).startsWith(installed)) throw new Error("rp-harness installation");
  const ref = "refs/tags/" + tag;
  if (git(repo, "replace", "-l") || git(repo, "rev-parse", "--verify", ref) !== tagObject ||
      git(repo, "rev-parse", "--verify", ref + "^{commit}") !== commit ||
      !git(repo, "cat-file", "tag", tagObject).startsWith("object " + commit + "\ntype commit\ntag " + tag + "\n")) {
    throw new Error("rp-harness tag");
  }

  // A matching install label is insufficient. Check each file against its Git
  // blob, including ancillary files, and reject links, omissions and extras.
  const expected = new Map<string, string>();
  for (const entry of git(repo, "ls-tree", "-rz", commit).split("\0")) {
    if (!entry) continue;
    const match = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/s.exec(entry);
    if (!match) throw new Error("rp-harness tree");
    expected.set(match[2], match[1]);
  }
  const seen = new Set<string>();
  for (const file of readdirSync(installed, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    const absolute = join(file.parentPath, file.name);
    const name = relative(installed, absolute).replaceAll("\\", "/");
    if (!file.isFile()) throw new Error("rp-harness contents");
    if (name === ".bun-tag") continue;
    const blob = expected.get(name);
    if (!blob) throw new Error("rp-harness contents");
    const bytes = readFileSync(absolute);
    const actual = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
    if (actual !== blob) throw new Error("rp-harness source: " + name);
    seen.add(name);
  }
  if (seen.size !== expected.size ||
      read(installed, ".bun-tag").trim() !== "TheLiquorPriest-RPHarness-" + commit.slice(0, 7)) {
    throw new Error("rp-harness source");
  }
  const pkg = JSON.parse(read(installed, "package.json"));
  const entry = pkg.exports["./contracts"];
  const path = join(installed, typeof entry === "string" ? entry : entry.default);
  if (!seen.has(relative(installed, path).replaceAll("\\", "/")) ||
      Bun.resolveSync("rp-harness/contracts", import.meta.dir) !== path ||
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
