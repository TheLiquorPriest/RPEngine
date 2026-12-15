// Runtime build and history (§5.8). The build id names a particular program. Only a matched
// release has ordered versions. All section bodies are plain text for a text node.
import { deepFreeze, isRecord } from "./json";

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

/** A pages/server comparison needs both projects. Unknown is distinct from a known mismatch. */
export function sameIdentity(a: Identified | Unavailable, b: Identified | Unavailable): boolean | null {
  if (a.state !== "verified" || b.state !== "verified") return null;
  const same = (x: NamedBuild, y: NamedBuild) => x.commit === y.commit && x.version === y.version &&
    x.type === y.type && x.series === y.series && x.release === y.release && x.build === y.build;
  return same(a.identity, b.identity) && same(a.identity.harness, b.identity.harness);
}

/** The candidate's own history, stopping before the running release. Never order by hashes. */
export function upgradeHistory(running: BuildRead, candidate: BuildRead): {
  change: "upgrade" | "rollback" | "same" | "unknown"; entries: History;
} {
  if (running.state !== "verified" || candidate.state !== "verified") return { change: "unknown", entries: [] };
  const order = compareVersions(candidate.identity, running.identity);
  if (order === 1) {
    return { change: "upgrade", entries: candidate.engine.filter(item => compareVersions(item, running.identity) === 1) };
  }
  if (order === -1) return { change: "rollback", entries: [] };
  return { change: order === 0 && sameIdentity(running, candidate) ? "same" : "unknown", entries: [] };
}

/** One entry at a time. A cursor from a different program or project cannot select a page. */
export function historyPage(build: BuildRead, project: "engine" | "harness", cursor?: string) {
  if (build.state !== "verified" || (project !== "engine" && project !== "harness")) return null;
  const entries = build[project];
  const key = (item: ChangeEntry) => [build.identity.commit, project, tagOf(item)].join("/");
  const i = cursor === undefined ? 0 : entries.findIndex(item => key(item) === cursor);
  if (i < 0) return null;
  return { entry: entries[i], next: i + 1 < entries.length ? key(entries[i + 1]) : null };
}
