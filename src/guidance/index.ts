// CORE §§1.3, 2.2, 4.4, 7.1 and 11.1. Shipped guidance stays on disk.
// Only the three writable levels participate in the artifact ledger.
import { arr, bool, int, map, nullable, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { compileMacro, sha256 } from "../macros/parser/cache";
import type { Span, TemplateNode } from "../macros/parser/ast";
import { defineSyncOp } from "../supervisor/planes";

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
  refId: id, worldId: id, sourceKind: oneOf(["preset", "loom_item", "lumia_item", "imported_codex", "legacy_regex_pcre"]),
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
    const path = artifact.relPath;
    if (path.includes("..") || /[\\:\x00-\x1f]/.test(path) || path.split("/").some(part => !part.trim() || part === ".")) {
      throw new TypeError("Guidance needs a safe relative path");
    }
    // Preserve Markdown indentation, trailing spaces and final line breaks.
    const content = artifact.content.replace(/\r\n?/g, "\n");
    return { ...artifact, content, sha256: sha256(content) };
  },
});

// Accept only the explicit Company names and their §7.1 wire roles.
const company = new Set([
  "Author", "Co-Writer", "GM", "Co-GM", "Narrator", "Editor", "Keeper", "Clerk", "Director", "Referee", "Workshop Architect",
  "author", "co-writer", "gm", "co-gm", "narrator", "editor", "keeper", "clerk", "director", "referee", "workshop",
]);

function secretSpans(nodes: readonly TemplateNode[], spans: Span[]) {
  for (const node of nodes) {
    if (node.kind === "secret") spans.push(node);
    if (node.kind === "if") {
      secretSpans(node.yes, spans);
      secretSpans(node.no, spans);
    }
  }
}

function publicWorld(content: string): string {
  // Resolve both kinds of ranges against the original text. Removing one
  // language first could erase the opening delimiter of an overlapping span.
  const hidden: Span[] = [];
  if (content.includes("{{")) secretSpans(compileMacro(content).nodes, hidden);
  let depth = 0, start = 0;
  for (const mark of content.matchAll(/<!--\s*(\/?)gm-only\b(\s*-->)?/gi)) {
    if (!mark[1]) {
      if (depth++ === 0) start = mark.index;
    } else if (depth && mark[2] && --depth === 0) {
      hidden.push({ start, end: mark.index + mark[0].length });
    }
  }
  if (depth) hidden.push({ start, end: content.length });
  let offset = 0, result = "";
  for (const span of hidden.sort((a, b) => a.start - b.start)) {
    if (span.start > offset) result += content.slice(offset, span.start);
    offset = Math.max(offset, span.end);
  }
  result += content.slice(offset);
  // An invalid conditional can discard a subtree from the compiled AST.
  // Never publish text after an opener left without an authoritative range.
  const unresolved = result.search(/\{\{-?\s*#\s*secret/i);
  return unresolved < 0 ? result : result.slice(0, unresolved);
}

export const stripWorldGuidanceMembraneOp = defineSyncOp({
  name: "guidance.stripWorldMembrane", plane: "control-main", maxSyncCpuMs: 2,
  inputSchema: obj({ actorRole: opt(str()), content: str() }),
  fn(_, { actorRole, content }) {
    return actorRole !== undefined && company.has(actorRole) ? content : publicWorld(content);
  },
});
