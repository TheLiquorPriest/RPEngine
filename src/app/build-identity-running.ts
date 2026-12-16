// The running program's own snapshot (§5.8) stays with it across replacement and rollback.
// The bundler defines this identifier only for the app. A source run has no release identity.
import { decodeBuild, type BuildRead } from "../shared/build-identity";

declare const __RPE_RUNTIME__: string;

function embedded(): BuildRead {
  const id = process.env.LRE_BUILD_ID ?? "dev";
  if (typeof __RPE_RUNTIME__ === "undefined") return Object.freeze({ state: "unknown", id });
  try {
    return decodeBuild(JSON.parse(__RPE_RUNTIME__), id);
  } catch {
    return Object.freeze({ state: "unverified", id });
  }
}

export const runningBuild = embedded();
