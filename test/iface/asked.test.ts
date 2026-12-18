// The player is asked once for a call under Confirm (4.108). A tool that writes and names its lane
// (a searchable write, a map write, a roll) is asked about by RPH, before it runs, by that lane, as
// the contract's `HostTool.lane` has it; `world_apply` declares `lanes(args, ctx)` and RPH asks once
// per returned lane before calling `world_apply` with `ctx.permissions`. Each call here runs as RPH
// runs a tool: `lanes` (or `lane`), each lane's setting and approval, then the tool with `permissions`.
// When the player holds back an operation a later one needs, the answer says which was held and why.

import { describe, expect, test } from "bun:test";
import type { ApprovalAnswer, ApprovalAsk, ApprovalsPort, CallPermission, LanePermission, ToolCtx, ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject } from "rp-harness/contracts";
import { dataOf, type Rig, rig, texts, wordsFromFiles } from "./rig";

const SRC = { source: { from: "prose", message: "m-40" } };

/** A stand-in ApprovalsPort recording each `tool:lane` asked and answering immediately with `answer`. */
function confirming(
  answer: ApprovalAnswer | ((ask: ApprovalAsk) => ApprovalAnswer) = { go: true },
  permission: (lane: string) => LanePermission = () => "confirm",
): ApprovalsPort & { questions: string[] } {
  const questions: string[] = [];
  return {
    questions,
    permission: async (_scope, lane) => permission(lane),
    asked: async (_scope, ask) => {
      questions.push(`${ask.tool}:${ask.lane}`);
      return typeof answer === "function" ? answer(ask) : answer;
    },
    settled: async () => undefined,
  };
}

/** A call as RPH runs it: single-lane write tools gated by `tool.lane`, multi-lane write tools by `tool.lanes(args, ctx)` + `ctx.permissions`. */
async function gated(t: Rig, approvals: ApprovalsPort, name: string, args: JsonObject): Promise<ToolResult | null> {
  const tool = t.tools.get(name);
  if (!tool) throw new Error(`no tool ${name}`);
  const scope = { user: "user-a", chat: "chat-a", session: "s-1", turn: t.turn.id };
  const ctx: ToolCtx = { scope, agent: { id: "gm-1", definition: "gm" }, run: "run-1", callId: "call-1", signal: new AbortController().signal, right: "yes", onUpdate: () => undefined };
  if (tool.tier === "write" && tool.lane !== undefined) {
    const setting = await approvals.permission(scope, tool.lane);
    if (setting === "never") return null;
    if (setting === "confirm") {
      const said = await approvals.asked(scope, { id: `ask-${name}-${tool.lane}`, agent: ctx.agent, callId: ctx.callId, tool: name, lane: tool.lane, args, at: 0 });
      if (said !== undefined && !said.go) return null;
    }
    return t.call(name, args);
  }
  if (tool.tier === "write" && tool.lanes !== undefined) {
    const lanes = await tool.lanes(args, ctx);
    const permissions: Record<string, CallPermission> = {};
    for (const one of lanes) {
      const setting = await approvals.permission(scope, one.lane);
      if (setting === "confirm") {
        const answer = await approvals.asked(scope, { id: `ask-${name}-${one.lane}`, agent: ctx.agent, callId: ctx.callId, tool: name, lane: one.lane, args: one.args, at: 0 });
        permissions[one.lane] = { lane: one.lane, setting, ...(answer === undefined ? {} : { answer }) };
      } else {
        permissions[one.lane] = { lane: one.lane, setting };
      }
    }
    return t.call(name, args, undefined, permissions);
  }
  return t.call(name, args);
}

describe("asked once", () => {
  test("under Confirm, a searchable write is asked about once, by its lane, and goes ahead on the player's yes", async () => {
    const approvals = confirming();
    const t = await rig();
    const r = await gated(t, approvals, "item_condition", { item: "knife", delta: -10, ...SRC });
    expect(approvals.questions).toEqual(["item_condition:engine"]);
    expect((dataOf(r as ToolResult).operations as JsonObject[])[0]).toMatchObject({ op: "item_condition", applied: true });
    expect((await t.s.changes(t.turn.id)).length).toBeGreaterThan(0);
  });

  test("under Confirm, a map write is asked about once, by its lane", async () => {
    const approvals = confirming();
    const t = await rig();
    const r = await gated(t, approvals, "map_lay", { place: "The Far Road", width: 12, height: 8, ...SRC });
    expect(approvals.questions).toEqual(["map_lay:engine"]);
    expect((dataOf(r as ToolResult).operations as JsonObject[])[0]?.applied).toBe(true);
  });

  test("a searchable write the player declines never runs, so nothing is recorded", async () => {
    const approvals = confirming({ go: false, reason: "not now" });
    const t = await rig();
    expect(await gated(t, approvals, "item_condition", { item: "knife", delta: -10, ...SRC })).toBeNull();
    expect(approvals.questions).toEqual(["item_condition:engine"]);
    expect((await t.s.changes(t.turn.id))).toEqual([]);
  });

  test("under Confirm, world_apply declares its lanes once each, asks nothing when unreadable, and runs permitted ops when one lane is refused", async () => {
    const approvals = confirming();
    const t = await rig();
    const r = await gated(t, approvals, "world_apply", { operations: [{ op: "set", at: "bram", key: "mood", value: "calm", ...SRC }, { op: "relate", who: "bram", to: "wren", change: 5, ...SRC }, { op: "move", who: "odile", to: "common_room", ...SRC }] });
    expect(approvals.questions.sort()).toEqual(["world_apply:engine", "world_apply:story"]);
    expect((dataOf(r as ToolResult).operations as JsonObject[]).every((o) => o.applied === true)).toBe(true);

    // Unreadable call: `lanes` returns [] so the player is asked nothing.
    const unreadApprovals = confirming();
    const bad = await gated(t, unreadApprovals, "world_apply", { operations: [{ op: "give", what: "kniff", to: "bram", how: "handed" }] });
    expect(unreadApprovals.questions).toEqual([]);
    expect(bad?.error).toBe(true);

    // Mixed decision: story declined while engine goes ahead -> engine op applies, story op is held back and named.
    const partialApprovals = confirming((ask) => (ask.lane === "story" ? { go: false, reason: "not that bond" } : { go: true }));
    const partial = await gated(t, partialApprovals, "world_apply", { operations: [{ op: "set", at: "bram", key: "mood", value: "alert", ...SRC }, { op: "relate", who: "bram", to: "wren", change: 3, ...SRC }] });
    expect(partial?.error).toBeUndefined();
    const done = dataOf(partial as ToolResult).operations as JsonObject[];
    expect(done.find((o) => o.op === "set")?.applied).toBe(true);
    expect(done.find((o) => o.op === "relate")?.applied).toBe(false);
    expect(texts(partial as ToolResult).some((x) => x.includes("Operation 2 (relate) was not applied") && x.includes("not that bond"))).toBe(true);
    wordsFromFiles(partial as ToolResult);
  });
});

describe("held back", () => {
  const CALL = { operations: [{ op: "spawn", name: "Ines Varga", kind: "character", at: "common_room", ...SRC }, { op: "relate", who: "Ines Varga", to: "bram", change: 5, ...SRC }] };

  test("an operation that needs one the player's setting holds back refuses the call, and the answer says which was held and why", async () => {
    const approvals = confirming({ go: true }, (lane) => (lane === "engine" ? "never" : "auto"));
    const t = await rig();
    const r = (await gated(t, approvals, "world_apply", CALL)) as ToolResult;
    expect(r.error).toBe(true);
    const said = texts(r);
    expect(said.some((x) => x.includes("Operation 2 (relate)") && x.includes("Ines Varga"))).toBe(true);
    expect(said.some((x) => x.includes("Operation 1 (spawn) was not applied") && x.includes("where the player allows no writes"))).toBe(true);
    expect(said.some((x) => x.includes("needs what the player held back"))).toBe(true);
    // Neither sends the agent to make the thing earlier in the call nor to send the same call again: the player's setting would hold it again.
    expect(said.some((x) => x.includes("can be made earlier in this same call") || x.includes("Send the call again"))).toBe(false);
    expect((await t.s.changes(t.turn.id))).toEqual([]);
    wordsFromFiles(r);
  });

  test("an operation that needs one the player declined refuses the call with the player's no and their reason", async () => {
    const approvals = confirming((ask) => (ask.lane === "engine" ? { go: false, reason: "no strangers tonight" } : { go: true }));
    const t = await rig();
    const r = (await gated(t, approvals, "world_apply", CALL)) as ToolResult;
    expect(r.error).toBe(true);
    expect(texts(r).some((x) => x.includes("Operation 1 (spawn) was not applied: the player said no") && x.includes("no strangers tonight"))).toBe(true);
    expect(texts(r).some((x) => x.includes("needs what the player held back"))).toBe(true);
    expect((await t.s.changes(t.turn.id))).toEqual([]);
    wordsFromFiles(r);
  });
});
