import { expect, test } from "bun:test";
import type { ToolCtx } from "../../src/shared/host-contracts";
import { sceneDependency } from "../../src/iface/scene-dependency";
import { Lines, shippedTexts, toolText } from "../../src/iface/texts";
import { fixture, edge, signal, target } from "../turn/dependencies-fixture";

test("scene_dependency requires effective files, an executive grant and the original checkpoint", async () => {
  const f = await fixture();
  const { call } = f.mounted;
  const intent = f.admit(edge, "invocation");
  const ctx: ToolCtx = {
    scope: f.cut.scope, callId: "call", run: f.cut.run, right: "yes", signal,
    agent: { id: "lead", definition: "author" }, onUpdate() {},
    admission: { invocation: "call", scope: f.cut.scope, op: intent.op, work: intent.origin,
      basis: intent.basis, intents: [intent], approvals: [], fences: [] },
  };
  const keys = ["invalid", "forbidden", "stale", "conflict", "unavailable", "saved", "list", "item"];
  const files = shippedTexts();
  const tool = await sceneDependency(files, call);
  const source = toolText((await files.read("tools", "scene_dependency"))!, "scene_dependency");
  const lines = Lines.parse((await files.read("prompts", "turns-answers"))!, "turns-answers");
  expect(Object.keys(source.arguments)).toHaveLength(17);
  expect(tool!.description).toBe(source.description);
  expect(tool!.parameters).toMatchObject({ properties: Object.fromEntries(Object.entries(source.arguments)
    .map(([name, description]) => [name, { description }])) });
  expect(await sceneDependency({ read: async () => undefined }, call)).toBeUndefined();
  expect(tool!.admission).toEqual({ actions: ["scene_dependency"], recovery: "receipt" });
  const missing = await sceneDependency({ read: async (kind, name) => kind === "tools" ? files.read(kind, name) : undefined }, call);
  expect((await missing!.run(edge, ctx)).error).toBeTrue();
  expect(f.facts.wakes).toHaveLength(0);
  for (const key of keys) {
    const part = "dependency_" + key;
    expect(lines.source.has(part)).toBeTrue();
    const output = lines.line(part, { ...edge, sourceRefs: ["hint"], count: 1, next: "cursor", owner: "lead", decisionRev: "rev",
      state: "pending", freshness: "current", result: "result", request: "request", waitMs: 5, backgroundMs: 3, inputToReleaseMs: 2, repair: ["wait"] });
    expect(output).toBeTruthy();
    expect(output).not.toContain("{{");
  }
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
  expect(JSON.stringify((await tool!.run(edge, ctx)).content)).toContain("intercept");
  expect((await tool!.run(edge, ctx)).error).toBeUndefined();
  expect(f.facts.wakes).toHaveLength(1);
  const query = { ...target, action: "list" };
  expect((await tool!.run(query, ctx)).error).toBeTrue();
  f.approveList();
  expect(JSON.stringify((await tool!.run(query, ctx)).content)).toContain("intercept");
  f.facts.disclosed = false;
  expect(JSON.stringify((await tool!.run(query, ctx)).content)).not.toContain("intercept");
});
