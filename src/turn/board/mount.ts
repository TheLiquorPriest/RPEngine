// §5.3. Keep the inventory grant separate from each historical read. Only
// the activated lane and its original held writers may supply a board cut.
import { createHmac } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { RunView, LiveSelector, TrustedRunScope } from "rp-harness/contract";
import type { App, CallAuth } from "../../app";
import { JoinedTurnError } from "../../store";
import type { AuthoritySource, SeatOwner } from "../authority";
import { authenticated, idlePress, livePress, ownerApproval, ownerPage, ownerScope } from "../authority/owner";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import { NO_SESSION } from "../turns";
import { adapterActivity } from "./activity";
import { boardLifecycle } from "./active";
import type { BoardBinding, BoardProjection, BoardSelection, PageReader } from "./binding";
import { controls, idleChoices } from "./choices";
import { exact } from "./inventory";

function selection(db: Database, user: string, q: BoardSelection, inherited = false) {
  if (q.chat === null) return { turn: undefined, head: null };
  const chat = db.query<{ head: string | null; turn: string | null }, [string, string]>(`
    SELECT c.head, n.turn FROM chat c LEFT JOIN path_node n ON n.user=c.user AND n.key=c.head
    WHERE c.user=? AND c.id=? AND c.deleted IS NULL`).get(user, q.chat);
  requireEvidence(chat && (!chat.head || chat.turn), "forbidden");
  // An exact job or talk lookup without a turn is not a request for the head.
  const turn = q.turn ?? (q.run ? undefined : chat.turn ?? undefined);
  if (turn) {
    const row = db.query<{ chat: string; joined: string | null }, [string, string]>(
      "SELECT chat, joined FROM turn WHERE user=? AND id=?").get(user, turn);
    if (inherited && !q.turn && row && row.chat !== q.chat) return { turn: undefined, head: chat.head };
    requireEvidence(row && row.chat === q.chat, "forbidden");
    if (!q.run && row.joined) throw new JoinedTurnError(turn, row.joined);
  }
  const latest = turn && !q.run ? db.query<{ received: number; tie: number; run: string | null }, [string, string]>(`
    SELECT received,rowid AS tie,trace_run AS run FROM turn_run INDEXED BY turn_run_turn
    WHERE user=? AND turn=? ORDER BY received DESC,rowid DESC LIMIT 1`).get(user, turn) : null;
  return { turn, head: chat.head, latest };
}

// Turn and job metadata are indexed by run but predate Stock generations.
// Use them to verify ownership, never to attribute the latest payload or
// timestamps to a historical generation with the same run id.
function kind(db: Database, scope: TrustedRunScope, run: string, bytes: number): BoardProjection["what"] | undefined {
  const { user, session, chat, turn } = scope;
  const job = db.query<{ session: string | null; chat: string; turn: string | null }, [number, string, string]>(`
    SELECT chat, turn, CASE WHEN octet_length(value)<=? THEN
      CASE WHEN json_valid(value) THEN json_extract(value,'$.scope.session') END END AS session
    FROM job WHERE user=? AND id=? AND value IS NOT NULL`).get(bytes, user, run);
  if (job) {
    if (job.session === session && job.chat === (chat ?? "") && job.turn === (turn ?? null)) return "job";
    return;
  }
  if (!turn) {
    const thread = db.query<{ chat: string | null }, [string, string]>(
      "SELECT chat FROM talk WHERE user=? AND id=?").get(user, session);
    if (thread && thread.chat === (chat ?? null)) return "talk";
    return;
  }
  const piece = db.query<{ chat: string | null; session: string | null; turn: string; operation: string | null }, [string, string]>(`
    SELECT l.chat,l.session,p.turn,p.operation FROM turn_ledger_piece p
    LEFT JOIN turn_ledger l ON l.user=p.user AND l.turn=p.turn
    WHERE p.user=? AND p.run=? ORDER BY p.agent LIMIT 1`).get(user, run);
  if (piece && piece.turn === turn && piece.chat === chat && piece.session === session) return piece.operation === "stretch" ? "stretch" : "turn";
}

export function boardBinding(app: App, turns: Pick<Turns, "authority" | "trace" | "harness" | "runs"> & Partial<Pick<Turns, "take">>,
  source?: AuthoritySource): BoardBinding | undefined {
  const lane = turns.authority;
  if (!lane && !source) return ownerBoard(app, turns);
  if (!lane || !source) return;
  const owner = lane.current();
  requireEvidence(owner, "unavailable");
  const { user } = owner;
  const ceiling = structuredClone(source.limits());
  const live = app.config.live;
  const limits = {
    boardReadRows: Math.min(live.boardReadRows, ceiling.rows, ceiling.scan),
    boardReadBytes: Math.min(live.boardReadBytes, ceiling.bytes),
    traceShownChars: Math.min(live.traceShownChars, ceiling.preview),
  };
  const index = turns.trace[boardLifecycle];
  requireEvidence(index, "unavailable");
  const db = app.db;
  // Keep the caller's lifetime independent of discovery, trace and controls.
  // A range repair may name another seat under this same catalog reader.
  const catalog = (auth: CallAuth, q: BoardSelection, signal: AbortSignal) => {
    const admitted = () => {
      if (signal.aborted || app.builds.stopping.aborted || app.builds.barred || auth.user !== user
        || !authenticated(app, auth) || !same(owner, lane.current())) return false;
      const view = source.inventory(user);
      return !view.barred && view.state === "ready" && same(owner, view.scope) && same(ceiling, source.limits());
    };
    requireEvidence(admitted(), "forbidden");
    const account = source.catalog(user, q.chat ?? undefined);
    requireEvidence(account && account.scope.user === user && account.scope.chat === (q.chat ?? undefined)
      && account.scope.generation === owner.generation && account.scope.principal === owner.principal
      && account.scope.host === owner.host, "unavailable");
    const { path } = account.scope;
    const writer = (seat: SeatOwner) => {
      const store = source.store(seat);
      const writer = source.writer(seat);
      requireEvidence(store && writer, "forbidden");
      return digest([store, writer]);
    };
    const root = { user, chat: account.scope.chat, session: account.root };
    requireEvidence(account.root === account.scope.session && account.store === source.store(root), "forbidden");
    const held = writer(root);
    const selected = selection(db, user, q);
    const live = () => {
      const pin = source.activation?.(account.scope);
      return pin && !pin.signal.aborted && pin.lifetime.trim() ? pin : undefined;
    };
    const activation = live();
    const access = createHmac("sha256", source.cursorKey)
      .update(digest(["board", auth.credential?.hash, account, held, activation?.lifetime ?? null])).digest("hex");
    const current = () => {
      if (!admitted() || !same(account, source.catalog(user, root.chat)) || held !== writer(root)
        || !same(selected, selection(db, user, q))) return false;
      const now = live();
      return now?.signal === activation?.signal && now?.lifetime === activation?.lifetime;
    };
    return { account, root, selected, held, writer, activation, access, current,
      path: selected.turn ? { ...path, turn: selected.turn } : path };
  };
  return {
    limits, authority: lane,
    async reader(auth, q, signal) {
      const pin = catalog(auth, q, signal);
      const { activation, access, path } = pin;
      requireEvidence(auth.credential && activation, "forbidden");
      const { space, branch, epoch, reality, scene, input, attempt, take } = path;
      const scope = { space, branch, epoch, reality, scene, input, turn: path.turn, attempt, take };
      const valid = () => !activation.signal.aborted && pin.current();
      const value: PageReader = { user, chat: q.chat, access, scope, expires: auth.credential.until ?? undefined };
      const { run, session, generation, chat, turn } = q;
      if (run === undefined) return { value, current: valid };
      requireEvidence(session && generation === owner.generation, "forbidden");
      // Verify one exact current head under an independent page operation.
      // Thread ownership alone cannot prove that this run belongs to it.
      const seat = { user, chat: chat ?? undefined, session };
      const writer = pin.writer(seat);
      const held = () => valid() && writer === pin.writer(seat);
      const current = await lane.read(auth, { kind: "run", operation: "run-heads", depth: "summary",
        id: run, run, session, chat, turn, generation }, signal, async scope => {
        requireEvidence(held() && scope.session === session && scope.turn === turn && scope.user === user
          && scope.chat === seat.chat && scope.generation === generation && scope.path.space === path.space
          && scope.path.branch === path.branch && scope.path.epoch === path.epoch, "forbidden");
        const what = kind(db, scope, run, limits.boardReadBytes);
        requireEvidence(what && (chat !== null || what === "job" || what === "talk"), "forbidden");
        const address = source.activation?.(scope);
        requireEvidence(address && address.lifetime.trim() && !address.signal.aborted, "forbidden");
        const heads = await turns.harness.watches.runHeads?.(scope, run, {
          limit: 1, scan: 1, bytes: limits.boardReadBytes, signal,
        });
        signal.throwIfAborted();
        const head = heads?.items[0];
        requireEvidence(heads && !heads.unavailable && !heads.gaps.length && heads.items.length === 1
          && same(heads.scope, scope.path) && heads.epoch === path.epoch && heads.generation === generation
          && head?.run === run && head.generation === generation, "forbidden");
        if (chat === null && what === "talk") {
          // The last completed thread can still read its lost receipt on
          // reconnect. A successor must never inherit that selection.
          const thread = await lane.read(auth, { kind: "talk", operation: "talk-head", depth: "summary",
            session, chat, id: session, generation }, signal, async trusted => {
            requireEvidence(same(trusted, scope), "stale");
            return turns.harness.talks?.head?.(trusted, { signal, bytes: limits.boardReadBytes, scan: 1 });
          });
          signal.throwIfAborted();
          requireEvidence(thread && !("unavailable" in thread) && thread.view.session === session
            && thread.view.chat === undefined && thread.latestRun === run && thread.generation === generation
            && (head.state === "active" ? thread.view.run === run && thread.stoppable?.run === run
              && thread.stoppable.generation === generation
              : head.state === "ended" && thread.view.run === undefined && !thread.stoppable), "forbidden");
        } else requireEvidence(head.state === "active" || head.state === "parked" && what === "talk", "forbidden");
        return () => {
          const now = source.activation?.(scope);
          return held() && !address.signal.aborted && now?.signal === address.signal && now.lifetime === address.lifetime;
        };
      });
      value.target = { run, generation, session };
      return { value, current };
    },
    async snapshot(auth, q, signal) {
      const pin = catalog(auth, q, signal);
      const { account, selected, held, writer, root, access, path } = pin;
      const active = q.generation && q.generation !== owner.generation ? undefined
        : index.snapshot(account.scope, q.run ? exact(user, q) : undefined);
      const latest = () => q.run ? null : db.query<{ id: string; started: number }, [string]>(`
        SELECT id,started FROM job INDEXED BY job_by_start WHERE user=? AND started IS NOT NULL
        ORDER BY started DESC,id DESC LIMIT 1`).get(user);
      const job = latest();
      const checks: (() => boolean)[] = [];
      // Match the issuer's current activation and address lifetime, including
      // idle sessions. A replacement with the same name is a different cut.
      function activated(scope: TrustedRunScope, selector?: LiveSelector) {
        const pin = source?.activation?.(scope, selector);
        if (!pin || !pin.lifetime.trim() || pin.signal.aborted) return false;
        const { lifetime, signal } = pin;
        checks.push(() => {
          const now = source?.activation?.(scope, selector);
          return !signal.aborted && now?.signal === signal && now.lifetime === lifetime;
        });
        return true;
      }
      const board = active && source.steering?.board?.({ auth, user, signal }, account.scope, {
        signal, access, rows: limits.boardReadRows, bytes: limits.boardReadBytes,
      });
      let expires = Infinity;
      function fresh(item: { expires?: number }) {
        if (item.expires === undefined) return true;
        if (!Number.isSafeInteger(item.expires) || item.expires <= app.now()) return false;
        expires = Math.min(expires, item.expires);
        return true;
      }
      if (board) requireEvidence(board.rev.trim() && board.current(), "stale");
      const enrolled = board && !q.run ? source.activeTalks?.(account.scope) : undefined;
      const waitingRev = board?.waitingRev?.trim() ? digest([access, board.rev, board.waitingRev]) : null;
      const cut = digest([owner, account, held, selected, active?.revision ?? null, enrolled ?? null, job, board?.rev ?? null]);
      const idle = !q.run && board && activated(account.scope)
        ? idleChoices(board, account.scope, limits, fresh)?.filter(c => c.kind === "session" && c.press.chat
          && c.press.sessionIncarnation && activated(account.scope, { kind: "session", chat: c.press.chat,
            id: c.key, incarnation: c.press.sessionIncarnation })) : undefined;
      const seats = new Map<string, { seat: SeatOwner; stamp: string }>();
      const stamp = (scope: SeatOwner) => {
        const seat = { user, chat: scope.chat, session: scope.session };
        const value = writer(seat);
        const previous = seats.get(seat.session);
        if (previous) requireEvidence(value === previous.stamp, "stale");
        else seats.set(seat.session, { seat, stamp: value });
        return value;
      };
      const check = () => {
        if (!pin.current() || !same(job, latest()) || active && !active.current()) return false;
        if (enrolled !== undefined && enrolled !== source.activeTalks?.(account.scope)) return false;
        if (app.now() >= expires || board && !board.current() || !checks.every(valid => valid())) return false;
        for (const { seat, stamp } of seats.values()) if (writer(seat) !== stamp) return false;
        return true;
      };
      return {
        path, access, idle, asOf: cut, turn: selected.turn, waitingRev, current: check,
        callerGeneration: async () => owner.generation,
        writerRev: scope => stamp({ user, chat: scope.chat, session: scope.session }),
        async active(after) {
          const entry = active?.next(after);
          // The signed installation has completed its startup barrier. A
          // missing start, index loss or unfinished admission stays a gap.
          if (entry?.reason === "unknown" && enrolled !== undefined && enrolled + (board?.jobs ?? 0) === active?.count) return null;
          return entry ?? null;
        },
        async project(scope, run, generation, head) {
          requireEvidence(scope.host === owner.host && scope.principal === owner.principal && scope.generation === owner.generation
            && scope.user === user && scope.chat === root.chat && scope.path.branch === path.branch
            && scope.path.space === path.space && scope.path.epoch === path.epoch, "forbidden");
          stamp(scope);
          // No directory, filename or user-supplied generation proves legacy
          // ownership. The mounted lane only admits indexed Stock targets.
          const what = kind(db, scope, run, limits.boardReadBytes);
          if (!what) return null;
          if (!head || generation !== owner.generation || head.generation !== generation || head.run !== run) return { what };
          const parked = head.state === "parked" && what === "talk";
          const hint = head.state === "active" && active?.get(scope, run);
          if (!parked && (!hint || hint.what !== what)) return head.state === "active" ? { what, omitted: "unknown" } : { what };
          const detail = hint ? active?.details(scope, run, limits.boardReadRows, limits.boardReadBytes) : undefined;
          const plain: BoardProjection = hint ? { what, live: hint, streams: detail?.streams, started: detail?.started,
            omitted: detail?.omitted } : { what };
          if (detail?.lead) {
            const chosen = detail.chosen;
            plain.activity = { lead: detail.lead, chosen: chosen && chosen.workflow.length <= limits.traceShownChars
              && (chosen.phase?.length ?? 0) <= limits.traceShownChars ? chosen : undefined };
          }
          if (!board || !activated(scope) || !parked && !activated(scope, { kind: "run", id: run, generation })) return plain;
          let observed = await board.read(scope, run, signal);
          signal.throwIfAborted();
          requireEvidence(check(), "stale");
          if (!observed) return plain;
          requireEvidence(observed.run === run && observed.state === head.state && same(scope, observed.scope)
            && observed.store === source.store(scope) && observed.writer === source.writer(scope), "stale");
          let talkRev: string | undefined;
          if (what === "talk" && (observed.talk || observed.signedTalk) && turns.harness.talks?.head) {
            const { session, chat } = scope;
            const talk = await lane.read(auth, { kind: "talk", session, chat: chat ?? null, id: session,
              operation: "talk-head", depth: "summary", generation }, signal, async trusted => {
              requireEvidence(same(scope, trusted), "stale");
              return turns.harness.talks!.head!(trusted, { signal, bytes: limits.boardReadBytes, scan: 1 });
            });
            signal.throwIfAborted();
            requireEvidence(check(), "stale");
            if (!("unavailable" in talk) && talk.view.session === session && talk.generation === generation
              && talk.stoppable?.run === run && talk.stoppable.generation === generation
              && talk.view.run === (parked ? undefined : run)) {
              talkRev = talk.rev;
              if (observed.signedTalk && talk.view.chat === chat && talk.latestRun === run
                && talk.view.agent === observed.members[0]?.agent.definition)
                observed = { ...observed, talk: { rev: talkRev } };
            }
            if (observed.signedTalk && board.waitingRev && turns.harness.live.waitRecords) {
              const waits = await lane.read(auth, { kind: "talk", session, chat: chat ?? null, id: session,
                operation: "waits", depth: "summary", generation }, signal, async trusted => {
                requireEvidence(same(scope, trusted), "stale");
                return turns.harness.live.waitRecords!(trusted, { signal, limit: limits.boardReadRows,
                  scan: limits.boardReadRows, bytes: limits.boardReadBytes });
              });
              signal.throwIfAborted();
              requireEvidence(check(), "stale");
              if (!waits.unavailable && !waits.more && !waits.gaps.length && waits.generation === generation
                && same(waits.scope, scope.path) && waits.epoch === scope.path.epoch && waits.items.length <= limits.boardReadRows) {
                const records = waits.items.filter(item => item.run === run);
                observed = { ...observed, waiting: { rev: board.waitingRev, records, player: [], approvals: [] } };
              }
            }
          }
          const { turn } = scope;
          const current = hint && turn && observed.turn && turns.runs.running(user, turn);
          const adapter = () => !!current && !!turn && turns.runs.running(user, turn) === current
            && current.user === user && current.turn === turn && current.session === scope.session
            && current.chat === scope.chat && current.traceRun === run && current.lead === observed.turn?.lead.key
            && current.generation === observed.turn?.adapterGeneration && current.status === "running"
            && current.ended === null && !current.stop.signal.aborted;
          if (current && observed.turn && fresh(observed.turn) && adapter()) {
            const activity = () => adapterActivity(db, limits, current, selected.turn);
            const original = activity();
            const saved = digest([current.kind, current.finished, original]);
            checks.push(() => adapter() && saved === digest([current.kind, current.finished, activity()]));
            plain.kind = current.kind;
            plain.activity = { ...plain.activity, ...original };
          }
          const canStop = !!current && current.finished === null && !!observed.turn && fresh(observed.turn) && adapter()
            && !!scope.chat && !!turn && activated(scope, { kind: "turn", chat: scope.chat, id: turn });
          const projected = controls(app, limits, observed, parked ? { what, live: { run, scope: { user, chat: scope.chat,
            session: scope.session }, generation, what } } : plain, board.waitingRev, fresh, valid => checks.push(valid),
            selector => activated(scope, selector), canStop, talkRev);
          return parked && !projected.choices?.length ? plain : projected;
        },
      };
    },
  };
}

function ownerBoard(app: App, turns: Pick<Turns, "harness" | "runs"> & Partial<Pick<Turns, "take">>): BoardBinding {
  const { db, config: { live: limits } } = app;
  function running(user: string, chat: string | null) {
    return turns.harness.live.running(user).filter(v => v.scope.user === user && (v.scope.chat ?? null) === chat);
  }
  function pin(auth: CallAuth, q: BoardSelection, signal: AbortSignal) {
    const { user } = auth;
    ownerPage(app, auth, user, signal);
    const selected = selection(db, user, q, true);
    const session = q.session ?? (selected.turn && db.query<{ session: string }, [string, string]>(`
      SELECT session FROM turn_run WHERE user=? AND turn=? ORDER BY received DESC,rowid DESC LIMIT 1`)
      .get(user, selected.turn)?.session) ?? NO_SESSION;
    const { path } = ownerScope({ user, chat: q.chat ?? undefined, session, turn: selected.turn });
    const access = digest([auth.credential?.hash, user, path.space, path.epoch]);
    const current = () => {
      ownerPage(app, auth, user, signal);
      return same(selected, selection(db, user, q, true));
    };
    return { path, access, selected, current };
  }
  function identify(scope: TrustedRunScope, run: string, views: RunView[]) {
    const { user, chat, session, turn } = scope;
    const live = views.find(v => v.run === run && v.scope.session === session && v.scope.turn === turn);
    if (live) return { live, what: live.what };
    const what = kind(db, scope, run, limits.boardReadBytes);
    if (what) return { what };
    if (turn && db.query(`SELECT 1 FROM turn_run WHERE user=? AND chat=? AND session=?
      AND COALESCE(held,turn)=? AND trace_run=?`).get(user, chat!, session, turn, run)) return { what: "turn" as const };
  }
  return {
    limits,
    authority: {
      async read(auth, target, signal, read) {
        const { user } = auth;
        const { session, chat, turn, run } = target;
        ownerPage(app, auth, user, signal);
        requireEvidence(session && run && target.id === run, "forbidden");
        const scope = ownerScope({ user, session, chat: chat ?? undefined, turn });
        requireEvidence(identify(scope, run, running(user, chat)), "forbidden");
        const result = await read(scope);
        ownerPage(app, auth, user, signal);
        return result;
      },
    },
    async reader(auth, q, signal) {
      const { path, access, current } = pin(auth, q, signal);
      const { chat, run, session, generation, turn } = q;
      const user = auth.user;
      const value: PageReader = { user, chat, scope: path, access, expires: auth.credential?.until ?? undefined };
      if (run) {
        requireEvidence(session && generation, "forbidden");
        const id = identify(ownerScope({ user, session, chat: chat ?? undefined, turn }), run, running(user, chat));
        requireEvidence(id?.live && livePress(id.live).generation === generation, "forbidden");
        value.target = { session, generation, run };
      }
      return { value, current };
    },
    async snapshot(auth, q, signal) {
      const { user } = auth;
      ownerPage(app, auth, user, signal);
      if (q.chat && !q.run && !q.turn && !db.query("SELECT 1 FROM chat WHERE user=? AND id=?").get(user, q.chat))
        await turns.take?.(user, q.chat);
      const { path, access, current, selected } = pin(auth, q, signal);
      const standing = q.chat && !q.run ? await turns.harness.sessions.standing(user, q.chat) : [];
      const views = running(user, q.chat);
      const liveOnly = !turns.harness.watches.runHeads || !turns.harness.watches.tracePage;
      const idle = standing.filter(s => s.key !== "player" && (s.state === "idle" || s.state === "paused")
        && !views.some(v => v.sessions.some(active => active.key === s.key))).slice(0, limits.boardReadRows)
        .map(s => ({ kind: "session" as const, key: s.key, idle: true, held: s.state === "paused", press: idlePress(user, q.chat!, s) }));
      const asOf = digest([access, selected, idle, views.map(livePress)]);
      return {
        path, access, current, asOf, liveOnly, idle, turn: selected.turn, waitingRev: asOf,
        callerGeneration: async scope => ownerScope(scope).generation,
        async active(after) {
          const index = Number(after ?? 0);
          const view = views[index];
          return view ? { view: { ...view, generation: livePress(view).generation }, key: String(index + 1) } : null;
        },
        async project(scope, run, target, head) {
          const id = identify(scope, run, views);
          if (!id) return null;
          const { what, live } = id;
          if (!live || !liveOnly && head?.state !== "active" || target !== livePress(live).generation) return { what };
          const press = livePress(live);
          const { turn, chat } = scope;
          const active = turn && turns.runs.running(user, turn);
          const lead = active && active.traceRun === run ? active.lead : undefined;
          const impact = { affected: live.agents.map(a => a.id), survivors: [], lead: lead && turn ? { run, turn } : null };
          const choices: NonNullable<BoardProjection["choices"]> = [];
          if ((what === "turn" || what === "stretch") && lead) choices.push({ kind: "turn", press, stop: impact });
          if (what === "job") choices.push({ kind: "job", job: run, press, stop: impact });
          if (what === "talk") choices.push({ kind: "talk", press, stop: impact });
          for (const agent of live.agents) {
            const attempt = digest([press, agent.id]);
            choices.push({ kind: "agent", agent: agent.id, press: { ...press, attempt }, change: true, retry: live.held ? undefined : "now" });
            if (chat && agent.agentLane && !choices.some(c => c.kind === "lane" && c.lane === agent.agentLane))
              choices.push({ kind: "lane", lane: agent.agentLane, press, held: live.holds?.includes("lane") });
          }
          for (const { key, stretch, state } of live.sessions) {
            const p = { ...press, sessionIncarnation: stretch };
            choices.push({ kind: "session", key, press: p, idle: false, held: state === "paused", lead: lead === key, stop: impact });
            if (what === "stretch") choices.push({ kind: "stretch", key, press: p, stop: impact });
          }
          const decisions: NonNullable<BoardProjection["decisions"]> = live.asking?.filter(q => q.state === "open" && q.run === run)
            .map(({ id, agent, call, text, attach, at, rev }) => ({ kind: "player" as const, id, call, agent: agent.id,
              text, attach, at, press: { ...press, rev } })) ?? [];
          for (const wait of live.waits ?? []) {
            if (wait.reason.on !== "approval" || wait.ended !== undefined) continue;
            const approval = ownerApproval(app, live, wait.reason.id);
            if (approval) decisions.push(approval);
          }
          if (what === "job") {
            const job = await turns.harness.jobs.get(user, run);
            const ask = job?.asks;
            if (job?.state === "asking" && same(job.scope, live.scope) && ask?.target && ask.target.run === run
              && ask.target.job === run && ask.target.generation === press.generation) {
              decisions.push({ kind: "threshold", job: run, id: ask.target.question, questionRev: ask.target.questionRev,
                text: job.agent, at: job.started, spent: ask.tokens, threshold: ask.at, press });
            }
          }
          return { what, choices, decisions, live: { ...live, generation: target, rev: press.rev },
            activity: lead ? { lead } : undefined };
        },
      };
    },
  };
}
