// §5.revisions. The lane owns identity and writer custody. The private
// reader additionally owns the specific evidence grant and receiving index.
import { createHash } from "node:crypto";
import type { CorrectionImpact } from "./evidence-routes";
import { authenticated } from "./rooms/board-compat";
import type { App } from "../app";
import { CorrectionPreview, correctionVersion, type CorrectionCaller, type CorrectionQuery, type CorrectionReader } from "./correction-preview";
import { nonblank } from "./evidence/journal";
import { digest, encode, requireEvidence, same } from "./evidence/scope";
import type { Turns } from "./lane";
// The ordinary adapter can prove three records from the current saved turn.
// It cannot establish delivery to any worker or coverage of later writers.
export function mountCorrection(app: App, turns: Turns) {
  function current(auth: import("../app").CallAuth, chat: string, signal: AbortSignal) {
    if (signal.aborted || app.builds.barred || !authenticated(app, auth)) return;
    const { user } = auth;
    const row = app.db.query<{
      turn: string; id: string; generation: string; trace: string; session: string; node: string;
      message: string; date: number | null; hash: string; shown: string; heard: string;
      input: string; release: string; saved: string | null;
    }, (string | number)[]>(`SELECT t.id AS turn,r.id,r.generation,r.trace_run AS trace,r.session,c.head AS node,
      t.message,t.swipe_date AS date,t.hash,json_extract(c.path,'$[#-1]') AS shown,c.heard,
      l.message AS input,r.base||r.reply AS release,r.saved
      FROM chat c JOIN path_node n ON n.user=c.user AND n.key=c.head
      JOIN turn t ON t.user=c.user AND t.chat=c.id AND t.id=n.turn
      JOIN turn_run r ON r.user=t.user AND r.turn=t.id AND r.chat=c.id AND r.generation=t.generation
      JOIN turn_ledger l ON l.user=r.user AND l.turn=r.turn AND l.chat=c.id AND l.session=r.session
      WHERE c.user=? AND c.id=? AND c.deleted IS NULL AND t.status='done' AND t.edited IS NULL
        AND t.message IS NOT NULL AND r.trace_run IS NOT NULL AND r.released IS NOT NULL
        AND r.settled IS NOT NULL AND r.finished IS NOT NULL AND (r.target IS NULL OR r.target=t.message)
        AND octet_length(c.path)+octet_length(c.heard)+octet_length(l.message)
          +octet_length(r.base)+octet_length(r.reply)+coalesce(octet_length(r.saved),0)<=? LIMIT 2`)
      .all(user, chat, app.config.workers.readBytes);
    if (row.length !== 1) return;
    const { id, generation, trace, session, turn, node, message, date, hash, input, release, saved, shown, heard } = row[0];
    if (!shown || Object.hasOwn(JSON.parse(heard), message) ||
      !same(JSON.parse(shown), { turn, node, own: true, message, user: false, hidden: false, date, hash }) ||
      createHash("sha256").update(saved ?? release).digest("hex").slice(0, 32) !== hash) return;
    const record = (type: "input" | "release" | "saved", text: string) => {
      const ref = digest([user, chat, session, turn, id, generation, trace, node, type]);
      return { type, id: ref, rev: digest([ref, message, date, text]) };
    };
    return { message, items: [record("input", input), record("release", release), record("saved", saved ?? release)],
      replaced: saved !== null && saved !== release };
  }
  return new CorrectionPreview(async (caller, chat, signal, query) => {
    let auth;
    if (caller.kind === "page") {
      if (!query || query.cursor !== undefined) return;
      auth = caller.auth;
    } else {
      return;
    }
    const view = current(auth, chat, signal);
    if (!view) return;
    const { ref, rev } = query;
    const i = view.items.findIndex(r => r.id === ref && r.rev === rev);
    if (i < 0) return;
    const node = (at: number) => {
      const { id, rev, type } = view.items[at];
      return { ref: { kind: type, id, rev }, type, unavailable: false };
    };
    const source = node(i);
    const edges: CorrectionImpact["edges"] = [];
    for (const j of [i + 1, i - 1]) {
      if (!view.items[j]) continue;
      const replacement = view.replaced && Math.max(i, j) === 2;
      edges.push({ id: digest([view.items[Math.min(i, j)], view.items[Math.max(i, j)]]),
        direction: j > i ? "from" : "to", related: node(j), relation: replacement ? "replacement" : "use",
        strength: replacement ? "unknown" : "direct", category: replacement ? "unknown" : j > i ? "dependent" : "context" });
    }
    return { impact: { source, focus: source, path: [], edges, active: [], owed: [], coverageUnknown: true, truncated: false, uncertain: true } };
  }, undefined, (auth, chat, signal) => {
    const view = current(auth, chat, signal);
    if (view) return { message: view.message, items: view.items };
  });
}
