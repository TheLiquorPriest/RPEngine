// The routes of old messages hidden in Lumiverse by RPE (plan 3.2.1 item 11), for the Story page: how the hide of a chat stands (what RPE
// holds as hidden, along the chat's path, what he showed again himself, the setting in force, and how the last failure failed while no
// later hide ended well), and Unhide all, on his word alone: every message RPE hid and still holds as its own shown again in Lumiverse,
// in the paced batches the setting gives, its rows gone. Unhide all cannot tell a message he hid himself after RPE hid it: RPE's record
// is all it goes by. Turning `history.hide.by` off shows nothing again by itself; this route does. Both are a page's, for the user this
// RPE belongs to.

import { route, RouteError, shape } from "../../app";
import { HIDE_BY } from "./plan";
import { HideUnavailable, type HistoryHide } from "./index";

export const HISTORY_HIDDEN_PATH = "/api/v1/chats/:chat/history/hidden";
export const HISTORY_UNHIDE_PATH = "/api/v1/chats/:chat/history/unhide";

const N = shape.whole({ least: 0 });
const field = shape.field;
const nullable = shape.nullable;

const hiddenAt = shape.named(
  "HiddenAt",
  "A message RPE hid in Lumiverse: its id, and its number on the chat's path now (null where the path does not hold it, or RPE is not set up to read it).",
  shape.object({ id: shape.text(), index: nullable(N) }),
);

export const historyHiddenReply = shape.named(
  "HistoryHidden",
  "How RPE's hide of a chat's old messages in Lumiverse stands: what it holds as hidden, the first and last of them along the path, what he showed again himself, the setting in force, whether a hide or an unhide goes on, and the last failure while no later one ended well.",
  shape.object({
    count: field(N, "Messages RPE hid and holds as its own."),
    first: field(nullable(hiddenAt), "The first of them along the chat's path; null for none."),
    last: field(nullable(hiddenAt), "The last of them along the chat's path; null for none."),
    released: field(N, "Messages RPE hid that he showed again himself: never hidden again."),
    on: field(shape.yesNo(), "The chat's `history.hide.by` is not off."),
    by: field(shape.oneOf(...HIDE_BY), "The chat's `history.hide.by`: off, messages or tokens."),
    keep: field(N, "The chat's `history.hide.keep`: messages kept shown since the latest, by messages."),
    keepTokens: field(N, "The chat's `history.hide.keepTokens`: tokens kept shown since the latest, by tokens."),
    coveredOnly: field(shape.yesNo(), "The chat's `history.hide.coveredOnly`: only messages the story record covers are hidden."),
    running: field(shape.yesNo(), "A hide or an unhide of the chat goes on now."),
    failed: field(nullable(shape.object({ at: field(N, "When it failed, in milliseconds since 1970."), words: field(shape.text(), "Why, in words he can act on.") })), "The last hide or unhide that failed, while no later one ended well; null for none."),
  }),
);

export const historyUnhideReply = shape.named(
  "HistoryUnhidden",
  "What Unhide all did: how many messages RPE showed again in Lumiverse, in how many calls.",
  shape.object({ shown: field(N, "Messages shown again."), calls: field(N, "Calls made of Lumiverse's bulk-hide.") }),
);

/** Unhide all for a chat: what the hide did, or the refusal in words (503 where RPE is not set up for a Lumiverse, 502 where Lumiverse refused or did not answer): the one way the page and the Assistant both do it. */
export async function unhidden(hide: HistoryHide, user: string, chat: string) {
  try {
    return await hide.unhideAll(user, chat);
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    throw new RouteError(error instanceof HideUnavailable ? 503 : 502, words);
  }
}

export function hideRoutes(hide: HistoryHide) {
  return [
    route({
      method: "GET",
      path: HISTORY_HIDDEN_PATH,
      access: "page",
      group: "story",
      does: "How RPE's hide of the chat's old messages in Lumiverse stands: how many it holds as hidden and the first and last of them along the path, how many he showed again himself, the chat's `history.hide` setting, whether a hide or an unhide goes on, and the last failure while no later one ended well.",
      reply: historyHiddenReply,
      handle: async ({ user, params }) => await hide.status(user, params.chat),
    }),
    route({
      method: "POST",
      path: HISTORY_UNHIDE_PATH,
      access: "page",
      group: "story",
      does: "Unhide all: every message RPE hid in Lumiverse and still holds as its own shown again, in the paced batches `history.hide.batch` and `history.hide.pauseMs` give, its rows gone; one he showed again himself stays released. A message he hid himself after RPE hid it cannot be told apart, and is shown too. 503 where RPE is not set up for a Lumiverse; 502 where Lumiverse refused or did not answer, what it had shown by then gone from the record.",
      reply: historyUnhideReply,
      handle: ({ user, params }) => unhidden(hide, user, params.chat),
    }),
  ];
}
