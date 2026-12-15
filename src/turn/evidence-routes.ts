// §5.revisions. A page is one slice of a focus at the original cut. The
// server seals its next position to this route, chat, source and revision.
import { type Infer, route, RouteError, shape } from "../app/routes";
import type { CorrectionPreview } from "./correction-preview";

const text = shape.text({ blank: false });
const reference = shape.object({ kind: text, id: text, rev: text, part: shape.optional(text) });
const node = shape.object({
  ref: reference,
  type: shape.oneOf("input", "lineage", "attempt", "take", "draft", "edit", "rationale", "release", "saved",
    "action", "intent", "observation", "interpretation", "commitment", "proposal", "simulation",
    "collection", "predicate", "visibility", "note", "summary", "unknown"),
  unavailable: shape.yesNo(),
});
const writer = shape.object({
  id: text,
  delivery: shape.optional(shape.object({
    form: shape.oneOf("whole", "range", "outline", "pointer", "missing", "superseded", "unknown"),
    status: shape.oneOf("offered", "admitted", "request-visible", "transport", "response", "acknowledged", "unknown"),
    span: shape.optional(shape.object({ part: text, from: shape.whole({ least: 0 }), to: shape.whole({ least: 0 }) })),
  })),
});
const edge = shape.object({
  id: text, direction: shape.oneOf("from", "to"), related: node, reason: shape.optional(reference),
  relation: shape.oneOf("use", "excerpt", "support", "contradiction", "replacement", "derivation", "possible_match"),
  strength: shape.oneOf("direct", "independent", "candidate", "unknown"),
  category: shape.oneOf("dependent", "independent", "candidate", "unknown", "context"),
});
const impact = shape.object({
  source: node, focus: node, path: shape.list(text), edges: shape.list(edge),
  active: shape.list(writer), owed: shape.list(writer), coverageUnknown: shape.yesNo(),
  truncated: shape.yesNo(), uncertain: shape.yesNo(),
});
export type CorrectionImpact = Infer<typeof impact>;

export function evidenceRoutes(preview: CorrectionPreview) {
  return [
    route({
      method: "GET", path: "/api/v1/chats/:chat/evidence/:id/impact",
      access: "page", group: "turns", does: "correction_preview",
      query: { rev: text }, paged: { filtered: true }, reply: shape.page(impact),
      async handle({ auth, user, params, query, signal }) {
        if (auth.user !== user || auth.access !== "page") throw new RouteError(404, "correction_unavailable");
        const page = await preview.read({ kind: "page", auth }, params.chat,
          { ref: params.id, rev: query.rev, cursor: query.after }, signal);
        if ("code" in page) {
          const status = page.code === "correction_invalid" ? 400 : page.code === "correction_stale" ? 409 : 404;
          throw new RouteError(status, page.code, { code: page.code });
        }
        return page;
      },
    }),
  ];
}
