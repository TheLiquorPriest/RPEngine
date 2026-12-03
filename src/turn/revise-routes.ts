// A chat's revisions of past turns (plan 3.2.2 build 4 §2.1.10, task 4.7), as a page and the Assistant read them: the chat's revisions,
// the newest first, and one by its id, each as `RevisionShown` gives it (what he asked, where it stands, its text, what no longer applies,
// the stretch rebased, the sessions told, the swipe it stands as and why it failed or was refused). A revision is started, tried again
// and discarded through `RevisionOps` (the Assistant's family, 4.15); these routes only read. Every route is a page's: it answers only
// for the user this RPE belongs to.

import { type Exactly, type Holds, type Infer, route, RouteError, shape } from "../app";
import { LANES } from "../store";
import type { RevisionOps, RevisionShown } from "./revise";
import { REVISION_STATUSES } from "./revisions";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

const reportShown = shape.object({ code: T, values: opt(shape.record(shape.json())) });

const revisionShown = shape.named(
  "RevisionShown",
  "A revision of a past turn he asked for: its id, the attempt begun for it and the turn it revises, his words, where it stands (running, applied as a new swipe, its text waiting for him to paste, failed, or discarded), the text its run wrote, what of the turns after it no longer applies on top of it, the stretch applied again on it, the sessions its run told, the swipe Lumiverse added for it (its message, its place among the message's swipes, its date and the hash of the text Lumiverse stored; one at most, ever), why it failed or the refusal of its swipe whole, and when it began and last ended.",
  shape.object({
    id: T,
    turn: shape.turnId(),
    revises: shape.turnId(),
    asked: T,
    status: shape.oneOf(...REVISION_STATUSES),
    text: nullable(T),
    notApplied: shape.list(shape.object({ change: N, turn: T, op: T, lane: shape.oneOf(...LANES), reports: shape.list(reportShown), about: shape.list(T), value: shape.json() })),
    rebased: nullable(shape.object({ from: T, to: T, turns: shape.list(T) })),
    told: shape.list(T),
    swipe: nullable(shape.object({ message: T, index: shape.whole({ least: 0 }), date: nullable(N), hash: T })),
    error: nullable(T),
    created: N,
    ended: nullable(N),
  }),
);
type RevisionMirrored = Holds<Exactly<Infer<typeof revisionShown>, RevisionShown>>;

const revisionsReply = shape.named("RevisionsReply", "A chat's revisions of past turns, the newest first.", shape.object({ revisions: shape.list(revisionShown) }));

export function reviseRoutes(ops: RevisionOps) {
  return [
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/revisions",
      access: "page",
      group: "turns",
      does: "The chat's revisions of past turns, the newest first, each with what he asked, where it stands and what came of it.",
      reply: revisionsReply,
      handle: async ({ user, params }) => ({ revisions: await ops.list(user, params.chat) }),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/revisions/:revision",
      access: "page",
      group: "turns",
      does: "One revision of a past turn: what he asked, where it stands, the text its run wrote and what came of it. A revision the chat has none of is refused in the turn-errors part's words.",
      reply: revisionShown,
      handle: async ({ user, params }) => {
        const read = await ops.read(user, params.chat, params.revision);
        if ("refused" in read) throw new RouteError(404, read.refused);
        return read;
      },
    }),
  ];
}
