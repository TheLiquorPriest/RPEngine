// The Assistant (DESIGN-agents item 3): the user's own agent outside the story, in threads that persist (talks), with a tool for what
// each page lets him do. This is the one maker of its tools for a talk, which the turn lane offers beside its own for a talk of a chat,
// and beside the no-chat hook's for a talk of no chat. The families are the files of `tools/`, listed in `tools/list.ts`; how to write
// one is in `kit.ts`. Its settings are registered by `area.ts`.

import type { HostTool } from "../app/host-contracts";
import type { FilesPort } from "rp-harness/contracts";
import type { RunScope } from "../app/host-contracts";
import { portTexts, readConfig } from "../app/config-read";
import type { NumberSettings } from "../app/setting-list";
import { IFACE_SETTING_DEFS } from "../iface/kit";
import { guidanceTexts } from "../turn/texts";
import { type AssistantDeps, familyTools } from "./kit";
import { ASSISTANT_AGENT, ASSISTANT_SETTINGS, type AssistantSettings, DOCS_LUMIVERSE_FOLDER, DOCS_SETTING_DEFS, SERVICE_SETTING_DEFS } from "./settings";
import { FAMILIES } from "./tools/list";

/** What the Assistant's tools of worlds read of the engine's own settings, as the engine's world tools read them. */
const WORLD_DEFS = { worldChars: IFACE_SETTING_DEFS.worldChars, worldListed: IFACE_SETTING_DEFS.worldListed } as const satisfies NumberSettings<"worldChars" | "worldListed">;

export { type AssistantDeps, isTalk, TALK_SESSION } from "./kit";
export { ASSISTANT_SETTINGS } from "./settings";

/** The Assistant's tools for a talk, every family's, worded and set at the thread's levels: a chat's, or the user's own for a talk of no chat. */
export async function assistantTools(deps: AssistantDeps, scope: RunScope, files: FilesPort): Promise<HostTool[]> {
  const at = scope.chat === undefined ? { user: scope.user } : scope;
  const read = readConfig(await portTexts(files, at), deps.app.log, [...ASSISTANT_SETTINGS, ...Object.values(WORLD_DEFS)]);
  const settings: AssistantSettings = { agent: String(read.value(ASSISTANT_AGENT)), lumiverseFolder: String(read.value(DOCS_LUMIVERSE_FOLDER)), ...read.numbers(SERVICE_SETTING_DEFS), ...read.numbers(DOCS_SETTING_DEFS), ...read.numbers(WORLD_DEFS) };
  return await familyTools(FAMILIES, deps, guidanceTexts(files, at, deps.app.log), settings, { company: false });
}

/** The six `turn-reads` tools offered to company agents in a chat (`4.01-means.md` §1.7, `4.01-tasks.md` §4.60 (e)), gated by `right: "sessions.read"` and with figure filtering per `turn.figuresToAgents`. */
export async function turnReadTools(deps: AssistantDeps, scope: RunScope, files: FilesPort): Promise<HostTool[]> {
  const at = scope.chat === undefined ? { user: scope.user } : scope;
  const read = readConfig(await portTexts(files, at), deps.app.log, [...ASSISTANT_SETTINGS, ...Object.values(WORLD_DEFS)]);
  const settings: AssistantSettings = { agent: String(read.value(ASSISTANT_AGENT)), lumiverseFolder: String(read.value(DOCS_LUMIVERSE_FOLDER)), ...read.numbers(SERVICE_SETTING_DEFS), ...read.numbers(DOCS_SETTING_DEFS), ...read.numbers(WORLD_DEFS) };
  return await familyTools(FAMILIES, deps, guidanceTexts(files, at, deps.app.log), settings, { company: true, onlyFamily: "turn-reads" });
}

/** The name of every tool of the Assistant's families, from the families `assistantTools` makes them from, whether in force or not. */
export function assistantToolNames(): string[] {
  return FAMILIES.flatMap((family) => family.tools.map((spec) => spec.name));
}
