// The ordinary owner can inspect a recorded seat in their own chat. The
// page supplies an address. The store identifies the session and Harness
// checks membership, immutable versions, operation ids and document rights.
import type { AuthorityUse, Receipt, RunScope, TrustedRunScope } from "rp-harness/contract";
import type { CallAuth } from "../../app";
import { isRecord } from "../../shared/json";
import { authenticated, ownerPage, ownerScope } from "../authority/owner";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import type { PaneBinding, PaneHold, PaneRequest } from "./binding";

function workOf({ turn, session, generation }: TrustedRunScope) {
  return { assignment: turn ?? session, session, attempt: generation };
}

function permits(request: PaneRequest, use: AuthorityUse) {
  if (request.action === "window-range") return use.kind === "evidence" && use.action === "range" && same(use.target, request.detail);
  if (request.action === "window-head" || request.action === "window-page")
    return use.kind === "detail" && use.target?.id === request.name && use.field === (request.action === "window-head" ? "head" : "page");
  return use.kind === "artifact" && use.action === (request.action === "command" ? request.command.kind : request.action);
}

export function ownerPanes(turns: Turns): PaneBinding {
  const { app, harness } = turns;
  const { db, config: { live: limits } } = app;
  const active = db.query<{ turn: string }, [string, string]>(
    `SELECT n.turn FROM chat c JOIN path_node n ON n.user=c.user AND n.key=c.head
      WHERE c.user=? AND c.id=? AND c.deleted IS NULL`);
  const seat = db.query<{ session: string; node: string }, [string, string, string]>(
    `SELECT r.session,t.node FROM turn_run r JOIN turn t ON t.user=r.user AND t.id=r.turn AND t.chat=r.chat
      JOIN chat c ON c.user=t.user AND c.id=t.chat
      WHERE r.user=? AND r.chat=? AND r.turn=? AND r.session IS NOT NULL AND t.joined IS NULL
      AND t.status<>'dropped' AND c.deleted IS NULL ORDER BY r.received DESC,r.rowid DESC LIMIT 1`);
  function address({ user, chat, turn, session }: RunScope) {
    if (turn && chat) {
      const row = seat.get(user, chat, turn);
      if (row && row.session === session) return row.node;
      return;
    }
    if (turn || chat && turns.store.user(user).chat(chat)?.deleted !== null) return;
    const thread = turns.talks.scopeOf(user, session);
    if (thread && thread.chat === chat) return thread.session;
    const active = harness.live.running(user).find(r => r.what === "job" && r.scope.user === user &&
      r.scope.session === session && r.scope.chat === chat && !r.scope.turn);
    return active?.run;
  }

  return {
    limits,
    async locate(auth, chat, signal) {
      const { user } = auth;
      ownerPage(app, auth, user, signal);
      const turn = active.get(user, chat)?.turn;
      const session = turn && seat.get(user, chat, turn)?.session;
      if (!turn || !session) return;
      const scope = ownerScope({ user, chat, session, turn });
      const q = { scan: limits.boardReadRows, bytes: limits.boardReadBytes, limit: limits.boardReadRows, signal };
      const page = await harness.contracts?.bindings(scope, workOf(scope), q);
      const name = page?.items.find(b => b.state === "bound" && b.use?.window)?.use?.window;
      ownerPage(app, auth, user, signal);
      if (!name || active.get(user, chat)?.turn !== turn || !address(scope)) return;
      return { location: { ...scope.path, chat, session, generation: scope.generation }, name };
    },
    async hold(auth: CallAuth, request, signal) {
      const { user } = auth;
      ownerPage(app, auth, user, signal);
      const { chat, session, turn } = request.location;
      const scope = ownerScope({ user, chat, session, turn });
      const mark = address(scope);
      if (!mark || request.location.generation !== scope.generation) return;
      let released = false, entered = false;
      const current = () => !released && !signal.aborted && !app.builds.barred && !app.builds.stopping.aborted
        && authenticated(app, auth) && address(scope) === mark;
      const work = workOf(scope);
      let window: PaneHold["window"];
      if ("name" in request) {
        if (!chat || !harness.windows.head) return;
        const head = await harness.windows.head({ ...scope, chat }, request.name, { scan: request.rows, bytes: request.bytes, signal });
        if ("unavailable" in head || !current() || !same(head.scope, scope.path) || head.name !== request.name) return;
        window = { id: head.name, name: head.name, revision: head.revision, membership: scope.generation, access: scope.grant.rev,
          detail: request.action === "window-range" ? request.detail : undefined };
      }

      const key = (op: string) => "pane.receipt." + digest([scope, op]);
      let receipt: Receipt | undefined;
      if (request.action === "receipt") {
        const row = db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user=? AND key=?")
          .get(user, key(request.op));
        if (!row) return;
        receipt = JSON.parse(row.value);
      }
      let write: PaneHold["write"];
      if (request.action === "command" || request.action === "rebind") {
        const c = request.action === "command" ? request.command : request.selection;
        if (turn && (!chat || active.get(user, chat)?.turn !== turn)) return;
        const role = request.action === "command" && ["lock", "amend", "sign"].includes(request.command.kind)
          ? { space: scope.path.space, kind: "role", id: request.id, part: "owner", rev: scope.grant.rev,
              digest: digest([scope.path, request.id, scope.principal, "owner", scope.grant.rev]) } : undefined;
        write = { op: c.op, checkpoint: digest([scope, c]), rights: ["read", "write", "lock", "sign", "bind"],
          basis: { scope: scope.path, reads: [], sources: [], contracts: [] }, role,
          aclRev: "aclRev" in c ? c.aclRev : undefined, comparison: "comparison" in c ? c.workflow : undefined };
      }
      return {
        scope, actor: scope.principal, requestDigest: digest(request), work, window, write, receipt,
        current, release() { released = true; },
        async run<T>(use: (op: AuthorityUse) => Promise<T>, op?: AuthorityUse) {
          requireEvidence(!entered && current() && op && permits(request, op), "forbidden");
          entered = true;
          const result = await use(op);
          if (write && isRecord(result) && isRecord(result.receipt) && result.receipt.op === write.op) {
            const value = JSON.stringify(result.receipt);
            requireEvidence(Buffer.byteLength(value) <= request.bytes, "unresolved");
            const id = key(write.op);
            await turns.writes.run(store => {
              requireEvidence(current(), "stale");
              store.run("INSERT OR IGNORE INTO kv(user,key,value) VALUES(?,?,?)", [user, id, value]);
            });
          }
          return result;
        },
      };
    },
  };
}
