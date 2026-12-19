// A chat's things, read at its head (plan §14, §15.4; PlanChatUI-P3): the list of what is in play and who
// has it, a thing's page, a person's things, a search by words, and the catalog of types and vehicle
// classes the player's + Add offers. Each is today's pure read (`engine/thing-view.ts`), asked of the
// played world and the state at the chat's head, as RPE's store holds them: the answers are what the
// previous build's `lre.things` gave, and the page's own call file (`ui/kept/calls/things.ts`) takes them
// by the typed route. A chat of another user, or none RPE holds, is none.

import { RouteError, route, shape } from "../app";
import { findThingIds, personThings, thingPage, thingPicks, thingTypes, thingsList } from "../engine/thing-view";
import { playedWorld } from "../engine/places-in-play";
import { readPass } from "../engine/read-pass";
import type { ReadContext } from "../engine/registry";
import type { JsonValue } from "../shared/json";
import type { Store, StoreState } from "../store";
import { stateIn } from "./realities";

/**
 * The context a chat is read in at its head: its played world and its state (the things, and the walk the map panel's dock shows); with
 * `reality`, as it is in that reality, which a page only looks at (`stateIn`).
 */
export async function chatContext(store: Store, user: string, chat: string, reality: string | null = null, snapshot?: () => StoreState): Promise<ReadContext> {
  const s = store.user(user);
  const row = await store.db.get<{ world: string | null; revision: string | null }>('SELECT world, revision FROM chat WHERE "user"=$1 AND id=$2', [user, chat]);
  if (row === null || row.world === null) throw new RouteError(404, `Chat ${chat} plays no world of yours.`);
  const scene = !snapshot && reality === null ? await store.projections.scene(user, chat) : undefined;
  const head = scene ? undefined : snapshot?.() ?? (await s.projectedHead(chat)).state;
  if (head && reality !== null) await store.loadWorld(head.world.revision);
  const state = scene?.world ?? stateIn(head!, chat, reality, store.env.worlds).world;
  const doc = await store.loadWorld(state.revision) ?? (row.revision === null || head && state !== head.world ? undefined : await store.loadWorld(row.revision));
  if (doc === undefined) throw new RouteError(404, `Chat ${chat}'s world is not kept.`);
  return store.env.registry.context(playedWorld(doc, state), state);
}

const answer = shape.json();

/**
 * What the things routes read, as functions, for the parts of RPE that read a chat's things as the page does (the Assistant's tools): each is
 * today's pure read asked of the played world and the state at the chat's head, and the routes call them.
 */
export function thingsOps(store: Store) {
  const read = async <T>(user: string, chat: string, run: (ctx: ReadContext) => T): Promise<JsonValue> => {
    const ctx = await chatContext(store, user, chat);
    return readPass(() => run(ctx)) as unknown as JsonValue;
  };
  return {
    read,
    /** The chat's things at its head: each thing in play with who has it, where it stands and why it is theirs. */
    list: async (user: string, chat: string): Promise<JsonValue> => await read(user, chat, (ctx) => thingsList(ctx)),
    /** The catalog the player's + Add offers: the types of things and the vehicle classes the chat's world has, and the pickers that go with them. */
    types: async (user: string, chat: string): Promise<JsonValue> => await read(user, chat, (ctx) => ({ types: thingTypes(ctx), pick: thingPicks(ctx) })),
    /** The ids of the chat's things that the words name. */
    find: async (user: string, chat: string, words: string): Promise<JsonValue> => await read(user, chat, (ctx) => findThingIds(ctx, words)),
    /** A thing's page: what it is, where it stands, who has it and why, what it holds, its rest and its history (404 for an id that is no thing). */
    thing: async (user: string, chat: string, entity: string): Promise<JsonValue> =>
      await read(user, chat, (ctx) => {
        const thing = thingPage(ctx, entity);
        if (thing === null) throw new RouteError(404, `Chat ${chat} has no thing ${entity}.`);
        return { thing, pick: thingPicks(ctx) };
      }),
    /** A person's things: what they carry, wear and keep, and where each is (404 for an id that is no person). */
    person: async (user: string, chat: string, entity: string): Promise<JsonValue> =>
      await read(user, chat, (ctx) => {
        const person = personThings(ctx, entity);
        if (person === null) throw new RouteError(404, `Chat ${chat} has no person ${entity}.`);
        return { person, pick: thingPicks(ctx) };
      }),
  };
}

/** What the things routes read (`thingsOps`). */
export type ThingsOps = ReturnType<typeof thingsOps>;

export function thingsRoutes(store: Store) {
  const ops = thingsOps(store);
  return [
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/things",
      access: "page",
      group: "state",
      does: "The chat's things at its head: each thing in play with who has it, where it stands and why it is theirs, as the things browser lists them.",
      reply: answer,
      handle: ({ user, params }) => ops.list(user, params.chat),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/things/types",
      access: "page",
      group: "state",
      does: "The catalog the player's + Add offers: the types of things and the vehicle classes the chat's world has, and the pickers that go with them.",
      reply: answer,
      handle: ({ user, params }) => ops.types(user, params.chat),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/things/find",
      access: "page",
      group: "state",
      does: "The ids of the chat's things that the words name.",
      query: { words: shape.text() },
      reply: answer,
      handle: ({ user, params, query }) => ops.find(user, params.chat, query.words),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/things/:entity",
      access: "page",
      group: "state",
      does: "A thing's page: what it is, where it stands, who has it and why, what it holds, its rest and its history; none for an id that is no thing.",
      reply: answer,
      handle: ({ user, params }) => ops.thing(user, params.chat, params.entity),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/people/:entity/things",
      access: "page",
      group: "state",
      does: "A person's things: what they carry, wear and keep, and where each is; none for an id that is no person.",
      reply: answer,
      handle: ({ user, params }) => ops.person(user, params.chat, params.entity),
    }),
  ] as const;
}
