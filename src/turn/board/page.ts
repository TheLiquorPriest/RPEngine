// §5.3. A cursor pins discovery and the current Stock child page. The
// encrypted position may include a skipped job key from a different chat.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { RunHead } from "rp-harness/contract";
import type { BoardKey, BoardRead } from "../../shared/board";
import { digest, EvidenceError, requireEvidence, same } from "../evidence/scope";
import type { BoardSelection } from "./binding";
import { type Candidate, type Cursor, discover } from "./inventory";
import { legacyPage } from "./legacy";
import { BoardReader, type Filter, size } from "./read";

const secret = randomBytes(32);

function seal(query: Buffer, cursor: Cursor) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, nonce);
  cipher.setAAD(query);
  return Buffer.concat([nonce, cipher.update(JSON.stringify(cursor)), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function resume(query: Buffer, token: string): Cursor {
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token) throw new EvidenceError("stale");
    const cipher = createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12));
    cipher.setAAD(query);
    cipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString());
  } catch {
    throw new EvidenceError("stale");
  }
}

function empty({ pin }: BoardReader): BoardRead {
  return {
    access: pin.access, scope: pin.path, epoch: pin.path.epoch, asOf: pin.asOf, waitingRev: pin.waitingRev,
    runs: [], watermarks: [], rows: [], streamHeads: [], gaps: [], more: false,
  };
}

async function generation(
  reader: BoardReader, candidate: Candidate, cursor: Cursor, filter: Filter, page: BoardRead, scan: number, head?: RunHead,
) {
  const { pin, signal, sources, binding } = reader;
  const { run, scope } = candidate;
  return reader.read(candidate, { depth: "summary", operation: "trace-page" }, async trusted => {
    const projection = await pin.project(trusted, run, candidate.generation, head);
    reader.check();
    if (!projection || cursor.position.source === "active" && !projection.live) {
      page.gaps.push(candidate.activeGeneration ? { reason: "unavailable" } : { run, scope, generation: candidate.generation, reason: "unknown" });
      return;
    }
    const generation = candidate.generation ?? projection.legacy?.generation;
    requireEvidence(generation && (!head || head.run === run && head.generation === generation), "stale");
    const key: BoardKey = { run, generation, scope };
    const { boardReadBytes, boardReadRows } = binding.limits;
    const { live } = projection;
    if ([projection.streams, projection.sessions, live?.agents, live?.asking, live?.waits, live?.sessions]
      .some(list => list && list.length > boardReadRows) || size(projection) > boardReadBytes) {
      page.gaps.push({ ...key, reason: "oversize" });
      return;
    }
    if (projection.legacy) requireEvidence(projection.legacy.generation === generation && !head, "stale");
    const view = reader.run(trusted, key, candidate, projection, head);
    // The active index already emitted this generation. Other generations
    // of the same run remain independently readable.
    if (view.source === "live" && (cursor.position.source === "turn" || cursor.position.source === "job")) return;
    page.runs.push(view);
    if (projection.omitted) page.gaps.push({ ...key, reason: projection.omitted });
    for (const stream of projection.streams ?? []) {
      requireEvidence(view.source === "live" && stream.run === run && stream.generation === generation && same(stream.scope, scope), "stale");
      const { agent, call, attempt, textAt, thinkingAt } = stream;
      page.streamHeads.push({ ...key, agent, call, attempt, textAt, thinkingAt });
    }
    if (projection.legacy) {
      const file = await legacyPage(await sources.trace.legacyFolder(scope, signal), key, projection.legacy.revision, page,
        cursor.file, binding.limits.boardReadBytes, scan, filter.from, filter.agent, filter.seqs, signal);
      if (file) return { file };
    } else {
      if (pin.liveOnly) page.gaps.push({ ...key, reason: "unknown" });
      const trace = !pin.liveOnly && await reader.rows({ scope: trusted, run, generation }, key, filter, scan, cursor.trace, page, head);
      if (live && page.runs.length) {
        requireEvidence(view.what === projection.what && view.state === (pin.liveOnly ? "active" : head?.state), "stale");
        if (projection.choices?.length) page.choices = projection.choices;
        if (pin.waitingRev && projection.decisions?.length) page.waiting = { rev: pin.waitingRev, items: projection.decisions };
      }
      if (trace) return { trace, scan, head };
    }
  });
}

async function visit(reader: BoardReader, q: BoardSelection, filter: Filter, cursor: Cursor, scan: number):
  Promise<{ page: BoardRead; next?: Cursor; fetched?: boolean }> {
  const { pin, auth, sources, binding } = reader;
  const page = empty(reader);
  const { position } = cursor;
  const found = await discover(sources.db, auth.user, q, pin, position, binding.limits.boardReadBytes);
  reader.check();
  const following = found.next && { position: found.next };
  const candidate = found.target;
  if (found.reason) page.gaps.push({ reason: found.reason });
  if (!candidate) {
    requireEvidence(!cursor.candidate, "stale");
    return { page, next: following };
  }
  try {
    return await selected(reader, candidate, filter, cursor, scan, page, following);
  } catch (error) {
    // A candidate alone grants no right to reveal even a run or session id.
    // Do not swallow cancellation, a stale cut or revoked page access.
    reader.check();
    if (!candidate.activeGeneration || !(error instanceof EvidenceError)
      || error.code !== "forbidden" && error.code !== "unavailable") throw error;
    const denied = empty(reader);
    denied.gaps.push({ reason: error.code });
    return { page: denied, next: following, fetched: true };
  }
}

async function selected(reader: BoardReader, candidate: Candidate, filter: Filter, cursor: Cursor, scan: number,
  page: BoardRead, following?: Cursor) {
  const { pin } = reader;
  const { position } = cursor;
  const { scope, run, activeGeneration } = candidate;
  const identity = digest([candidate, pin.writerRev?.(scope) ?? null]);
  if (cursor.candidate) requireEvidence(identity === cursor.candidate, "stale");
  const pinned = { position, candidate: identity };
  let head = cursor.head;
  let heads = cursor.heads;
  // An exact board for the current generation needs the same committed
  // head as discovery. Whole-event lookups only need the immutable trace.
  const requested = activeGeneration ?? candidate.generation;
  if (pin.liveOnly) {
    if (activeGeneration) candidate.generation = activeGeneration;
    else if (!candidate.generation) candidate.generation = await pin.callerGeneration(scope, run);
  }
  const caller = !pin.liveOnly && !head && !filter.seqs ? await pin.callerGeneration(scope, run) : undefined;
  if (!head && (!candidate.generation || caller === candidate.generation)) {
    requireEvidence(caller, "forbidden");
    const part = await reader.read({ ...candidate, generation: caller }, { depth: "summary", operation: "run-heads" }, async trusted => {
      requireEvidence(caller === trusted.generation, "stale");
      const info = await pin.project(trusted, run);
      reader.check();
      if (!activeGeneration && info?.legacy) return { legacy: info.legacy };
      return { list: await reader.heads(trusted, run, heads) };
    });
    if (part.legacy) {
      requireEvidence(!requested || requested === part.legacy.generation, "stale");
      candidate.generation = part.legacy.generation;
    } else if (part.list) {
      const list = part.list;
      const label = activeGeneration ? {} : { run, scope };
      if (list.unavailable) {
        page.gaps.push({ ...label, reason: list.unavailable });
        return { page, next: following, fetched: true };
      }
      for (const gap of list.gaps) page.gaps.push({ ...label, reason: gap.reason });
      head = list.items[0];
      if (list.more) requireEvidence(list.next && list.next !== heads, "stale");
      heads = list.next;
      if (requested && head?.generation !== requested) {
        if (!heads && !page.gaps.length) page.gaps.push({ reason: "unknown" });
        return { page, next: heads ? { ...pinned, heads } : following, fetched: true };
      }
      if (activeGeneration && head?.state !== "active") {
        page.gaps.push({ reason: "unavailable" });
        return { page, next: following, fetched: true };
      }
      if (requested) heads = undefined;
      // Discovery consumed one slot. A one-row request can resume directly
      // at the verified head, without repeating the discovery read.
      if (head && --scan === 0) return { page, next: { ...pinned, heads, head }, fetched: true };
      if (!head && !list.more && !page.gaps.length) page.gaps.push({ run, scope, reason: "absent" });
    }
  }
  const next = heads ? { ...pinned, heads } : following;
  if (head) candidate.generation = head.generation;
  if (!candidate.generation) return { page, next, fetched: true };
  const continuation = await generation(reader, candidate, cursor, filter, page, scan, head);
  if (activeGeneration || page.runs.some(run => run.source === "live")) {
    const refused = page.gaps.find(g => g.reason === "forbidden" || g.reason === "stale" || g.reason === "unavailable");
    if (refused) return { page: { ...empty(reader), gaps: [{ reason: refused.reason }] }, next: following, fetched: true };
  }
  return { page, fetched: true, next: continuation ? { ...pinned, heads, ...continuation } : next };
}

export async function boardPage(reader: BoardReader, q: BoardSelection, filter: Filter, token?: string): Promise<BoardRead> {
  const { pin, binding } = reader;
  const initial = !token && !q.run && q.chat !== null;
  const page = empty(reader);
  const base = size(page);
  if (pin.waitingRev) page.waiting = { rev: pin.waitingRev, items: [] };
  if (initial) page.activeComplete = false;
  const pending = initial ? pin.startIdle?.(binding.limits.boardReadRows, binding.limits.boardReadBytes - size(page)) : undefined;
  try { return await assemble(reader, q, filter, page, base, token); }
  finally { pending?.abort(); }
}

async function assemble(reader: BoardReader, q: BoardSelection, filter: Filter, page: BoardRead, base: number, token?: string) {
  const { auth, pin, binding } = reader;
  const initial = page.activeComplete !== undefined;
  const { boardReadBytes: bytes, boardReadRows: rows } = binding.limits;
  const query = Buffer.from(digest([auth.user, auth.credential?.hash ?? null, q, filter, pin.path, pin.turn ?? null, pin.asOf, pin.waitingRev,
    bytes, rows, binding.limits.traceShownChars]));
  let used = size(page);
  let cursor: Cursor | undefined = token ? resume(query, token) : { position: { source: q.run ? "single" : "active" } };
  for (let work = 0; cursor && work < rows;) {
    reader.check();
    const scan: number = cursor.scan ?? rows - work;
    const { page: part, next, fetched } = await visit(reader, q, filter, cursor, scan);
    const continuation = next ? seal(query, next) : undefined;
    // A token that fits the response must also fit the next request.
    const ask = { ...q, from: filter.from, agent: filter.agent, seqs: filter.seqs?.join(","), cursor: continuation };
    const overhead = !continuation ? 0 : size([q, ask]) > bytes ? Infinity : size({ next: continuation });
    // Charge each child page once. Allow for a joining comma per array.
    const cost = size(part) - base + 5;
    if (used + cost + overhead > bytes || (page.choices?.length ?? 0) + (part.choices?.length ?? 0) + (part.waiting?.items.length ?? 0) > rows) {
      if (page.next) break;
      const skipped = part.runs[0];
      const gap = { reason: "oversize" as const, size: size(part) };
      const compact: BoardRead = { ...page, gaps: [skipped
        ? { ...gap, run: skipped.run, generation: skipped.generation, scope: skipped.scope } : gap] };
      if (size(compact) > bytes) compact.gaps = [gap];
      // Skip the charged child only if its continuation also fits.
      if (continuation && size(compact) + overhead <= bytes) return { ...compact, more: true, next: continuation };
      return compact;
    }
    // Discovery always starts with active work. Only a proven end of
    // that source can certify quiet. A later gap, even without a run id,
    // says nothing about the already completed active inventory.
    if (initial && cursor.position.source === "active" && !part.gaps.length && !page.gaps.length) {
      if (next?.position.source !== "active") page.activeComplete = true;
      else if (part.runs.length === 1 && part.runs[0].source === "live" && part.runs[0].state === "active"
        && !next.candidate && next.position.after) {
        page.activeComplete = await pin.active(next.position.after) === null;
        reader.check();
      }
    }
    used += cost;
    if (part.choices) (page.choices ??= []).push(...part.choices);
    if (part.waiting) page.waiting = part.waiting;
    page.runs.push(...part.runs);
    page.rows.push(...part.rows);
    page.watermarks.push(...part.watermarks);
    page.streamHeads.push(...part.streamHeads);
    page.gaps.push(...part.gaps);
    cursor = next;
    page.next = continuation;
    page.more = !!next;
    // A whole filtered page can have zero rows. Do not spend its remaining
    // scan budget on additional sources after a partial or filtered read.
    work += Math.max(1, part.rows.length + part.gaps.length, part.streamHeads.length);
    if (fetched || filter.agent || filter.seqs || used >= bytes / 2) break;
  }
  if (initial && pin.idle) {
    const remaining = rows - page.rows.length - (page.choices?.length ?? 0) - (page.waiting?.items.length ?? 0);
    let budget = bytes - size(page) - (page.choices ? 0 : size({ choices: [] }));
    if (remaining > 0 && budget > 0) {
      const idle = await pin.idle(remaining, budget);
      reader.check();
      const offered = [];
      for (const item of idle ?? []) {
        if (offered.length === remaining || (budget -= size(item) + 1) < 0) break;
        offered.push(item);
      }
      if (offered.length) page.choices = offered.concat(page.choices ?? []);
    }
  }
  return page;
}
