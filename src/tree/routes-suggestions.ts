// The Files page's routes over the agents' suggestions (plan §5.1, §5.2): each listed with what it would
// change and where accepting it writes, accepted as it is or edited (written as the user), or dismissed.
// Nothing here is an agent's: an agent files a suggestion through RPH and never decides one.

import { route, shape } from "../app";
import { chatOf, type RouteKit } from "./route-kit";
import type { YourFiles } from "./service";
import { chatQuery, suggestionAcceptBody, suggestionAcceptedReply, suggestionDismissedReply, suggestionState, suggestionsReply } from "./shapes";

/** The routes over the suggestions; what each does is `service.ts`'s, which the Assistant's tools call as well. */
export function suggestionRoutes(_kit: RouteKit, files: YourFiles) {
  return [
    route({
      method: "GET",
      path: "/api/v1/suggestions",
      access: "page",
      group: "files",
      does: "A chat's suggestions from the agents (every chat's when none is named), newest first, each with what it would change and the level accepting it writes at.",
      query: { chat: chatQuery, state: shape.optional(suggestionState, "Only the suggestions in this state.") },
      reply: suggestionsReply,
      handle: async ({ user, query }) => await files.suggestions(user, chatOf(query.chat), query.state),
    }),
    route({
      method: "POST",
      path: "/api/v1/suggestions/:id/accept",
      access: "page",
      group: "files",
      does: "Accepts a suggestion as it is or edited, writing it as the user at the level named, or where the suggestion says it writes; says the suggestion as it now stands and the file.",
      body: suggestionAcceptBody,
      reply: suggestionAcceptedReply,
      handle: async ({ user, params, body }) => {
        const { suggestion, file } = await files.accept(user, params.id, { text: body.text, level: body.level });
        return { suggestion, file };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/suggestions/:id/dismiss",
      access: "page",
      group: "files",
      does: "Dismisses a suggestion; says the suggestion as it now stands.",
      reply: suggestionDismissedReply,
      handle: async ({ user, params }) => await files.dismiss(user, params.id),
    }),
  ] as const;
}
