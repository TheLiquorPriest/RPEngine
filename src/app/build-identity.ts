// Runtime identity (§5.8). Call on a trusted source or fetched folder with an independently
// stated hash. No execution, path from a request, or cache surviving a swap.
import { decodeBuild, type BuildRead } from "../shared/build-identity";
import { isRecord } from "../shared/json";
import { verifyBuild } from "./build-statement";

export { runningBuild } from "./build-identity-running";

export async function readBuild(dir: string, id: string | null, stated: string | null): Promise<BuildRead> {
  if (!id) return Object.freeze({ state: "unknown", id });
  const refused: BuildRead = Object.freeze({ state: "unverified", id });
  if (!stated || !/^[0-9a-f]{64}$/i.test(stated)) return refused;
  try {
    const assets = new Map<string, string>();
    const verified = await verifyBuild(dir, stated, assets);
    if ("refused" in verified || verified.statement.build !== id || !verified.statement.files["rpe.js"]) return refused;
    if (!assets.has("ui/_runtime/identity.json")) return Object.freeze({ state: "unknown", id });
    const read = (file: string): unknown => JSON.parse(assets.get("ui/_runtime/" + file + ".json") ?? "null");
    const header = read("identity");
    if (!isRecord(header)) return refused;
    return decodeBuild({ ...header, engine: read("engine"), harness: read("harness") }, id);
  } catch {
    return refused;
  }
}
