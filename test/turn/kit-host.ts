// RPE as one whole host for the parts of RPH's contract kit that play the harness over a whole host (`standing`, `say`, `windows`):
// RPE's app with every area `compose()` mounts, over a data folder in the kit's place, reading the kit's chat from a stand-in Lumiverse's
// database file. The play seed is laid as RPE lays a user's files: its shipped level is RPH's shipped files with RPE's own laid over them,
// which is what the app lays at its start; its global files (the kit's definitions) in the tree's folder; its chat's files at the chat's
// level once the chat is placed. The seed's cast are characters of the chat in RPE's store, under RPE's own ids, where `names.played`
// finds them. Each turn the kit plays begins in RPE's store under the kit's id, after the turn its request follows, and is tied to a reply
// at its place on the chat's path; a turn swiped away leaves the path as Lumiverse's chat shows it. Nothing reaches a network.

import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Log, PromptMessage } from "rp-harness/contract";
import type { KitFactory, KitGives, KitSeed } from "rp-harness/testing/kit";
import { dataPaths, openApp } from "../../src/app";
import { compose } from "../../src/app/compose";
import { configOf } from "../../src/app/config";
import { rawLayout } from "../../src/adapter/lumiverse/layout";
import { type Tag, textHash } from "../../src/adapter/lumiverse/wire";
import { addCharacter } from "../../src/cast/record";
import type { UserStore } from "../../src/store";
import { CHATS_FOLDER } from "../../src/tree";
import { textOf } from "../../src/turn/request";
import { StandInDb } from "../standin/db";

/** What RPE gives of the optional ports the kit's play parts ask for: every one it currently implements. */
export const RPE_GIVES: KitGives = {
  standing: true,
  carried: true,
  watch: true,
  line: true,
  source: true,
  played: true,
  windows: true,
  approvals: {
    async set(place, _scope, lane, to) {
      const paths = dataPaths(join(place, "rpe"));
      await put(join(paths.files, "RPE-global.yml"), `permissions:\n  ${lane}: ${to}\n`);
    },
    tool: { name: "roll", lane: "engine", args: { sum: "2+2" } },
  },
};

const json = (value: unknown): string => JSON.stringify(value);
const QUIET: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
/** Lumiverse's character the kit's chat is with. */
const CHARACTER = "kit-lv-character";

/** The kit's chat as Lumiverse keeps it: its user, its character, the chat and its messages. */
function lumiverseRows(seed: KitSeed) {
  const { user, chat } = seed.scope;
  return {
    user: [{ id: user, name: user, email: `${user}@example.invalid`, username: user }],
    characters: [{ id: CHARACTER, name: "Wren Alder", user_id: user }],
    chats: [{ id: chat, user_id: user, character_id: CHARACTER, name: "The kit's chat", metadata: "{}" }],
    messages: seed.messages.map((m, i) => ({ id: m.id, chat_id: chat, index_in_chat: i, is_user: m.role === "user" ? 1 : 0, name: m.name, content: m.text, send_date: 1_767_600_000 + i, swipes: json([m.text]), extra: json(m.hidden ? { hidden: true } : {}) })),
    world_books: [],
    world_book_entries: [],
    personas: [],
    presets: [],
    settings: [],
    message_breakdowns: [],
  };
}

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

/** The reply a turn at `depth` on its line is tied to: a swipe of the turn before it at the same depth is another swipe of the same message. */
const replyAt = (depth: number): string => `kit-reply-${depth}`;

/** The chat as Lumiverse shows it with `turn` the newest reply: the replies of the turns it was made after, and its own. */
function shownTo(s: UserStore, turn: string | null) {
  const chain: string[] = [];
  for (let at = turn; at !== null; at = s.turn(at)?.parent ?? null) chain.unshift(at);
  return chain.map((t, depth) => ({ id: replyAt(depth), user: false, hash: t, hidden: false }));
}

export const rpeKitFactory: KitFactory = async (seed, place) => {
  const { user, chat } = seed.scope;
  const root = join(place, "rpe");
  await using setup = new AsyncDisposableStack();
  // Lumiverse's rows are Lumiverse's: the same for every RPE made over the place.
  const lumiverse = new StandInDb();
  setup.defer(() => lumiverse.close());
  lumiverse.write(lumiverseRows(seed));
  // The kit reopens a seeded place. Only roll back a new, unfinished one.
  const first = (await mkdir(root, { recursive: true, mode: 0o700 })) !== undefined;
  let ready = false;
  if (first) setup.defer(async () => {
    if (!ready) await rm(root, { recursive: true, force: true });
  });
  const paths = dataPaths(root);
  const config = configOf({ port: 0, lumiverse: { url: "http://lumiverse.invalid", user, database: lumiverse.path, connection: "kit-connection" } }, {}, "the kit's config");
  const composition = compose({ fetch: async () => Promise.reject(new Error("The kit's RPE reaches no network.")), resumeOnStart: false });
  const app = await openApp({ paths, config, version: "kit", areas: composition.areas, ui: null, log: QUIET });
  setup.defer(() => app.close());
  const turns = composition.turns();
  if (turns === null) throw new Error("The turn lane did not mount.");
  // The kit drives its own Harness over `turns.env`; close RPE's unused internal harness so background hooks (e.g. Presence) never trigger its job recovery against the kit's store.
  await turns.harness.close();
  if (first) {
    const folders = await turns.place(user, chat);
    for (const f of seed.files) {
      if (f.level === "global") await put(join(paths.files, f.path), f.text);
      else if (f.level === "character") await put(join(paths.files, CHATS_FOLDER, folders.character, f.path), f.text);
      else if (f.level === "chat") await put(join(paths.files, CHATS_FOLDER, folders.character, folders.chat, f.path), f.text);
    }
    await app.writes.run((db) => {
      for (const c of seed.cast ?? []) addCharacter(db, user, chat, c.name, 0);
    }, "the kit's cast");
  }

  /** The prompt the chat application sent for a turn, kept as RPE keeps a request it receives: each message as Lumiverse's interceptor listed it. */
  const keepPrompt = async (turn: string, prompt: readonly PromptMessage[]): Promise<void> => {
    const texts = prompt.map((m) => textOf(m));
    const tag: Tag = {
      v: 1,
      user,
      chat,
      generation: `kit-generation-${turn}`,
      kind: "new",
      target: { message: null, swipe: null },
      speaker: { id: null, name: null },
      connection: "kit-connection",
      preset: seed.preset.id,
      persona: null,
      cut: { answered: true, keep: null, removed: 0 },
      secrecy: { by: "rpe" },
      question: null,
      messages: prompt.map((m, i) => ({ role: m.role as Tag["messages"][number]["role"], length: texts[i]!.length, hash: textHash(texts[i]!) })),
    };
    const laid = prompt.map((m, i) => ({ role: m.role, content: m.content, text: texts[i]!, media: 0, places: [{ member: i, start: 0, end: texts[i]!.length }] }));
    const layout = rawLayout(tag, laid, true, { from: "breakdown", presetId: seed.preset.id, presetName: seed.preset.name ?? null, blocks: [] });
    await app.writes.run((db) => turns.prompts.keep(db, { user, turn, chat, layout, lore: [], cut: tag.cut, summarized: [], speaker: null, persona: null, at: Date.now() }), "the kit's prompt");
  };

  ready = true;
  const owners = setup.move();
  return {
    env: turns.env,
    close: () => owners.disposeAsync(),
    plays: {
      async turn(scope, prompt, parent) {
        await app.writes.run(() => {
          const s = turns.store.user(user);
          const on = parent === undefined ? null : (s.turn(parent)?.node ?? null);
          const made = s.beginTurn({ chat, kind: "new", id: scope.turn, on });
          s.tieTurn(made.id, { message: replyAt(made.depth), hash: made.id });
          s.sync(chat, shownTo(s, made.id));
        }, "the kit's turn");
        await keepPrompt(scope.turn, prompt);
      },
      async left(scope) {
        await app.writes.run(() => {
          const s = turns.store.user(user);
          s.sync(chat, shownTo(s, s.turn(scope.turn)?.parent ?? null));
        }, "the kit's swipe");
      },
    },
  };
};
