// What an area adds to the hooks of the others (STANDALONE-PLAN §4.1): a view an agent is given by
// name, which the turn lane's `views` hook takes from every area, and the lanes of the door to
// Lumiverse, each of which is filled by the area that knows the answer. An area names what it adds in
// its own file (`fills` of its `Area`), so the composition names each area once and no later package
// edits it. The app gathers every area's here when it opens, and the area that owns a hook reads it
// from the app when it is asked.

import type { HostTool } from "../shared/host-contracts";
import type { AgentRef, AttachMoment, RunScope, UserSessionScope } from "./host-contracts";
import type { ChatPreparing } from "../shared/preparing";
import type { Setting } from "./setting-list";
import type { NamedNow } from "./switches";

/**
 * A view an agent is given by name, beyond the turn's own: its text; null for a name that is none of the area's own. A job of no chat asks it too.
 * Told the moment it is asked for (`AttachMoment`): for a standing session's stretch, `moment.stretch` says what the stretch goes on from
 * (`since`, `sinceAt`), so that a view can give what is new since. A hook that takes three arguments stands as it is.
 */
export type ViewHook = (scope: RunScope, agent: AgentRef, ref: string, moment?: AttachMoment) => Promise<string | null>;

/** The host's tools for a run of no chat: a job's (C-23: Build's model jobs) and a talk's, a thread of the Assistant kept at the user's level. */
export type JobToolsHook = (scope: UserSessionScope) => Promise<HostTool[]>;

/** An area's tools for a run of no chat: what it gives a run, and the name of every tool it can give one, from the list it gives them from. */
export interface JobTools {
  readonly give: JobToolsHook;
  readonly names: readonly string[];
}

/**
 * The lanes of the door to Lumiverse that an area fills. The door's own file names each lane, by adding
 * its entry here (`src/adapter/lumiverse/area.ts`), so this file names none of the door's types; a lane
 * no area fills is what the door answers by itself. Only one area fills a lane.
 */
// biome-ignore lint/suspicious/noEmptyInterface: each lane is added by the door's file, which owns its types
export interface DoorFills {}

/**
 * What an area gives the Assistant's tool families (`src/assistant/`): a service the area holds once it is mounted, which a family
 * calls as that area's own routes call it. A family's file names each entry, by adding it here (`declare module`), so this file names
 * none of their types; an entry no area fills is absent, and the family's tool says so. Only one area fills an entry.
 */
// biome-ignore lint/suspicious/noEmptyInterface: each entry is added by the family file that reads it, which owns its types
export interface AssistantServices {}

/** Lists what the user's files name that runs a command or calls out, as the files stand now, so that the registry holds each as waiting before anything reads it; says what the files name now, null where that is not known. */
export type ListFilesHook = () => Promise<NamedNow | null>;

/** Takes on the chat a route names in its path (`/api/v1/chats/:chat/…`) before a route that keeps or changes something of it answers (`takesChat`): a chat Lumiverse does not have is refused in words. */
export type ChatNamedHook = (user: string, chat: string) => Promise<void>;

/** Waits, before any route that names a chat in its path answers, until that chat is ready to be read: while RPE makes a chat's states ready for the build that runs (`src/store/prepare.ts`), a read of it waits, and it is taken next. */
export type ChatReadyHook = (user: string, chat: string) => Promise<void>;

/** How far RPE is with making a chat's states ready for the build that runs (`src/store/prepare.ts`): null where it is not making it ready. Costs nothing: the server asks it of every page's read of a chat. */
export type ChatPreparingHook = (user: string, chat: string) => ChatPreparing | null;

/** What one area adds to the hooks of the others. */
export interface Fills {
  /** A view given to an agent by name, which the turn lane's `views` hook asks of every area in turn. */
  readonly views?: ViewHook;
  /** Tools a run of no chat (a job's, a talk's) is given, with their names, which the turn lane gathers from every area. */
  readonly jobTools?: JobTools;
  /** Looks at the files for what runs a command or calls out, which the app asks before it reads the list of switches. */
  readonly listFiles?: ListFilesHook;
  /** Takes on a chat a route names, which the server asks before every such route answers. One area fills it. */
  readonly chatNamed?: ChatNamedHook;
  /** Waits until a chat a route names is ready to be read, which the server asks before every such route answers. One area fills it. */
  readonly chatReady?: ChatReadyHook;
  /** How far a chat a route names is from ready, which the server tells a page whose read of it waits. The area that fills `chatReady` fills it. */
  readonly chatPreparing?: ChatPreparingHook;
  /** The door's lanes this area fills. */
  readonly door?: DoorFills;
  /** What this area gives the Assistant's tool families. */
  readonly assistant?: Partial<AssistantServices>;
}

/** The hooks as the app holds them, gathered from every area's `fills`. */
export interface Hooks {
  /** Asks each area's view in the order of the areas; the first text is the answer, null where none of them has the name. */
  readonly views: ViewHook;
  /** Every area's tools for a run of no chat (a job's, a talk's), in the order of the areas, and every name among them. */
  readonly jobTools: JobTools;
  /** Every area's look at the files, once each, as the files stand now. */
  readonly listFiles: ListFilesHook;
  /** The one area's taking on of a chat a route names; absent where no area fills it, and nothing is done first. */
  readonly chatNamed?: ChatNamedHook;
  /** The one area's wait for a chat a route names to be ready; absent where no area fills it, and nothing waits. */
  readonly chatReady?: ChatReadyHook;
  /** The same area's word of how far a chat is from ready; absent where no area fills it. */
  readonly chatPreparing?: ChatPreparingHook;
  /** The door's lanes, each as the one area that fills it gave it; a lane no area fills is absent. */
  readonly door: Readonly<DoorFills>;
  /** What the areas give the Assistant's tool families, each entry as the one area that fills it gave it; an entry no area fills is absent. */
  readonly assistant: Readonly<Partial<AssistantServices>>;
}

/** What gathering reads of an area. */
interface Giving {
  readonly name: string;
  readonly fills?: Fills;
  readonly settings?: readonly Setting[];
}

/** Every area's fills as one set of hooks; a lane of the door, an Assistant's service, or the taking on of a chat, that two areas fill is an error that names both. */
export function gatherHooks(areas: readonly Giving[]): Hooks {
  const views: ViewHook[] = [];
  const tools: JobTools[] = [];
  const listers: ListFilesHook[] = [];
  const door: Record<string, unknown> = {};
  const filledBy = new Map<string, string>();
  const assistant: Record<string, unknown> = {};
  const givenBy = new Map<string, string>();
  let chatNamed: { by: string; hook: ChatNamedHook } | null = null;
  let chatReady: { by: string; hook: ChatReadyHook } | null = null;
  let chatPreparing: { by: string; hook: ChatPreparingHook } | null = null;
  for (const area of areas) {
    if (area.fills?.views !== undefined) views.push(area.fills.views);
    if (area.fills?.jobTools !== undefined) tools.push(area.fills.jobTools);
    if (area.fills?.listFiles !== undefined) listers.push(area.fills.listFiles);
    if (area.fills?.chatNamed !== undefined) {
      if (chatNamed !== null) throw new Error(`A chat a route names is taken on by two areas, ${chatNamed.by} and ${area.name}: one area takes it on.`);
      chatNamed = { by: area.name, hook: area.fills.chatNamed };
    }
    if (area.fills?.chatReady !== undefined) {
      if (chatReady !== null) throw new Error(`Whether a chat a route names is ready is waited for by two areas, ${chatReady.by} and ${area.name}: one area waits for it.`);
      chatReady = { by: area.name, hook: area.fills.chatReady };
    }
    if (area.fills?.chatPreparing !== undefined) {
      if (chatPreparing !== null) throw new Error(`How far a chat is from ready is told by two areas, ${chatPreparing.by} and ${area.name}: one area tells it.`);
      chatPreparing = { by: area.name, hook: area.fills.chatPreparing };
    }
    for (const [lane, fill] of Object.entries(area.fills?.door ?? {})) {
      if (fill === undefined) continue;
      const first = filledBy.get(lane);
      if (first !== undefined) throw new Error(`The door's ${lane} lane is filled by two areas, ${first} and ${area.name}: one area fills a lane.`);
      filledBy.set(lane, area.name);
      door[lane] = fill;
    }
    for (const [entry, service] of Object.entries(area.fills?.assistant ?? {})) {
      if (service === undefined) continue;
      const first = givenBy.get(entry);
      if (first !== undefined) throw new Error(`The Assistant's ${entry} is given by two areas, ${first} and ${area.name}: one area gives it.`);
      givenBy.set(entry, area.name);
      assistant[entry] = service;
    }
  }
  return {
    views: async (scope, agent, ref, moment) => {
      for (const view of views) {
        const text = await view(scope, agent, ref, moment);
        if (text !== null) return text;
      }
      return null;
    },
    jobTools: { give: async (scope) => (await Promise.all(tools.map((t) => t.give(scope)))).flat(), names: tools.flatMap((t) => t.names) },
    listFiles: async () => {
      const found = await Promise.all(listers.map((look) => look()));
      const first = found[0];
      // What every area that looks found the files naming; where one could not look, or none did, the list shows what the registry holds.
      if (first === undefined || first === null || !found.every((n) => n !== null && n.user === first.user)) return null;
      return { user: first.user, names: new Set(found.flatMap((n) => (n === null ? [] : [...n.names]))) };
    },
    ...(chatNamed === null ? {} : { chatNamed: chatNamed.hook }),
    ...(chatReady === null ? {} : { chatReady: chatReady.hook }),
    ...(chatPreparing === null ? {} : { chatPreparing: chatPreparing.hook }),
    door: door as DoorFills,
    assistant: assistant as Partial<AssistantServices>,
  };
}

/** The registry: every area's settings, in the order of the areas; a key two areas list (RPH's among them, which one area lists) is an error that names both. */
export function gatherSettings(areas: readonly Giving[]): Setting[] {
  const out: Setting[] = [];
  const listedBy = new Map<string, string>();
  for (const area of areas) {
    for (const def of area.settings ?? []) {
      const first = listedBy.get(def.key);
      if (first !== undefined) throw new Error(`The setting ${def.key} is listed by two areas, ${first} and ${area.name}: one area lists a setting.`);
      listedBy.set(def.key, area.name);
      out.push(def);
    }
  }
  return out;
}
