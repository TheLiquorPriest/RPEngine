// The Assistant's `rulefiles` family: the rules as the Rules page shows and switches them (`src/turn/rules-routes.ts`, and the Files
// routes' own rule switch): every rule of a chat's stack with whether it is in force and why not, the facts a trigger can name, the
// log of firings, a rule run against a past turn, and a rule switched on or off. The family is named for what it reads and switches;
// RPE's `rules` family (the tabletop rule set) is another thing and is not touched. A rule or `hooks.yml` is written through the user's
// own files (`yourfiles`), as the Files page writes it.

import type { JsonValue } from "rp-harness/contract";
import { JoinedTurnError } from "../../store";
import { TEXT, WHOLE, YES_NO } from "../../iface/kit";
import type { TreeFilesService } from "../../tree";
import { rulesReads } from "../../turn/rules-routes";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The Files routes' own switching of a rule, which the tree gives. */
    ruleSwitch: Pick<TreeFilesService, "switchRule">;
  }
}

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The chat whose stack is read: the chat's at its levels, the shipped and global levels at the global one. */
function viewOf(call: AssistantCall): string | null {
  return call.level === "chat" || call.level === "character" ? call.chat : null;
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

export const family: AssistantFamily = {
  name: "rulefiles",
  tools: [
    {
      name: "rules_list",
      tier: "read",
      at: "level",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const found = await rulesReads(call.deps.turns()).list(call.scope.user, viewOf(call));
        const reply = call.reply();
        if (found.rules.length === 0) return reply.line("rules_none");
        return reply.line("rules_listed", { n: found.rules.length, one: found.rules.length === 1 }).data(plain(found));
      },
    },
    {
      name: "rule_facts",
      tier: "read",
      at: "level",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const chat = viewOf(call);
        const found = await rulesReads(call.deps.turns()).facts(call.scope.user, chat);
        return call.reply().line("facts_listed", { n: found.facts.length, one: found.facts.length === 1, valued: chat !== null }).data({ chat, facts: plain(found.facts) });
      },
    },
    {
      name: "rule_firings",
      tier: "read",
      at: "chat",
      properties: { rule: TEXT, limit: WHOLE, cursor: TEXT },
      required: [],
      example: { rule: "keep-the-ledger", limit: 20 },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const rule = text(args.rule);
          const cursor = text(args.cursor);
          const limit = typeof args.limit === "number" ? args.limit : undefined;
          const page = await rulesReads(call.deps.turns()).firings(call.scope.user, chat, { ...(rule === "" ? {} : { rule }), ...(limit === undefined ? {} : { limit }), ...(cursor === "" ? {} : { cursor }) });
          const reply = call.reply();
          if (page.items.length === 0) return reply.line("firings_none", { rule, named: rule !== "" });
          return reply.line("firings_listed", { n: page.items.length, one: page.items.length === 1, more: page.next !== null }).data({ chat, items: plain(page.items), next: page.next });
        });
      },
    },
    {
      name: "rule_test",
      tier: "read",
      at: "chat",
      properties: { rule: TEXT, turn: TEXT },
      required: ["rule", "turn"],
      example: { rule: "keep-the-ledger", turn: "turn-1" },
      async run(args, call) {
        const chat = chatOf(call);
        const rule = text(args.rule);
        const turn = text(args.turn);
        try {
          return await refusing(call, async () => {
            const tested = await rulesReads(call.deps.turns()).test(call.scope.user, chat, rule, turn);
            const reply = call.reply();
            return (tested.fired ? reply.line("rule_fired", { rule, turn }) : reply.line("rule_not_fired", { rule, turn })).data({ chat, test: plain(tested) });
          });
        } catch (error) {
          // A turn joined to another is answered as the page's route answers it: with the turn it joined, which is the one to test against.
          if (error instanceof JoinedTurnError) return call.reply().line("turn_joined", { turn: error.turn, joined: error.joined }).data({ turn: error.turn, joined: error.joined }).fail();
          throw error;
        }
      },
    },
    {
      name: "rule_switch",
      tier: "write",
      at: "level",
      properties: { rule: TEXT, on: YES_NO },
      required: ["rule", "on"],
      example: { rule: "keep-the-ledger", on: false, level: "chat" },
      async run(args, call) {
        const service = call.deps.services.ruleSwitch;
        if (service === undefined) return call.reply().line("not_given").fail();
        const level = call.level;
        // The Files page's switch is a name in the `stack.off` list of the chat's config or the global one.
        if (level !== "chat" && level !== "global") return call.reply().line("switch_level", { level: level ?? "" }).fail();
        const name = text(args.rule);
        const on = args.on === true;
        return await refusing(call, async () => {
          const rule = await service.switchRule(call.scope.user, name, { on, level, chat: call.chat });
          const reply = call.reply().line(on ? "rule_switched_on" : "rule_switched_off", { rule: rule.name, level, inForce: rule.inForce, why: rule.why ?? "" });
          if (on && !rule.inForce) reply.line("rule_still_out", { rule: rule.name, why: rule.why ?? "" });
          if (!on && rule.inForce) reply.line("rule_still_in", { rule: rule.name });
          reply.data({ rule: plain(rule), level, chat: call.chat });
          // The page has no Undo of it: switching the rule the other way at the same level puts it back.
          return receipt(reply, { changed: [`${level}:rules/${rule.name}`], changes: [] });
        });
      },
    },
  ],
};
