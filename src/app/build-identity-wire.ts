import { historyPage, type BuildRead, type MatchedBuild } from "../shared/build-identity";
import { sha256 } from "./build-statement";
import { type Infer, RouteError, shape } from "./routes";

const T = shape.text();
const version = { version: T, type: shape.oneOf("alpha", "beta", "rc", "stable"), build: T };
const named = { ...version, commit: T, series: T, release: T };
const identity = shape.object({ ...named, harness: shape.object({ ...named, tag: T }) });
const slot = shape.union(
  shape.object({ state: shape.literal("verified"), id: T, identity, key: T }),
  shape.object({ state: shape.oneOf("unknown", "unverified"), id: shape.nullable(T) }),
);
export const buildSlots = shape.object({ running: slot, disk: slot, extension: slot, waiting: slot });
export type BuildSlots = Infer<typeof buildSlots>;

export const changes = shape.page(shape.object({
  ...version, date: T,
  sections: shape.list(shape.object({
    kind: shape.oneOf("added", "changed", "mended", "upgrade", "host", "text"), text: T,
  }), { readonly: true }),
}));

/** Only the four current slots can supply pages. Recreate this lookup for
 * each read so neither a short id collision nor a previous slot grants access. */
export function selection() {
  const known = new Map<string, MatchedBuild>();
  return {
    slot(name: keyof BuildSlots, value: BuildRead, revision: string): Infer<typeof slot> {
      if (value.state !== "verified") return { state: value.state, id: value.id };
      const key = sha256(JSON.stringify([name, value.id, value.identity, revision]));
      known.set(key, value);
      return { state: "verified", id: value.id, identity: value.identity, key };
    },
    page(build: string, project: "engine" | "harness", after?: string) {
      const value = known.get(build);
      if (!value) throw new RouteError(404, "Build unavailable.");
      const prefix = build + "/";
      const page = after === undefined || after.startsWith(prefix)
        ? historyPage(value, project, after?.slice(prefix.length)) : null;
      if (!page) throw new RouteError(400, "Invalid cursor.");
      return { items: [page.entry], next: page.next === null ? null : prefix + page.next };
    },
  };
}
