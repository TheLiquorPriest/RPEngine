// PLAN §§1–3, W5. A chat owns one daemon session. Its standing conversations,
// rooms, immutable part revisions and fork points belong to Pi Durable.
import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { openSessionClient, type RoomClient, type SessionClient, type WindowOperation } from "rp-harness/client";
import type { RphService } from "../rph/service";

export const COMPANY = ["author", "gm", "narrator", "keeper", "clerk", "director", "referee"] as const;
export type Actor = typeof COMPANY[number] | `character:${string}` | `ensemble:${string}`;
export type Seat = Pick<Parameters<SessionClient["ensureActor"]>[0], "model" | "systemPrompt" | "name">;
type Host = Pick<RphService, "dataDir" | "daemon">;
type Place = { user: string; chat?: string };
type Job = { id: string; actor: Actor; title: string };
export type Point = { conversationId: number; entryId: number };
export type Cut = { actor: Actor; entryIds: number[]; replacement?: string };

function segment(value: string) {
  if (!value.trim() || /[+/\x00-\x1f]/.test(value)) throw new Error("invalid_room_segment");
  return value;
}

export function companyId({ user, chat }: Place, job?: string) {
  if (!user || !chat && !job) throw new Error("missing_story_scope");
  return (job ? "job-" : "story-") + createHash("sha256").update(JSON.stringify([user, chat, job])).digest("hex");
}

export async function openCompany(host: Host, place: Place, job?: Job) {
  const { user, chat } = place;
  if (job && !job.id) throw new Error("missing_job_id");
  const id = companyId(place, job?.id);
  const kind = job ? "job" : "story";
  const { catalog, hostInstance } = host.daemon;
  let existing = await catalog.getSession(id);
  if (!existing) {
    const now = Date.now();
    await catalog.upsertSession({
      id, kind, title: job?.title ?? chat!, createdAt: now, updatedAt: now, archived: false,
      scope: job ? { user, ...(chat && {chat}), job: job.id, definition: job.actor, for: "offscreen" } : { user, chat:chat! },
      dbPath: join(host.dataDir, "sessions", id, "session.sqlite"), meta: {},
    }, true);
    existing = await catalog.getSession(id);
  }
  if (!existing || existing.archived || existing.kind !== kind || existing.scope.user !== user ||
    existing.scope.chat !== chat || existing.scope.job !== job?.id || existing.scope.definition !== job?.actor)
    throw new Error("story_scope_changed");
  return new Company(await openSessionClient(hostInstance, id));
}

export class Company {
  constructor(readonly session: SessionClient) {}

  async seat(id: Actor, options?: Seat) {
    return this.session.ensureActor({ id: segment(id), standing: true, ...options });
  }

  async staff(seats: ReadonlyMap<Actor, Seat>) {
    await Promise.all([...seats].map(([id, seat]) => this.seat(id, seat)));
  }

  async conversation(id: Actor) {
    return this.session.openChild((await this.seat(id)).conversationId);
  }

  async fork(actor: Actor, point: Point) {
    return this.session.fork({ conversationId: point.conversationId, entryId: point.entryId, rebindActorId: actor, standing: true });
  }

  async branch(points: ReadonlyMap<string, Point>) {
    for (const {id,conversationId} of this.session.getSnapshot().actors) {
      if (id === "lead") continue;
      const actor = id as Actor;
      const at = points.get(id);
      if (at) { await this.fork(actor,at); continue; }
      // Pi forks at a visible entry. On a first swipe or for a later-joining
      // actor there is no earlier checkpoint, so remove the initial input too.
      const child = await this.session.openChild(conversationId);
      try {
        const first = child.getSnapshot().view.entries[0];
        if (!first) continue;
        await this.fork(actor,{conversationId,entryId:first.id});
        if (first.model?.length) await this.prepare([{actor,entryIds:[first.id]}],[]);
      } finally { await child.close(); }
    }
  }

  // Never submit into a partially corrected company. Preserve the distinction
  // between reversible window omissions and permanent removal of a known fact.
  async prepare(cuts: readonly Cut[], windows: readonly { actor: Actor; operation: Omit<WindowOperation, "conversationId"> }[]) {
    for (const { actor, entryIds, replacement } of cuts) {
      if (!entryIds.length) continue;
      const { conversationId } = await this.seat(actor);
      if (!await this.session.excise({ conversationId, actorId: actor, entryIds, replacement }))
        throw new Error("story_excise_failed");
    }
    for (const { actor, operation } of windows) {
      const { conversationId } = await this.seat(actor);
      if (!await this.session.windowOp({ ...operation, conversationId })) throw new Error("story_window_failed");
    }
  }

  async room<T>(id: string, read: (room: RoomClient) => Promise<T>) {
    const room = await this.session.openRoom(id);
    try { return await read(room); }
    finally { await room.close(); }
  }

  private async join(id: string, members: readonly Actor[]) {
    await this.room(id, async room => {
      for (const actorId of new Set(members)) {
        await this.seat(actorId);
        await room.addMember({ actorId });
      }
    });
    return id;
  }

  stage(name: string, actors: readonly Actor[]) {
    return this.join("play/" + segment(name), actors);
  }

  knot(first: Actor, second: Actor) {
    if (first === second) throw new Error("distinct_actors_required");
    const pair = [first, second].sort();
    return this.join("play/" + pair.map(segment).join("/"), pair);
  }

  draft(name: "outline" | "reply", actors: readonly Actor[]) {
    return this.join(name, actors);
  }

  leave(id: string, actorId: Actor) {
    return this.room(id, room => room.removeMember({ actorId }));
  }

  say(id: string, actorId: Actor, text: string, to?: Actor | Actor[], wake = false) {
    return this.room(id, room => room.postMessage({ actorId, text, to, wake }));
  }

  messages(id: string, actorId: Actor, limit: number, before?: number) {
    return this.room(id, room => room.listMessages({ actorId, before, limit }));
  }

  revise(id: "outline" | "reply", actorId: Actor, part: string, text: string, revision: number) {
    return this.room(id, room => room.updatePart({ actorId, part, text, revision }));
  }

  close() { return this.session.close(); }
}

// The limit applies across concurrent callers, including separate open views
// of the same chat. The owner of each slot drains its worker before releasing it.
export class Offscreen {
  readonly #queues = new Map<string, { active: number; waiting: (() => void)[] }>();

  async run<T>(host: Host, place: Place, job: Job, atOnce: number, signal: AbortSignal,
    play: (company: Company) => Promise<T>) {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(atOnce) || atOnce < 1) throw new Error("invalid_offscreen_limit");
    const key = JSON.stringify([place.user,place.chat]);
    const queue = this.#queues.get(key) ?? { active: 0, waiting: [] };
    this.#queues.set(key, queue);
    const admitted = Promise.withResolvers<void>();
    const start = () => {
      queue.active++;
      admitted.resolve();
    };
    const remove = () => {
      const at = queue.waiting.indexOf(start);
      if (at >= 0) {
        queue.waiting.splice(at, 1);
        admitted.reject(signal.reason);
      }
    };
    if (queue.active < atOnce) start();
    else queue.waiting.push(start);
    signal.addEventListener("abort", remove, { once: true });
    try { await admitted.promise; }
    finally { signal.removeEventListener("abort", remove); }
    try {
      signal.throwIfAborted();
      const company = await openCompany(host, place, job);
      try {
        signal.throwIfAborted();
        return await play(company);
      } finally { await company.close(); }
    } finally {
      queue.active--;
      queue.waiting.shift()?.();
      if (!queue.active) this.#queues.delete(key);
    }
  }
}

export async function branchCompany(host: Host, app: import("../../app").App, child: Required<Place>, from: string) {
  const { catalog } = host.daemon, id = companyId(child), source = companyId({ ...child, chat: from });
  const row = await catalog.getSession(source);
  if (!row || row.scope.user !== child.user || row.scope.chat !== from || await catalog.getSession(id)) return;
  const folder = join(host.dataDir, "sessions", id), dbPath = join(folder, "session.sqlite");
  await mkdir(folder,{ recursive: true });
  try {
    await app.workers.run("sessionStore", { path: (await catalog.location(source)).dbPath, to: dbPath });
    const now = Date.now();
    await catalog.upsertSession({ id, kind: "story", title: child.chat, createdAt: now, updatedAt: now,
      archived: false, scope: child, dbPath, meta: {} }, true);
  } catch (error) {
    if (!await catalog.getSession(id)) await rm(dbPath,{ force:true });
    throw error;
  }
}
