// The chats as the Chats page lists them (plan §14): the chats RPE played, the most recently played first, then the chats its
// store holds that it has not played, by name. One list, read by the page's route (`GET /api/v1/chats`) and by the Assistant's
// `chats_list`, so both say the same.

import type { Store } from "../store";
import type { Runs } from "./runs";

/** One chat as the list gives it: its id and name, when RPE last played it (null: never), whether a run of it goes on, and whether the store has a world for it. */
export interface ChatListed {
  id: string;
  name: string;
  lastTurnAt: number | null;
  running: boolean;
  played: boolean;
  world: boolean;
}

/**
 * The chats played on RPE, newest first; then each chat the store holds that RPE has played no turn of (one a migration imported, one
 * taken on when something of it was kept before its first turn; a read takes no chat on), by name. Played is the store's one test
 * (`playedIn`): a chat whose only run of RPE's was a Settle now on a carried turn is not. Each says whether it was played, and whether
 * the store has a world for it, so a page offers a world's panels only there. A name Lumiverse cannot give is empty.
 */
export async function listChats(at: { store: Store; runs: Pick<Runs, "chats" | "ofChat"> }, user: string, chatName: (chat: string) => Promise<string | null>): Promise<ChatListed[]> {
  const store = at.store.user(user);
  const runChats = await at.runs.chats(user);
  const played: { chat: string; last: number }[] = [];
  for (const c of runChats) {
    if (await store.playedIn(c.chat)) played.push(c);
  }
  const ran = new Set(played.map((c) => c.chat));
  const row = async (chat: string, last: number | null): Promise<ChatListed> => ({
    id: chat,
    name: (await chatName(chat)) ?? "",
    lastTurnAt: last,
    running: (await at.runs.ofChat(user, chat)).length > 0,
    played: last !== null,
    world: ((await store.chat(chat))?.world ?? null) !== null,
  });
  const unplayed = await Promise.all((await store.chats()).flatMap((c) => (ran.has(c.id) ? [] : [row(c.id, null)])));
  unplayed.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return [...(await Promise.all(played.map((c) => row(c.chat, c.last)))), ...unplayed];
}
