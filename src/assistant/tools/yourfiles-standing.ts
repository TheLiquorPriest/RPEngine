// The second file of the Assistant's `yourfiles` family (`yourfiles.ts` lists these tools with its own): what stands over the user's files
// and not in them. A name switched off or on, a file pinned for an agent, a prompt part as it renders, the stack an agent gets, "Apply
// now", and the agents' suggestions answered as the Files page answers them. Each calls the service the page's routes call
// (`src/tree/service.ts`). Words: `.tools/<tool>.md`, `.tools/yourfiles.md`, `.prompts/yourfiles-answers.md`.

import type { JsonObject } from "rp-harness/contracts";
import type { AgentWay, RunAs } from "../../app/host-contracts";
import { AGENT_WAYS } from "../../agents/inspect";
import { oneOf, TEXT, WHOLE, YES_NO } from "../../iface/kit";
import type { TreeSuggestion } from "../../tree/suggestions";
import { type AssistantSpec, receipt } from "../kit";
import { acting, changesOf, flagOf, jsonOf, slimEntry, textOf, wholeOf } from "./yourfiles-support";

/** A suggestion as the model reads it: who made it, for which file, the text proposed and why, and where it stands. */
function suggestionOf(s: TreeSuggestion): JsonObject {
  return { id: s.id, chat: s.chat, turn: s.turn, agent: jsonOf(s.agent), path: s.path, text: s.text, reason: s.reason, at: s.at, state: s.state, decided: s.decided };
}

function stateOf(value: string | undefined): TreeSuggestion["state"] | undefined {
  return value === "open" || value === "accepted" || value === "dismissed" ? value : undefined;
}

const fileSwitch: AssistantSpec = {
  name: "file_switch",
  tier: "write",
  at: "level",
  properties: { path: TEXT, off: YES_NO, hook: TEXT },
  required: ["path", "off"],
  example: { path: "@shipped/.rules/continuity.md", off: true, level: "chat" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const off = flagOf(args, "off");
      const hook = textOf(args, "hook");
      const switched = await files.switchName(call.scope.user, { chat: call.chat, path: textOf(args, "path") ?? "", level: call.level ?? "global", off, ...(hook === undefined ? {} : { hook }) });
      const every = switched.level === "global";
      return receipt(call.reply().line("file_switched", { path: switched.path, level: switched.level, off, every }).data({ path: switched.path, level: switched.level, off, ...(switched.file === null ? {} : { file: slimEntry(switched.file) }) }), { changed: [switched.path], changes: [] });
    });
  },
};

const filePin: AssistantSpec = {
  name: "file_pin",
  tier: "write",
  at: "level",
  properties: { path: TEXT, agent: TEXT, pinned: YES_NO },
  required: ["path", "agent"],
  example: { path: "@global/notes/voice.md", agent: "gm", level: "chat" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const agent = textOf(args, "agent") ?? "";
      const pinned = args.pinned !== false;
      const done = await files.pin(call.scope.user, { chat: call.chat, path: textOf(args, "path") ?? "", level: call.level ?? "global", agent, pinned });
      const every = done.level === "global";
      return receipt(call.reply().line("file_pinned", { path: done.path, level: done.level, agent, pinned, every }).data({ path: done.path, level: done.level, agent, pinned, ...(done.file === null ? {} : { file: slimEntry(done.file) }) }), { changed: [done.path], changes: [] });
    });
  },
};

const filePreview: AssistantSpec = {
  name: "file_preview",
  tier: "read",
  replay: "safe",
  at: "level",
  properties: { path: TEXT, text: TEXT },
  required: ["path"],
  example: { path: "@shipped/.prompts/briefing.md" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const text = textOf(args, "text");
      const shown = await files.preview(call.scope.user, { chat: call.chat, path: textOf(args, "path") ?? "", ...(text === undefined ? {} : { text }) });
      return call
        .reply()
        .line("part_previewed", { kind: shown.kind, name: shown.name, drafted: text !== undefined, n_missing: shown.missing.length, n_problems: shown.problems.length, has_text: shown.text !== undefined })
        .data(jsonOf(shown));
    });
  },
};

const agentStack: AssistantSpec = {
  name: "agent_stack",
  tier: "read",
  replay: "safe",
  at: "level",
  properties: { agent: TEXT, as: oneOf(AGENT_WAYS), for: TEXT },
  required: ["agent"],
  example: { agent: "gm" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const rawAs = textOf(args, "as")?.trim() ?? "";
      const rawFor = textOf(args, "for")?.trim() ?? "";
      const way = rawAs !== "" && (AGENT_WAYS as readonly string[]).includes(rawAs) ? (rawAs as AgentWay) : undefined;
      const purpose = rawFor !== "" ? rawFor : undefined;
      const run: RunAs | undefined = way !== undefined || purpose !== undefined ? { ...(way !== undefined ? { ways: [way] } : {}), ...(purpose !== undefined ? { purpose } : {}) } : undefined;
      const stack = await files.stack(call.scope.user, { chat: call.chat, agent: textOf(args, "agent") ?? "", ...(run === undefined ? {} : { run }) });
      return call
        .reply()
        .line("agent_stacked", { agent: stack.agent, n_parts: stack.parts.length, one_part: stack.parts.length === 1, n_handed: stack.handed.length, one_handed: stack.handed.length === 1, of_chat: call.chat !== null })
        .data(jsonOf({ ...stack, ...(run === undefined ? {} : { scenario: run }) }));
    });
  },
};

const filesApply: AssistantSpec = {
  name: "files_apply",
  tier: "write",
  at: "chat",
  properties: {},
  required: [],
  example: {},
  async run(_args, call) {
    return await acting(call, async (files) => {
      const applied = await files.apply(call.scope.user, call.chat ?? "");
      const reply = call.reply();
      if (applied.session === null) return receipt(reply.line("files_apply_none").data({ session: null }), { changed: [], changes: [] });
      return receipt(reply.line("files_applied", { session: applied.session }).data({ session: applied.session }), { changed: [applied.session], changes: [] });
    });
  },
};

const suggestionsList: AssistantSpec = {
  name: "suggestions_list",
  tier: "read",
  replay: "safe",
  properties: { chat: TEXT, state: oneOf(["open", "accepted", "dismissed"]) },
  required: [],
  example: { state: "open" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const named = textOf(args, "chat")?.trim();
      const state = stateOf(textOf(args, "state"));
      const { suggestions } = await files.suggestions(call.scope.user, named === undefined || named === "" ? call.chat : named, state);
      const reply = call.reply();
      if (suggestions.length === 0) return reply.line("suggestions_none", { filtered: state !== undefined, state: state ?? "" });
      const listed = suggestions.map((s) => ({ ...suggestionOf(s), changes: changesOf(s.lines).changes, ...(s.level === undefined ? {} : { level: s.level }), levels: s.levels ?? [] }));
      return reply.line("suggestions_listed", { n: listed.length, one: listed.length === 1, filtered: state !== undefined, state: state ?? "" }).data({ suggestions: listed });
    });
  },
};

const suggestionAnswer: AssistantSpec = {
  name: "suggestion_answer",
  tier: "write",
  properties: { id: WHOLE, answer: oneOf(["accept", "dismiss"]), text: TEXT, level: oneOf(["global", "character", "chat"]) },
  required: ["id", "answer"],
  example: { id: 3, answer: "accept" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const id = String(wholeOf(args, "id") ?? "");
      const reply = call.reply();
      if (textOf(args, "answer") === "dismiss") {
        const dismissed = await files.dismiss(call.scope.user, id);
        return receipt(reply.line("suggestion_dismissed", { id, path: dismissed.suggestion?.path ?? "" }).data({ suggestion: dismissed.suggestion === null ? null : suggestionOf(dismissed.suggestion) }), { changed: [`suggestion ${id}`], changes: [] });
      }
      const text = textOf(args, "text");
      const level = textOf(args, "level");
      const accepted = await files.accept(call.scope.user, id, { ...(text === undefined ? {} : { text }), ...(level === "global" || level === "character" || level === "chat" ? { level } : {}) });
      return receipt(reply.line("suggestion_accepted", { id, path: accepted.path, level: accepted.level, edited: text !== undefined }).data({ suggestion: accepted.suggestion === null ? null : suggestionOf(accepted.suggestion), path: accepted.path, level: accepted.level }), { changed: [accepted.path], changes: [] });
    });
  },
};

/** The tools of the family that work on what stands over the files, not on the files: `yourfiles.ts` lists them with its own. */
export const standingTools: readonly AssistantSpec[] = [fileSwitch, filePin, filePreview, agentStack, filesApply, suggestionsList, suggestionAnswer];
