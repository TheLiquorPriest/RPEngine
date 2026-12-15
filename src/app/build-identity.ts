// Runtime identity (§5.8). Never run a program or resolve a request as a file.
import { lstatSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { decodeBuild, type BuildRead } from "../shared/build-identity";
import { isRecord } from "../shared/json";
import { APP_FILE, appCopyPlaces, checkedTree, recordedSource } from "./app-copy";
import { sha256 } from "./build-statement";
import { writeWhole } from "./disk";
import { operationRoot } from "./recovery/operation";
import { fragment, safePath } from "./recovery/unit";

export { runningBuild } from "./build-identity-running";

const digest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function stamp(path: string) {
  const s = lstatSync(path, { bigint: true });
  return [s.dev, s.ino, s.ctimeNs, s.size].join("/");
}

export function unavailable(id: string | null): BuildRead {
  return Object.freeze({ state: id ? "unverified" : "unknown", id });
}

/** Check the same tree as the copier. Recheck its file identities synchronously at
 * publication, including files hashed before another slot's read finished. */
async function observe(dir: string, id: string | null, stated: string | null, source = false) {
  const refused = unavailable(id);
  const failure = () => ({ value: refused, revision: "" });
  if (!id || !stated || !digest(stated.toLowerCase())) return failure;
  try {
    const assets = new Map<string, string>();
    const files = new Map<string, string>();
    const result = await checkedTree(dir, stated, source, { assets, observe: path => files.set(path, stamp(path)) });
    if (result.build !== id) return failure;
    const read = (file: string): unknown => JSON.parse(assets.get("ui/_runtime/" + file + ".json") ?? "null");
    const header = read("identity");
    const value: BuildRead = !assets.has("ui/_runtime/identity.json") ? { state: "unknown", id } :
      !isRecord(header) ? refused : decodeBuild({ ...header, engine: read("engine"), harness: read("harness") }, id);
    const revision = sha256(JSON.stringify([result.hash, [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]));
    return () => {
      try {
        for (const [file, before] of files) if (stamp(file) !== before) return failure();
        return { value, revision };
      } catch {
        return failure();
      }
    };
  } catch {
    return failure;
  }
}

export async function readBuild(dir: string, id: string | null, stated: string | null): Promise<BuildRead> {
  return (await observe(dir, id, stated))().value;
}

/** Only digests stated by the extension survive a cold start. This bounded
 * record is for display alone. It never admits a swap or a restart. */
export class BuildEvidence {
  readonly #record: string;
  readonly #places;
  #installed: string | null = null;
  #announced: string | null = null;
  #generation = 0;

  constructor(readonly data: string, readonly source: string) {
    this.#record = join(operationRoot(data), "build-statements.json");
    this.#places = appCopyPlaces(data);
  }

  async start(installed: () => Promise<string | null>) {
    try {
      const saved: unknown = JSON.parse(fragment(this.#record)?.text ?? "null");
      if (!Array.isArray(saved) || saved.length > 2 || !saved.every(digest)) return;
      const current = await installed();
      // The adjacent statement can only select an independently known digest.
      if (current && saved.includes(current)) this.#installed = this.#announced = current;
    } catch {
      // No retained evidence. The stamp of the running application still stands.
    }
  }

  invalidate() {
    this.#generation++;
    this.#announced = null;
  }

  async accepted(hash: string, installed: boolean) {
    if (!digest(hash)) return;
    if (installed) this.#installed = hash;
    this.#announced = hash;
    const accepted = this.#installed && this.#installed !== hash ? [this.#installed, hash] : [hash];
    try {
      safePath(dirname(this.#record), process.getuid?.() ?? -1, true);
      await writeWhole(this.#record, JSON.stringify(accepted));
    } catch {
      // Loss of display history must not change an update decision.
    }
  }

  async read(disk: string | null, extension: string | null, ready: { build: string; hash: string } | null) {
    const generation = this.#generation;
    const stated = this.#announced;
    const waiting = ready && ready.hash === stated ? ready.build : null;
    const p = this.#places;
    const recorded = async () => {
      if (!stated || !extension || basename(this.source) !== APP_FILE) return;
      try {
        safePath(p.source, process.getuid?.() ?? -1);
        const before = stamp(p.source);
        if (await recordedSource(this.data) !== this.source) return;
        safePath(this.source, process.getuid?.() ?? -1);
        const source = await observe(dirname(this.source), extension, stated, true);
        return () => {
          try {
            if (stamp(p.source) === before) return source();
          } catch {}
        };
      } catch {
        return;
      }
    };
    const [installed, registered] = await Promise.all([
      ready ? observe(p.next, waiting, stated) : observe(p.current, disk, this.#installed),
      recorded(),
    ]);
    return () => {
      if (generation !== this.#generation || stated !== this.#announced) return;
      const copy = installed();
      return { disk: copy, extension: registered?.(), waiting: waiting ? copy : undefined, generation };
    };
  }
}
