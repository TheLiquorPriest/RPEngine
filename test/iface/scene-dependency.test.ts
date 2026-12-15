import { expect, test } from "bun:test";
import type { ToolCtx } from "rp-harness/contract";
import { sceneDependency } from "../../src/iface/scene-dependency";
import { dependencyToolCall } from "../../src/turn/dependency-routes";
import { fixture, edge, signal, target } from "../turn/dependencies-fixture";

test("scene_dependency requires effective files, an executive grant and the original checkpoint", async () => {
  const f = await fixture();
  const call = dependencyToolCall({ tool: async () => f.host });
  const intent = f.admit(edge, "invocation");
  const ctx: ToolCtx = {
    scope: f.cut.scope, callId: "call", run: f.cut.run, right: "yes", signal,
    agent: { id: "lead", definition: "author" }, onUpdate() {},
    admission: { invocation: "call", scope: f.cut.scope, op: intent.op, work: intent.origin,
      basis: intent.basis, intents: [intent], approvals: [], fences: [] },
  };
  const keys = ["invalid", "forbidden", "stale", "conflict", "unavailable", "saved", "list", "item"];
  let lines = "";
  const tool = await sceneDependency({ read: async (kind, name, agent) => {
    if (kind === "tools" && name === "scene_dependency") return name;
    if (kind === "prompts" && name === "turns-answers" && agent === "author") return lines;
  } }, call);
  expect(await sceneDependency({ read: async () => undefined }, call)).toBeUndefined();
  expect(tool!.admission).toEqual({ actions: ["scene_dependency"], recovery: "receipt" });
  expect((await tool!.run(edge, ctx)).error).toBeTrue();
  expect(f.facts.wakes).toHaveLength(0);
  lines = "---\nformat: lines\n---\n" + keys.map(k => "dependency_" + k + ": " + k + " {{id}}").join("\n");
  for (const refused of [
    { ...ctx, admission: undefined }, { ...ctx, right: "no" }, { ...ctx, run: "elsewhere" },
    { ...ctx, admission: { ...ctx.admission!, intents: [] } },
  ]) expect((await tool!.run(edge, refused)).error).toBeTrue();
  expect((await tool!.run({ ...edge, op: "other" }, ctx)).error).toBeTrue();
  expect((await tool!.run({ ...edge, sourceRefs: ["other"] }, ctx)).error).toBeTrue();
  f.facts.authorized = false;
  expect((await tool!.run(edge, ctx)).error).toBeTrue();
  expect(f.facts.wakes).toHaveLength(0);
  f.facts.authorized = true;
  expect((await tool!.run(edge, ctx)).content).toEqual([{ type: "text", text: "saved intercept" }]);
  expect((await tool!.run(edge, ctx)).error).toBeUndefined();
  expect(f.facts.wakes).toHaveLength(1);
  const query = { ...target, action: "list" };
  expect((await tool!.run(query, ctx)).content).toContainEqual({ type: "text", text: "item intercept" });
  f.facts.disclosed = false;
  expect(JSON.stringify((await tool!.run(query, ctx)).content)).not.toContain("intercept");
});
