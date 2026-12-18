// RPE's side of the relay (STANDALONE-PLAN §4.3, §18.1 row 0.6): live updates for a Lumiverse page that
// cannot reach RPE directly. A page asks the extension to follow a chat; the extension tells RPE's live
// route; RPE follows the chat in its live hub for that page, and sends what comes on its relay socket,
// a socket into Lumiverse kept for nothing else, for the extension to hand to the page.
//
// Why a socket of its own, and why coalesced: Lumiverse lets a socket's sender get only 16 frames ahead
// of its handler before it stops reading, closes the socket when it is not back down to 4 within 10
// seconds, and closes it at once past 64 frames or 8 MiB (`ws/receive-queue.ts:21-25`, `:81-95`,
// `:142-145`); a frame over 1 MiB, or 4 MiB for an extension's message, is dropped unseen
// (`ws/handler.ts:262-281`). A busy turn makes hundreds of updates a second, which would close any
// socket that sent each as a frame of its own: on the event socket that would cut RPE off from the
// user's chats. §5.3 pulls one list per page per flush from the bounded
// hub. A split list is charged to the same budget until its final part.

import { LIVE_JOBS, LIVE_USER, LiveBudget, type Following } from "../../app/live";
import type { Clock } from "../../shared/host-contracts";
import { isRecord } from "../../shared/json";
import { readToRpe, type LiveAsk, type LiveFrame, type MissingPermission, type Registration } from "./pipe-wire";
import type { LumiverseSocket } from "./socket";

export interface RelaySettings {
  /** How often queued batches go out: at most one frame per page each time. */
  flushMs: number;
  /** The longest a frame's data may be, in bytes; a longer list goes in parts. */
  frameChars: number;
  /** How long a page's follow lasts unless the page asks again. */
  leaseMs: number;
  /** How much a page may have waiting, in bytes, before the hub is asked to hold its chats' events. */
  holdChars: number;
  /** How long after the extension refused RPE's registration, or RPE could not send it, RPE registers again. */
  retryMs: number;
}

/** Fixed defaults: ten frames a second per page; frames far under Lumiverse's 1 MiB; a follow the page renews every 20 s outlives two missed renewals; a second's worth of frames waiting; a refused registration tried again twice a minute. */
export const RELAY_DEFAULTS: RelaySettings = { flushMs: 100, frameChars: 256 * 1024, leaseMs: 60_000, holdChars: 1024 * 1024, retryMs: 30_000 };

/** A chat followed in RPE's live hub for a page. */
export type LiveFollowing = Pick<Following, "buffer" | "pull" | "stop">;

export interface RelayDeps {
  /** The relay socket: a `LumiverseSocket` opened with a frontend session of its own. */
  socket: LumiverseSocket;
  /** Lumiverse's id for the extension, which frames are addressed to. */
  extension(): Promise<string>;
  /** What RPE tells the extension of itself, each time the socket opens; null while it cannot say (its server not listening yet). */
  registration(): Registration | null;
  /** RPE's live hub: a chat's batches as their JSON text, in order, from now; `take` answers false when the page is full. */
  follow(chat: string, take: (text: string) => boolean): LiveFollowing;
  clock: Pick<Clock, "now" | "setTimeout" | "clearTimeout">;
  /** Whether the extension holds RPE's registration, each time that is known: null when it took it; else why not, in words a user is shown. */
  held(why: string | null): void;
  /** What the extension says it is missing, each time it says so: RPE's UI shows it. */
  permissions(missing: MissingPermission[]): void;
  /** The extension's build, each time it takes RPE's registration; null where it does not say. */
  extensionBuild(build: string | null): void;
  /** Its limits, read at each use (the door's settings, `settings.ts`); `RELAY_DEFAULTS` when not given. */
  settings?: () => RelaySettings;
}

interface Subscription {
  follow: LiveFollowing;
  until: number;
}

interface Pending {
  chat: string;
  seq: number;
  pieces: string[];
  index: number;
  bytes: number;
  valid(): boolean;
  missed: string;
}

interface Page {
  chats: Map<string, Subscription>;
  ready: Set<string>;
  budget: LiveBudget;
  pending?: Pending;
  seq: number;
}

/** Account for the outer JSON string too. A non-BMP code point always
 * travels intact. The part index and count fit in the reserved digits. */
function parts(data: string, capacity: number): string[] {
  if (capacity < 4) return [];
  const pieces: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < data.length; i++) {
    const code = data.charCodeAt(i);
    const size = code === 34 || code === 92 ? 2 : code < 128 ? 1 : code < 2048 ? 2 : code >= 0xd800 && code < 0xdc00 ? 4 : 3;
    if (bytes + size > capacity) {
      pieces.push(data.slice(start, i));
      bytes = 0;
      start = i;
    }
    bytes += size;
    if (size === 4) i++;
  }
  pieces.push(data.slice(start));
  return pieces;
}

export class Relay {
  private readonly pages = new Map<string, Page>();
  private expiry: unknown = null;
  private registered?: string;
  private registering?: string;
  private allowed = false;
  private epoch = 0;
  private high = 0;
  private timer: unknown = null;
  /** The next registration, armed while the extension does not hold RPE's. */
  private retry: unknown = null;
  private extensionId: string | null = null;
  private offs: (() => void)[] = [];

  constructor(private readonly deps: RelayDeps) {}

  /** Its limits as they stand now: a change holds from the next flush, frame, follow or registration on. */
  private get settings(): RelaySettings {
    return this.deps.settings?.() ?? RELAY_DEFAULTS;
  }

  /**
   * Registers with the extension each time the relay socket opens, and each time Lumiverse starts the
   * extension again (`SPINDLE_EXTENSION_LOADED`, sent to every socket), since a restarted worker
   * knows only what its storage holds; and hears what the extension says back. While the extension
   * refuses RPE's registration, or RPE cannot send it, RPE sends it again every `retryMs`: a grant
   * the extension was waiting for, or an extension installed only now, needs nothing more.
   */
  start(): void {
    this.offs.push(
      this.deps.socket.onState((state) => {
        if (state.state !== "open") this.invalidate();
      }),
      this.deps.socket.onOpen(() => void this.register()),
      this.deps.socket.onEvent((event, payload) => {
        if (!isRecord(payload) || payload.extensionId !== this.extensionId) return;
        if (event === "SPINDLE_EXTENSION_UNLOADED") {
          this.invalidate();
          return;
        }
        if (event === "SPINDLE_EXTENSION_LOADED") {
          void this.register();
          return;
        }
        if (event !== "SPINDLE_FRONTEND_MSG" || !this.deps.socket.open) return;
        const said = readToRpe(payload.data);
        if (said === null) return;
        const allowed = !said.missing.some((m) => m.permission === "cors_proxy" || m.permission === "ui_panels");
        if (!allowed) this.clear();
        this.allowed = allowed;
        if (said.rpe === "registered") {
          if (!this.registering || this.deps.registration()?.key !== this.registering) return;
          this.registered = this.registering;
          this.held(null);
          this.deps.extensionBuild(said.build ?? null);
        } else if (said.rpe === "refused") this.held(`RPE's extension in Lumiverse refused RPE's registration: ${said.why}`);
        this.deps.permissions(said.missing);
      }),
    );
  }

  private invalidate(): void {
    this.epoch++;
    this.registered = this.registering = undefined;
    this.allowed = false;
    this.clear();
  }

  stop(): void {
    for (const off of this.offs) off();
    this.offs = [];
    this.invalidate();
    if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
    this.timer = null;
    if (this.retry !== null) this.deps.clock.clearTimeout(this.retry);
    this.retry = null;
  }

  private async register(): Promise<void> {
    this.invalidate();
    const epoch = this.epoch;
    try {
      const id = this.extensionId ?? await this.deps.extension();
      if (this.epoch !== epoch || !this.deps.socket.open) return;
      this.extensionId = id;
      const registration = this.deps.registration();
      if (registration === null) {
        this.held("RPE did not register with its extension in Lumiverse yet: its server is not listening.");
        return;
      }
      this.registering = registration.key;
      if (!this.deps.socket.send({ type: "SPINDLE_BACKEND_MSG", extensionId: id, payload: { rpe: "register", registration } })) {
        this.invalidate();
      }
    } catch (error) {
      if (this.epoch !== epoch) return;
      this.held(`RPE could not register with its extension in Lumiverse: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Whether the extension holds RPE's registration now, said on; while it does not, RPE registers again in `retryMs`. */
  private held(why: string | null): void {
    // A word that comes after the relay stopped is no one's to hear.
    if (this.offs.length === 0) return;
    if (why !== null) this.invalidate();
    this.deps.held(why);
    if (why === null) {
      if (this.retry !== null) this.deps.clock.clearTimeout(this.retry);
      this.retry = null;
    } else if (this.retry === null) {
      this.retry = this.deps.clock.setTimeout(() => {
        this.retry = null;
        // A closed socket registers when it opens again.
        if (this.deps.socket.open) void this.register();
      }, this.settings.retryMs);
    }
  }

  /** A renewal extends only the exact page and chat. */
  ask(ask: LiveAsk): boolean {
    const now = this.deps.clock.now();
    this.sweep(now);
    if ("gone" in ask) {
      this.drop(ask.page);
      return true;
    }
    let page = this.pages.get(ask.page);
    const { chat } = ask;
    if (!ask.follow) {
      if (page) this.remove(ask.page, page, chat);
      return true;
    }
    if (!this.registered || this.deps.registration()?.key !== this.registered || !this.allowed || !this.deps.socket.open ||
        (chat.startsWith("~") && chat !== LIVE_JOBS && chat !== LIVE_USER)) return false;
    if (!page) {
      const target: Page = {
        chats: new Map(), ready: new Set(), seq: this.high,
        budget: new LiveBudget(() => this.settings.holdChars - (target.pending?.bytes ?? 0)),
      };
      this.pages.set(ask.page, page = target);
    }
    const until = now + this.settings.leaseMs;
    const slot = page.chats.get(chat);
    if (slot) slot.until = until;
    else {
      const target = page;
      const follow = this.deps.follow(chat, () => false);
      follow.buffer(page.budget, () => {
        target.ready.add(chat);
        this.arm();
      });
      page.chats.set(chat, { follow, until });
    }
    this.expire();
    return true;
  }

  following(): Map<string, string[]> {
    this.sweep(this.deps.clock.now());
    return new Map([...this.pages].map(([id, p]) => [id, [...p.chats.keys()]]));
  }

  private remove(id: string, page: Page, chat: string): void {
    page.chats.get(chat)?.follow.stop();
    page.chats.delete(chat);
    page.ready.delete(chat);
    if (page.pending?.chat === chat) page.pending = undefined;
    if (!page.chats.size) this.drop(id);
  }

  private drop(id: string): void {
    const page = this.pages.get(id);
    if (!page) return;
    for (const slot of page.chats.values()) slot.follow.stop();
    this.pages.delete(id);
    if (!this.pages.size) {
      if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
      if (this.expiry !== null) this.deps.clock.clearTimeout(this.expiry);
      this.timer = this.expiry = null;
    }
  }

  private clear(): void {
    for (const id of this.pages.keys()) this.drop(id);
  }

  private sweep(now: number): void {
    for (const [id, page] of this.pages) {
      for (const [chat, slot] of page.chats) if (slot.until <= now) this.remove(id, page, chat);
    }
  }

  private expire(): void {
    if (this.expiry !== null || !this.pages.size) return;
    let next = Infinity;
    for (const page of this.pages.values()) for (const slot of page.chats.values()) next = Math.min(next, slot.until);
    this.expiry = this.deps.clock.setTimeout(() => {
      this.expiry = null;
      this.sweep(this.deps.clock.now());
      this.expire();
    }, Math.max(0, next - this.deps.clock.now()));
  }

  private arm(): void {
    if (this.timer !== null) return;
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.settings.flushMs);
  }

  /** One pending list per page. A busy chat rejoins at the back of the
   * ready set, so other slots can advance even under sustained pressure. */
  private flush(): void {
    this.sweep(this.deps.clock.now());
    const extensionId = this.extensionId;
    const registration = this.deps.registration();
    if (!extensionId || !this.deps.socket.open || !this.allowed || !registration || registration.key !== this.registered) {
      this.clear();
      return;
    }
    const { frameChars, holdChars } = this.settings;
    for (const [id, page] of this.pages) {
      page.budget.trim();
      const envelope = (seq: number, data: string, part?: LiveFrame["part"]) => ({
        type: "SPINDLE_BACKEND_MSG", extensionId,
        payload: { rpe: "live", key: registration.key, page: id, seq, data, part },
      });
      const capacity = Math.min(frameChars, 1024 * 1024) -
        Buffer.byteLength(JSON.stringify(envelope(page.seq + 1, "", { index: Number.MAX_SAFE_INTEGER, count: Number.MAX_SAFE_INTEGER })));
      if (capacity < 4) {
        this.drop(id);
        continue;
      }
      if (!page.pending) {
        const chat = page.ready.values().next().value;
        if (chat === undefined) continue;
        page.ready.delete(chat);
        const batch = page.chats.get(chat)?.follow.pull();
        if (!batch) continue;
        const text = `[${batch.text}]`;
        page.pending = { chat, seq: ++page.seq, valid: batch.valid, missed: batch.missed,
          pieces: parts(text, capacity), bytes: Buffer.byteLength(text), index: 0 };
      }
      const next = page.pending;
      const piece = next.pieces[next.index]!;
      // A changed grant or reduced setting fences the entire list. A
      // partial list cannot be continued under another scope or budget.
      if (!next.valid() || next.bytes > holdChars || Buffer.byteLength(JSON.stringify(piece)) - 2 > capacity) {
        const text = `[${next.missed}]`;
        next.seq = ++page.seq;
        next.pieces = parts(text, capacity);
        next.index = 0;
        next.valid = () => true;
        next.bytes = Buffer.byteLength(text);
      }
      page.budget.trim();
      this.high = Math.max(this.high, next.seq);
      const count = next.pieces.length;
      const frame = envelope(next.seq, next.pieces[next.index]!, count > 1 ? { index: next.index, count } : undefined);
      if (this.deps.socket.send(frame)) {
        if (++next.index === count) page.pending = undefined;
      }
      if (page.pending || page.ready.size) this.arm();
    }
  }
}
