// CORE §§1.3, 2.2, 4.4, 7.1 and 11.1. Shipped guidance stays on disk.
// Only the three writable levels participate in the artifact ledger.
import { arr, bool, int, map, nullable, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { sha256 } from "../macros/parser/cache";
import { publicWorld } from "./world";
import { defineSyncOp } from "../supervisor/planes";
import { companyRole } from "./studio";
import { safePath } from "./artifacts";
export { guidanceOverlayOp } from "./overlay";
export { validateZoneSectionId as normalizeZoneSectionId } from "./studio";

const sequence = int({ minimum: 0 });
const id = str({ minLength: 1 });
const digest = str({ pattern: "^[0-9a-fA-F]{64}$" });
export const GuidanceArtifactSchema = obj({
  artifactId: opt(id), layer: oneOf(["global", "world", "branch"]),
  worldId: opt(str()), branchId: opt(str()), stateSeq: opt(sequence),
  relPath: str({ minLength: 1 }), mode: oneOf(["replace", "append"]), offFlag: bool(),
  content: str(), baseShippedSha256: opt(nullable(digest)), deleted: opt(bool()), updatedAt: opt(sequence),
});
export type GuidanceArtifact = Static<typeof GuidanceArtifactSchema>;

export const ImportedReferenceSchema = obj({
  refId: id, worldId: id, sourceKind: oneOf(["preset", "loom_item", "lumia_item", "imported_codex", "legacy_regex_pcre", "legacy_regex_prompt"]),
  title: str(), category: str(), contentMd: str(), metadata: map(unknown()), createdAt: sequence,
});
export type ImportedReference = Static<typeof ImportedReferenceSchema>;

export const DisplayStyleRuleSchema = obj({
  worldId: id, branchId: str(), ruleId: id, stateSeq: sequence, label: str(), pattern: str(), flags: str(),
  replacementTemplate: str(), placement: arr(str()), minDepth: nullable(int()), maxDepth: nullable(int()),
  trimStrings: arr(str()), enabled: bool(), deleted: bool(),
  engineStatus: oneOf(["active_re2", "needs_re2_rewrite", "needs_craft_migration", "retired_tag_stripper"]),
});
export type DisplayStyleRule = Static<typeof DisplayStyleRuleSchema>;

export const validateGuidanceArtifactOp = defineSyncOp({
  name: "guidance.validateArtifact", plane: "control-main", maxSyncCpuMs: 2,
  inputSchema: GuidanceArtifactSchema,
  fn(_, artifact) {
    if (!safePath(artifact.relPath)) {
      throw new TypeError("Guidance needs a safe relative path");
    }
    // Preserve Markdown indentation, trailing spaces and final line breaks.
    const content = artifact.content.replace(/\r\n?/g, "\n");
    return { ...artifact, content, sha256: sha256(content) };
  },
});

export const stripWorldGuidanceMembraneOp = defineSyncOp({
  name: "guidance.stripWorldMembrane", plane: "control-main", maxSyncCpuMs: 2,
  inputSchema: obj({ actorRole: opt(str()), content: str() }),
  fn(_, { actorRole, content }) {
    return companyRole(actorRole) ? content : publicWorld(content);
  },
});
