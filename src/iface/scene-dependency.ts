// §5.continuity. Tool text follows the effective definition. Only the trusted
// host receives Pi admission metadata and decides whether a choice is allowed.
import type { HostTool, ToolCtx, ToolResult } from "../shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { DependencyFailure, DependencyPage, DependencyView } from "../shared/api/dependencies";
import { type GuidanceFiles, Lines, toolText } from "./texts";

export type SceneDependencyCall = (args: JsonValue, ctx: ToolCtx) => Promise<
  DependencyPage | { saved: DependencyView } | { failure: DependencyFailure }
>;

function fields(item: DependencyView) {
  const { id, scene, beat, consumingInput, assignment, piece, attempt, version, stage, mode,
    minimum, reasonRef, decisionRev, state, request, waitMs } = item;
  return { id, scene, beat, consumingInput, assignment, piece, attempt, version, stage, mode,
    minimum, reasonRef, decisionRev, state, request: request ?? "", waitMs, owner: item.owner,
    sourceRefs: item.sourceRefs, repair: item.repair, result: item.result ?? "", freshness: item.freshness,
    backgroundMs: item.backgroundMs, inputToReleaseMs: item.inputToReleaseMs };
}

export async function sceneDependency(files: GuidanceFiles, call: SceneDependencyCall): Promise<HostTool | undefined> {
  const name = "scene_dependency";
  const text = await files.read("tools", name);
  if (!text) return undefined;
  const parsed = toolText(text, name);
  if (!parsed.description || parsed.problem) return undefined;
  const properties: JsonObject = {};
  const choices: Record<string, string[]> = {
    action: ["list", "set", "reconsider"], choice: ["add", "change", "drop"], stage: ["draft", "release"],
    mode: ["required", "reference", "optional"], minimum: ["result", "request-visible", "transport", "response", "acknowledged"],
  };
  for (const key of ["action", "scene", "beat", "consumingInput", "cursor", "id", "reasonRef", "sourceRefs",
    "assignment", "piece", "attempt", "version", "stage", "mode", "minimum", "choice", "expectedRev"]) {
    const value: JsonObject = key === "sourceRefs" ? { type: "array", items: { type: "string" }, minItems: 1 } : { type: "string" };
    if (choices[key]) value.enum = choices[key];
    if (!parsed.arguments[key]) return undefined;
    value.description = parsed.arguments[key];
    properties[key] = value;
  }
  return {
    name, family: "turn", tier: "write", right: "reply.release",
    admission: { actions: ["scene_dependency"], recovery: "receipt" },
    description: parsed.description,
    parameters: { type: "object", properties, required: ["action", "scene", "beat", "consumingInput"], additionalProperties: false },
    async run(args, ctx): Promise<ToolResult> {
      const part = await files.read("prompts", "turns-answers", ctx.agent.definition);
      if (!part) return { error: true, content: [] };
      const lines = Lines.parse(part, "turns-answers");
      const needed = ["invalid", "forbidden", "stale", "conflict", "unavailable", "list", "item", "saved"];
      if (needed.some(key => !lines.source.get("dependency_" + key))) return { error: true, content: [] };
      const reply = await call(args, ctx);
      const words = "failure" in reply ? [lines.line("dependency_" + reply.failure)]
        : "saved" in reply ? [lines.line("dependency_saved", fields(reply.saved))]
        : [lines.line("dependency_list", { count: reply.items.length, next: reply.next ?? "" }),
          ...reply.items.map(item => lines.line("dependency_item", fields(item)))];
      const content: ToolResult["content"] = [];
      for (const text of words) if (text) content.push({ type: "text", text });
      return "failure" in reply ? { error: true, content } : { content };
    },
  };
}
