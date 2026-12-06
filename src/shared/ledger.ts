// Per-chat ledger contracts (DESIGN §4.3, §5.1; ARCHITECTURE §4).
//
// Stored in three places:
//   - chat metadata `lumi_rp_engine`: ChatRun;
//   - assistant message metadata `spindle_metadata.lumi_rp_engine`: MessageLedger;
//   - the shadow journal in userStorage `runs/<chatId>/journal.json`: Journal.
// The journal is authoritative; message metadata is its re-asserted mirror (DESIGN §4.3).

import type { JsonObject, JsonValue } from "./json";
import type { ClaimsPolicy } from "./claims";
import type { AdjudicationDef } from "./world";
import type {
  ActionId,
  ActivityType,
  Band,
  ChatId,
  DomainId,
  EntityId,
  FieldId,
  GenerationId,
  InterruptClass,
  Level,
  MessageId,
  RelationTypeId,
  RevisionId,
  SceneTypeId,
  StageId,
  TrackId,
  WorldId,
} from "./ids";
import type { EntityDef } from "./world";
import type { EditOp } from "./edit-ops";
import type { MindEditOp } from "./minds";
import type { ItemFix } from "./things";

export const LEDGER_NAMESPACE = "lumi_rp_engine";

/** A path hash: 32 hex digits from `hashParts` (DESIGN §4.3, path hash). */
export type PathHash = string;
/** The empty chain: the parent path of the first message. */
export const ROOT_PATH: PathHash = "00000000000000000000000000000000";

/** Identity of a piece of text: its length and hash. */
export interface ContentId {
  len: number;
  hash: string;
}

// ---------------------------------------------------------------- events

/**
 * Every event may name a group: contiguous events of one record list that share it are one unit
 * (a purchase's posting, history line and item). Plans and reads keep or skip a unit
 * whole, and a rebased view drops it whole when any member fails against the new parent.
 */
export interface EventBase {
  group?: string;
  /**
   * The groups of units before it in its record that this unit was made to put right (an Edit
   * amount's price correction ties to its purchase, a Pay another way to its payment): a rebased
   * view that drops any of them drops this unit too, unless Keep converted it, and a plan or replay
   * that skips one skips it. Every member of a unit names the same groups.
   */
  tiedTo?: string[];
}

/**
 * A unit kept apart from the unit it comes with: its group is `APART_GROUP` followed by that unit's
 * group (`apartOf`), and it sits just before it in its list. It stands only with that unit: a fold,
 * a plan or a read that drops that unit drops it too (its notes and Keep lines with it), and a
 * rebased view that keeps that unit may still drop it alone. `applyEffects` makes the rest of an
 * effect's events one unit and leaves it apart, renamed after the unit it makes. The transfer a
 * payment the story made draws from its account's overdraft link is one (DESIGN §25.10).
 */
export const APART_GROUP = "apart:";

/** The group a unit kept apart from `group` takes (`APART_GROUP`). */
export function apartOf(group: string): string {
  return `${APART_GROUP}${group}`;
}

/** Assignment: carries the final value (location, status, owner, flags, equipped). */
export interface SetEvent extends EventBase {
  type: "set";
  entity: EntityId;
  field: FieldId;
  value: JsonValue;
  /**
   * A cap rather than an assignment: a field holding a number at or below `value` (a number) keeps
   * it, and any other takes `value`. A level that falls caps each pool above its lower max with one
   * (engine/effects `followXp`), so wherever it is replayed after the pool went lower another way (a
   * rebased view, a held edit landing after a reply dealt damage) it never raises it. Events
   * recorded before it existed have none: those assign `value` wherever they apply.
   */
  atMost?: true;
}

/** Accumulator: carries a concrete delta (fuel, odometer, quantities, regard, needs). */
export interface AddEvent extends EventBase {
  type: "add";
  entity: EntityId;
  field: FieldId;
  delta: number;
}

export interface PostingLine {
  /** Account entity id; the external economy is `economy.external:<counterpartyId>`. */
  account: EntityId;
  /** Integer cents; the lines of one posting sum to zero. */
  amount: number;
}

/** A balanced double-entry posting (DESIGN §9.2 Money). */
export interface PostEvent extends EventBase {
  type: "post";
  lines: PostingLine[];
  memo: string;
  /**
   * A payment the story made (a narrated purchase or transfer, DESIGN §9.5) on an account that can
   * run a debt (§25.10): it stands on any path whatever that account covers, so a pack's funds guard
   * lets it take the account past what it allows, into overdraft or over its credit limit. One the
   * story paid from cash or savings has none, and its funds are checked as ever, as are those of
   * events recorded before it existed. An earlier build marked cash and savings payments too; those
   * stand as it wrote them.
   */
  overdraw?: true;
}

export interface LinkEvent extends EventBase {
  type: "link";
  rel: RelationTypeId;
  from: EntityId;
  to: EntityId;
  fields?: JsonObject;
  until?: number;
}

export interface UnlinkEvent extends EventBase {
  type: "unlink";
  rel: RelationTypeId;
  from: EntityId;
  to: EntityId;
}

export interface SpawnEvent extends EventBase {
  type: "spawn";
  entity: EntityDef;
}

export interface StageEvent extends EventBase {
  type: "stage";
  track: TrackId;
  to: StageId;
  /**
   * The stage the track stood at when the engine (a stage entry) or the GM's Stage moved it (DESIGN
   * §10). Such an event applies only while the track still stands there, and an entry is one unit
   * with its rewards and effects, so wherever it is replayed after the story got the track there
   * another way (a rebased view, a carried or held GM edit), it is dropped whole, never entered and
   * paid for twice. The `stage` effect, an assignment, leaves it out, and so does every event
   * recorded before it existed: those apply wherever the track stands.
   */
  from?: StageId;
  /** The minute the track entered the stage, where an Undo puts a quest back on a stage it entered before; none: now. */
  since?: number;
}

/** The clock advance applied by a turn: its elapsed time, a timelapse or an applied `time.advance`. */
export interface ClockEvent extends EventBase {
  type: "clock";
  /** How far the clock goes, in minutes; a part of a minute counts to the second (6 seconds is 0.1), and the clock sums in whole seconds (`clockPlus`). */
  minutes: number;
  cause: "tick" | "action" | "timelapse" | "advance";
  /** It states the date and time it reaches (even the moment the clock already shows), not only how far it goes: the clock is set by it (A157). */
  set?: true;
  /** The Undo of the change that set a clock nobody had set before: the clock's date is one nobody set again (A155). */
  unset?: true;
}

/** Lazy materialization: detail sampled within the entity's current representation (DESIGN §9.2). */
export interface MaterializeEvent extends EventBase {
  type: "materialize";
  entity: EntityId;
  domain: DomainId;
  generatorVersion: number;
  tablesRevision: string;
  /** The concrete events the materializer produced. */
  events: LedgerEvent[];
}

/** What a timelapse runs until (DESIGN §9.2): a duration, a day part, the next shift, commitment or arrival, a time, a track stage, or the next interrupt. `at` is minutes since the world epoch. */
export type TimelapseTarget =
  | { type: "duration"; minutes: number }
  | { type: "day_part"; dayPart: string }
  | { type: "shift" }
  | { type: "commitment" }
  | { type: "arrival" }
  | { type: "at"; at: number }
  | { type: "stage"; track: TrackId; stage: StageId }
  | { type: "interrupt" };

/** What ended a timelapse before its target (DESIGN §9.2): an interrupt class, or a character's mind at a time skip's beat (§24.7). */
export type TimelapseStop = InterruptClass | "mind";

/** Summary of a timelapse segment (DESIGN §9.2). */
export interface TimelapseEvent extends EventBase {
  type: "timelapse";
  from: number;
  to: number;
  target: TimelapseTarget;
  stoppedBy: TimelapseStop | null;
  /** Whose mind stopped it, with `stoppedBy: "mind"`. */
  mind?: EntityId;
  segment: number;
}

/** A pack event: `<packId>.<name>` with a pack-validated body. Aggregates and period closes are pack events. */
export interface PackEvent extends EventBase {
  type: `${string}.${string}`;
  data: JsonObject;
}

export type CoreEvent =
  | SetEvent
  | AddEvent
  | PostEvent
  | LinkEvent
  | UnlinkEvent
  | SpawnEvent
  | StageEvent
  | ClockEvent
  | MaterializeEvent
  | TimelapseEvent;

export type LedgerEvent = CoreEvent | PackEvent;

/** Addresses one event: in `Rec.events`, or in the `post` entry with this `seq`. */
export type EventRef = { in: "events"; index: number } | { in: "post"; seq: number; index: number };

// ---------------------------------------------------------------- records, post entries, markers

/** `narr`: a Re-narrate's reply read, as Re-narrates journaled it before reading it into the record's own `events` (P3); it folds as any entry. */
export type PostKind = "materialize" | "fix" | "confirm" | "cont" | "narr";

/** An addition to a swipe after its turn (DESIGN §4.3, `post`). */
export interface PostEntry {
  /** Chat-wide sequence number, shared with markers. */
  seq: number;
  /** P1: the parent path the entry was made under. */
  at: PathHash;
  kind: PostKind;
  events: LedgerEvent[];
  /**
   * A `fix` the player's own action made out of play (DESIGN §11), not a correction: the action and how
   * it reads ("Buy or sell investments: 10, …"), and, when it is told to the story, what the next
   * turn's Outcome says of it, in its words (`told`, recorded when it was done and never worked out
   * again, so a later settings change leaves it alone). Without `told` it is bookkeeping the story
   * doesn't hear of.
   */
  by?: { action: string; label: string; told?: string };
  /** A `fix` the GM made (`lre.edit`, a GM's minds run), not a ✎ correction of the player's: its chip says it was a GM edit (DESIGN §7). */
  gm?: true;
  /** An agent's write (AGENT-LOOP-PLAN §4): its role, its batch's key (of the operations it was asked for), the keys of those it applied, the label its writer gave it, and the knowledge it wrote under (absent: the GM's own); GM-level, never on a player surface. */
  agent?: { role: string; key: string; applied?: string[]; label: string; knowledge?: "pov" | "everyone" | "gm" };
  /**
   * What a GM edit or ✎ fix asked for (DESIGN §7, §12): its operations, or the time it set the
   * clock to. Landing after a reply it was held through, or carried after a read (a Re-read, a Retry
   * read, a Re-run's), the entry is resolved again from this against the state it then follows, so
   * it lands over whatever the story changed meanwhile (P2).
   */
  edit?: FixDirective;
}

/**
 * A workspace change one GM edit carries (DESIGN §4.4): write a file (its body a blob the writer
 * stored first), remove it, move it (its pin with it), or pin or unpin it. Every file is every
 * agent's to read: the readers an earlier build's write named are read and ignored, and an entry
 * holding its op that set them alone reads as asking for nothing, so its own events stand
 * (`parseFixOps`).
 */
export type WorkspaceOp = { op: "ws_write"; path: string; hash: string } | { op: "ws_delete"; path: string } | { op: "ws_move"; from: string; to: string } | { op: "ws_pin"; path: string; pinned: boolean };

/** The clock set as its ✎ fix sets it (`clockFix`), inside a GM edit: "YYYY-MM-DD HH:MM" in the world's calendar at the POV's place. */
export interface ClockOp {
  op: "clock";
  time: string;
}

/**
 * A field set as the player's ✎ fix sets it (`lre.fix`), inside a GM edit: under the player's rules,
 * whatever the edit around it may, so a locked field is refused and an activity set takes no old end.
 * An agent's ✎ fix is written so (`backend/agents/tools/writer.ts`), and one held through a reply is
 * worked out again under the rules it was checked with.
 */
export interface FixSetOp {
  op: "fix_set";
  entity: string;
  field: string;
  value: JsonValue;
}

/**
 * A player's change to their own thing (✎ on a thing, `lre.fix`): where it is, its home, worn or not,
 * its size, resolved under the player's rules (`engine/edits.ts`), so someone else's thing or a place
 * the player character can't see is refused.
 */
export interface FixItemOp {
  op: "fix_item";
  change: ItemFix;
}

/** What one `fix` entry asks for, in order: GM edits, plus an agent's workspace changes, clock sets and ✎ fixes, a thing's among them, and the minds controls an earlier build's GM edit recorded (`MindEditOp`: a request is refused them). */
export type FixOp = EditOp | MindEditOp | WorkspaceOp | ClockOp | FixSetOp | FixItemOp;

/** A GM edit's or ✎ fix's request, kept on its `fix` entry (`PostEntry.edit`). */
export type FixDirective = { ops: FixOp[] } | { clock: string };

/** A level change for everyone, for one detail band (stored under `tier`, the key the band ids had as tiers) or for one entity. */
export type ResolveScope = { all: true } | { tier: Band } | { entity: EntityId };

export type TimeControl = "tick" | "scale" | "pause" | "interrupt" | "speed_through" | "montage" | "unit_cap";

/** A control an earlier build wrote into every chat's starting markers (NPC model calls per timelapse, which nothing read): a stored marker keeps it and it sets nothing. */
export type RetiredTimeControl = "npc_calls";

export type TimeScope =
  | { all: true }
  | { sceneType: SceneTypeId }
  | { activity: ActivityType }
  | { interrupt: InterruptClass };

/** One pick of an Upgrade's definition merge: bring the revision's value in, or keep the chat's. */
export type UpgradePick = "take" | "keep";

/** An entity-wide pick: a new entity is created (`take`) or left out (`keep`); one gone from the revision stays (`keep`) or is removed (`remove`). */
export type EntityUpgradePick = UpgradePick | "remove";

/** The definition parts an Upgrade merges besides fields and relations. */
export const UPGRADE_ASPECTS = ["kind", "name", "tier", "agent", "levels", "class", "life"] as const;
export type UpgradeAspect = (typeof UPGRADE_ASPECTS)[number];

/**
 * The owner's picks for one entity in an Upgrade (DESIGN §4.3 `migrate`): intent only, the values
 * come from the two revisions. Anything unpicked takes the default: `take` when no applied event
 * touched it, `keep` when one did.
 */
export interface EntityPicks extends Partial<Record<UpgradeAspect, UpgradePick>> {
  entity?: EntityUpgradePick;
  fields?: Record<FieldId, UpgradePick>;
  /** Per relation type, per target (an entity or a place). */
  relations?: Record<RelationTypeId, Record<string, UpgradePick>>;
}

/** An Upgrade's picks by entity. */
export type UpgradePicks = Record<EntityId, EntityPicks>;

export type MarkerBody =
  /** With `merge`, the revision's definition changes come into the chat as the picks say; without, only the revision switches. */
  | { kind: "migrate"; to: RevisionId; merge?: UpgradePicks }
  | { kind: "resolve"; domain: DomainId; scope: ResolveScope; to: Level }
  | { kind: "time"; control: TimeControl | RetiredTimeControl; scope: TimeScope; to: JsonValue }
  /** How checks are decided in this chat from now on (DESIGN §11); `null`: the chat follows its world's again. */
  | { kind: "adjudicate"; to: AdjudicationDef | null }
  /** What something you add that the world doesn't have becomes in this chat from now on (DESIGN §9.4 player claims); `null`: the chat follows its world's again. */
  | { kind: "claims"; to: ClaimsPolicy | null }
  /** Retired (how typed attempts were read as checks, DESIGN §11): it parses and folds to nothing, so a ledger that holds one still reads. */
  | { kind: "infer"; to: JsonValue };

/** A message-level intent marker: a pure intent with no values (DESIGN §4.3). */
export type Marker = MarkerBody & {
  seq: number;
  /** P1 path tag; `null` only on starting markers, which are live on every path. */
  at: PathHash | null;
  start?: true;
};

export type RecStatus = "ok" | "degraded" | "stopped";

/** Interpretation cache entry, keyed by `hash(user text, interpret config)` (DESIGN §5.1; `interpret` runs on the helper, D10). */
export interface IntentCacheEntry {
  action: ActionId | null;
  params: JsonObject;
  probabilities: Record<string, number>;
}

export interface KeepOverlay {
  convert: EventRef[];
}

/** A post entry a swipe didn't carry over (P3: a Re-narrate's copy or a Re-run's fix that failed re-validation, or that it couldn't re-validate under a pause) or a Re-read didn't keep. */
export interface CarryDrop {
  seq: number;
  kind: PostKind;
  reason: string;
}

/**
 * The agent session's blobs a turn made (DESIGN §4.4, sessions), by hash: its own segment of the
 * main session, and a compaction's summary, or a span a rollback restored, with the span it
 * replaced; and the turn's transcript (DESIGN §4.6), with its length in characters, which GM →
 * Workspace lists under `transcripts/`. No key holds a chat id or a path, so a swipe, a Re-run or a
 * Branch needs no remapping.
 */
export interface RecSession {
  /** What the turn added to the main session. */
  segment?: string;
  /** What the session reads from in place of everything on the chain before this record. */
  summary?: string;
  /** What `summary` replaced, archived, so a rollback can bring it back. */
  archived?: string;
  /** Everything the turn's agents did (`shared/live.ts` `transcriptText`); a later read of the same reply (a Continue's, a Retry read's, a Re-read edit's) adds its own after it. */
  transcript?: string;
  /** The transcript's length in characters, so a listing needs no read of it. */
  transcriptChars?: number;
  /** When the transcript was last written (epoch ms), which the stores' retention age counts from; none on a record kept before it was noted. */
  transcriptAt?: number;
}

/** The parts of a record's session that are blobs, by hash: what the sweep keeps for the record. */
export const REC_SESSION_PARTS = ["segment", "summary", "archived", "transcript"] as const;

/**
 * What one agent's committed operation made of a turn's record (INC2-SPEC C10, attribution): the
 * role that staged it, the operation's key (the hash of the operation, so a retry is the same key),
 * and its events, `events[from]` up to but not including `events[to]`; with `seq`, those of the
 * record's `post` entry of that seq instead (a Continue's read). Why it was made stays in Diagnostics.
 */
export interface RecAgent {
  role: string;
  key: string;
  from: number;
  to: number;
  seq?: number;
}

/**
 * A harness turn's own part of its record (HARNESS-SLICE3): on the harness engine a turn is played
 * by the author and the agents it starts, in LumiAH's runtime, and what ties their work to this
 * reply lives here, so a reply holds one record. Outside every hash but the tombstone's, like
 * `session`, and read leniently (`recHarnessOf`): a damaged one costs LumiAH's session link and the
 * jobs' tie to the turn, never the turn's world changes.
 */
export interface RecHarness {
  /** The harness turns that wrote this record, oldest first: the reply's, then each Continue of it. A job is tied to its record by the turn that started it. None on a reply no turn was played for (`unplayed`). */
  turns: string[];
  /** LumiAH's own record of the latest of them, as LumiAH gave it (its session, its workspace's files, what the turn spent): LumiAH's anchor for the swipe is read from here. On a reply no turn was played for, LumiAH's record that it had no part in the reply, which names no turn of the engine's. */
  record?: JsonObject;
  /** The minutes of the scene's default tick the commit applied, because no agent of the turn said how much time it took (Settings: `agents.harness.defaultTick`). */
  defaultTick?: number;
  /**
   * Why this reply stands with no turn played: its generation was stopped, its run failed, or the
   * engine restarted while it was written. Nothing of a turn was recorded for it; the reply says so
   * to the game master, and the next turn's author is told. On a record that names turns it is
   * about what a later Continue added to the reply, which no turn was played for; the next turn
   * that writes the record (another Continue) clears it.
   */
  unplayed?: string;
  /**
   * Where the reply says something against what its turn decided or the world holds, a line each,
   * as an agent of the turn found it once the reply was written (`story_departure`): never written
   * into the world, which keeps what the turn decided. The reply says so to the player, and the
   * next turn's author is told. A Continue's turn keeps them, since the reply still says them. A
   * record without them has none.
   */
  departures?: string[];
}

// ---------------------------------------------------------------- the story record (DEPTH2-PLAN §4)

/** What a beat is: something said, something done, something that happened in the world, or a thought, which reaches no one but its owner. */
export type BeatKind = "say" | "do" | "happen" | "inner";
export const BEAT_KINDS: readonly BeatKind[] = ["say", "do", "happen", "inner"];

/** How fully a beat reached someone: all of it, part of it, or only as they were told it. */
export type BeatReach = "whole" | "part" | "told";
export const BEAT_REACHES: readonly BeatReach[] = ["whole", "part", "told"];

/** Whom a beat reached, and how: `got`, what of it they took in, in their terms (part, told); `from`, who told them (told). */
export interface Exposure {
  who: string;
  reach: BeatReach;
  got?: string;
  from?: string;
}

/**
 * One thing that happened in the story, as whoever decided it wrote it (`beat_write`): who did or
 * said what, where and when, and whom it reached. A character's agent is given only what reached
 * that person of it (`FeedItem`), never `what` unless the beat is their own.
 */
export interface Beat {
  /** Unique in the chat. */
  id: string;
  /** The harness turn that wrote it: the turn's own, or the turn a job that wrote it belongs to. */
  turn: string;
  /** Story time, as the engine keeps the clock. */
  at: number;
  /** A place's id; null where it happened nowhere the world names. */
  where: string | null;
  /** Who did it: an entity's id, "player" for the player's character, or "world". */
  by: string;
  kind: BeatKind;
  /** The event as true. */
  what: string;
  /** What someone present could sense of it. */
  surface: string;
  /** The exact words spoken, each a quote. */
  quotes?: string[];
  /** Whom it was addressed to, by entity id. */
  to?: string[];
  exposure: Exposure[];
  /** The agent that decided it (its definition's id) and the instance it ran as. */
  decidedBy: { agent: string; as?: string };
  /** The draft it settles. */
  settles?: string;
  /** Why it no longer stands: a later correction's (`BeatStrike`), as the path reads it; never written with the beat. */
  struck?: string;
  /** A beat recorded afterwards from the chat's past: the stretch of messages it was read from, by the ids of its first and last. */
  past?: { from: string; to: string };
}

/** A beat that no longer stands, and why: a correction, kept on the record of the turn that made it, so it is undone with that turn. */
export interface BeatStrike {
  beat: string;
  why: string;
}

/** Someone's place in the story as the author casts them: an extra has no mind and is voiced by the author, a supporting character has a short profile the author keeps, a principal has an agent and mind of their own. */
export type CastStanding = "extra" | "supporting" | "principal";
export const CAST_STANDINGS: readonly CastStanding[] = ["extra", "supporting", "principal"];

/** One person's casting as it stands: the author's standing for them and why, the player's pin, and the last beat their mind took in (`digestedTo`, a beat's id). */
export interface Cast {
  entity: string;
  standing: CastStanding;
  /** The player pinned the standing: the author can't change it. */
  pinned?: boolean;
  why?: string;
  digestedTo?: string;
}

/** How a stretch of story is treated: T1 the characters live it, T2 the author plays every part, T3 the author and game master decide it and brief the characters, T4 the author just writes it. */
export type DraftTier = 1 | 2 | 3 | 4;
export const DRAFT_TIERS: readonly DraftTier[] = [1, 2, 3, 4];
export type DraftState = "open" | "settled" | "dropped" | "stale";
export const DRAFT_STATES: readonly DraftState[] = ["open", "settled", "dropped", "stale"];

/** The point of the chat a draft was written against: a message and the swipe it showed, and the number of the record it held (`Rec.seq`), which a Branch's copy keeps where the message's id doesn't. */
export interface DraftBasis {
  messageId: string;
  swipeId: number;
  seq?: number;
}

/** Off-screen work kept until the story needs it: what happens, how it is to be treated, who and where it concerns, and when in story time. */
export interface Draft {
  id: string;
  what: string;
  tier: DraftTier;
  /** The people it names, by entity id. */
  who: string[];
  /** The places it names, by place id; none for a draft that names none. */
  where?: string[];
  /** When it happens, in story time. */
  when: number;
  basis: DraftBasis;
  state: DraftState;
  notes?: string;
}

/**
 * The story's part of a record: what the record's turn, and every job tied to it, wrote of the story
 * record. Each list holds that turn's own: the beats it wrote, the beats it struck, each person's
 * casting as it set it, each draft as it left it. Outside every hash but the tombstone's, as `harness`
 * is, so it follows swipes and branches with the record and moves no path; read leniently
 * (`recStoryOf`), a record without it holding none.
 */
export interface RecStory {
  beats?: Beat[];
  struck?: BeatStrike[];
  cast?: Cast[];
  drafts?: Draft[];
}

/**
 * One edit the final review made (`Rec.finalEdits`): a line of a part rewritten or taken out, by
 * where it stood (`at`, from 0 among the part's lines) and what it said (`line`), or text added at
 * the part's end. Texts are as the narrator reads them, neutralized as every engine text is; one
 * that holds several lines adds them all.
 */
export type FinalEdit =
  | { op: "replace"; part: string; at: number; line: string; text: string }
  | { op: "append"; part: string; text: string }
  | { op: "drop"; part: string; at: number; line: string };

const isAt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** A turn's edits as stored: each well-formed one, in order; anything else (none, or written by another build) reads as none. */
export function finalEditsOf(raw: unknown): FinalEdit[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e): FinalEdit[] => {
    if (typeof e !== "object" || e === null || Array.isArray(e)) return [];
    const r = e as Record<string, unknown>;
    if (typeof r.part !== "string") return [];
    if (r.op === "append") return typeof r.text === "string" ? [{ op: "append", part: r.part, text: r.text }] : [];
    if (!isAt(r.at) || typeof r.line !== "string") return [];
    if (r.op === "drop") return [{ op: "drop", part: r.part, at: r.at, line: r.line }];
    return r.op === "replace" && typeof r.text === "string" ? [{ op: "replace", part: r.part, at: r.at, line: r.line, text: r.text }] : [];
  });
}

/** One swipe's turn record (DESIGN §4.3, `Rec`). */
export interface Rec {
  v: 1;
  /** World revision the turn was planned under. */
  defHash: RevisionId;
  /** Chat-wide sequence number taken when the record was made, so every record is distinct (tombstones match it). */
  seq: number;
  swipeHash: ContentId;
  /** The parent path the turn was planned at; "" on a bare record (no turn: it holds only an accepted identity or player entries). */
  path: PathHash;
  /**
   * Read on another chain: the one the turn was planned on was gone when it committed (DESIGN
   * §4.3). It keeps `path`, so what was made there travels with it, but folds as a rebased view
   * everywhere, on that path too.
   */
  readElsewhere?: true;
  seed: string;
  /** How many leading `events` were planned before the reply. */
  pre: number;
  events: LedgerEvent[];
  post: PostEntry[];
  markersApplied: number;
  keep?: Record<PathHash, KeepOverlay>;
  status: RecStatus;
  undone: EventRef[];
  intents: Record<string, IntentCacheEntry>;
  /** Entries dropped when carried onto this swipe or past a Re-read; the folds report them as `not_carried` notes. Outside every hash. */
  dropped?: CarryDrop[];
  /** Content accepted without being read: an assistant edit or an unread Continue (DESIGN §4.3). Outside every hash. */
  accepted?: ContentId;
  diag?: string;
  /** The hash of the prompt set the turn's narrator prompt was made from (DESIGN §6.12), which a Re-narrate may use again. Outside every hash. */
  prompts?: string;
  /**
   * The turn's agent session blobs (DESIGN §4.4): outside every hash but the tombstone's, like
   * `diag`, written at the turn's close and never once the next turn is planned
   * (`LedgerCore.recordSession`). Only the agent stores read it, each checking it as they go, so a
   * damaged one costs the session link, never the turn's world changes.
   */
  session?: RecSession;
  /**
   * An agent turn's committed operations, each with its events' range (`RecAgent`): outside every
   * hash but the tombstone's, like `diag`, written at the turn's close and never once the next turn
   * is planned (`LedgerCore.recordAgents`). GM-level, never on a player surface.
   */
  agents?: RecAgent[];
  /**
   * An agent turn whose minds' memory and consolidation run first in the next turn's pre phase
   * (before the next turn), whose pre events they are: this record
   * holds none of them. Outside every hash but the tombstone's.
   */
  memoryNext?: true;
  /**
   * What the turn's final review changed in the narrator's prompt (DESIGN §4.6), each edit in order,
   * which a Re-narrate tells again: outside every hash but the tombstone's, written with the record
   * and read leniently (`finalEditsOf`), so a damaged one costs only the edits, never the turn.
   */
  finalEdits?: FinalEdit[];
  /**
   * Each part of the narrator's prompt the turn's final review saw, by part id, as the engine made it
   * (`hashParts` of its text), so the next turn's review, scoped to what changed, makes this one's
   * edits again on a part that reads the same: outside
   * every hash but the tombstone's, read leniently (`finalPartsOf`), a damaged one costing only that.
   */
  finalParts?: Record<string, string>;
  /** A harness turn's own part (`RecHarness`): outside every hash but the tombstone's, written at the turn's close and whenever LumiAH writes its record for the swipe (`LedgerCore.recordHarness`). */
  harness?: RecHarness;
  /** The story record's part (`RecStory`): outside every hash but the tombstone's, written as its turn commits and by the jobs tied to it. */
  story?: RecStory;
}

/** `spindle_metadata.lumi_rp_engine` on an assistant message. Swipe keys are decimal indexes. */
export interface MessageLedger {
  v: 1;
  swipes: Record<string, Rec>;
  markers: Marker[];
}

/** Chat metadata `lumi_rp_engine`. */
export interface ChatRun {
  v: 1;
  worldId: WorldId;
  /** The world revision the chat was attached to; its starting `migrate` marker repeats it. */
  revision: RevisionId;
  runSeed: string;
  startedAt: number;
}

// ---------------------------------------------------------------- shadow journal

/** One message in the chain snapshot: what classification diffs against (DESIGN §4.3). */
export interface ChainEntry {
  id: MessageId;
  isUser: boolean;
  swipeId: number;
  swipeCount: number;
  content: ContentId;
  /** The message's parent path when the snapshot was taken (live-marker moves on deletion use it). */
  parentPath: PathHash;
}

/** A content edit pauses later records until Keep or Discard (DESIGN §4.3). */
export interface Pause {
  /** The edited message. */
  messageId: MessageId;
  /** Its content after the edit. */
  content: ContentId;
}

/** A discarded record, matched by message id, `swipeHash` and stored-record hash. */
export interface Tombstone {
  messageId: MessageId;
  swipeHash: ContentId;
  recHash: string;
}

/**
 * A user write the journal holds while a window is open (P2): a reply's, or an engine run's
 * pre-reply window (`Journal.prereply`).
 */
export type HeldWrite = (
  | { kind: "post"; id: string; target: "head"; entry: Omit<PostEntry, "seq" | "at"> }
  | { kind: "marker"; id: string; target: "head"; body: MarkerBody }
  | { kind: "keep"; id: string; messageId: MessageId; parentPath: PathHash; convert: EventRef[] }
  | { kind: "discard"; id: string; after: MessageId }
  /** Re-read edit: re-extracts the record's post-step events from its accepted text when journaled (DESIGN §4.3). */
  | { kind: "reread"; id: string; messageId: MessageId; swipeId: number }
  /** Retry read: extracts a stopped head Continue's partial suffix into a `cont` entry (DESIGN §5.1 step 6). */
  | { kind: "retry_read"; id: string; messageId: MessageId; swipeId: number }
  /**
   * An undo chip: the referenced events of the head record stop folding (`Rec.undone`; DESIGN §11,
   * D4). `entry` names a post entry by its seq (a ✎ fix's or GM edit's Undo, a confirmed change's)
   * to take back whole as it stands when the undo is journaled, every event it holds then, so a write
   * journaled between the tap and the undo (an earlier held Undo, a Re-read) that worked its request
   * out again can't leave the undo naming the wrong part.
   */
  | { kind: "undo"; id: string; messageId: MessageId; swipeId: number; refs: EventRef[]; entry?: number }
);

export interface HeldEntry {
  write: HeldWrite;
  /** Windows open when the write was made; it is journaled once all have closed. */
  waitFor: GenerationId[];
}

/** A held write that couldn't be made when its window closed (P2): kept so the player is told, until they dismiss the notice. */
export interface RefusedWrite {
  write: HeldWrite;
  /** The validator's reason, which may name hidden things: the GM view shows it; the player's notice words the write itself. */
  reason: string;
  /** The head assistant message when it was refused (its notice shows there), or null. */
  messageId: MessageId | null;
}

export type GenerationKind = "normal" | "regenerate" | "swipe" | "continue" | "impersonate" | "renarrate";

/** The shadow `pending` entry of one in-flight turn (DESIGN §5.1 steps 1 and 2). */
export interface PendingTurn {
  generationId: GenerationId;
  kind: GenerationKind;
  /** Target message; `null` until known (Continue: until `GENERATION_ENDED`). */
  messageId: MessageId | null;
  swipeId: number | null;
  /** Whether the context handler stored a plan; a turn without one commits `degraded`. */
  planned: boolean;
  /** The chain the plan was folded on, up to the target's parent. */
  chain: ChainEntry[];
  /** P4: pinned hashes of the user messages the turn answers. */
  userMessages: Record<MessageId, ContentId>;
  /** P4: re-renders accepted inside this turn's window. */
  rerendered: Record<MessageId, ContentId>;
  /** Set once the reply's save was seen; P4 re-renders are accepted only after it. */
  saved: boolean;
  seed: string;
  markersApplied: number;
  /** The target's parent path when planned (before P4 re-renders); a swipe or regenerate takes it as it starts, so one that gets no plan still knows where it was made (P3). */
  parentPath: PathHash;
  /** Planned (`pre`) events. */
  events: LedgerEvent[];
  /** Starting markers allocated at planning, attached to the first record that holds events (L20). */
  startMarkers: Marker[];
  /** Continue: the head message and its swipe's captured content. */
  continueHead?: MessageId;
  captured?: ContentId;
  /** Re-narrate source (P3). */
  renarrateOf?: { messageId: MessageId; swipeId: number };
  /**
   * A swipe's or Regenerate's source (P3, L43), a Re-narrate's too: the swipe of its target it was
   * made from, the one shown as its new swipe was added (a Regenerate adds it last, whichever showed),
   * whether it holds a record or not; deleted while the turn is in flight, the swipe below it, or -1
   * (nothing) when it was the first. What a Re-run carries, and the texts it is sent, are those of the
   * nearest swipe at or before it holding a live record, never a later one.
   */
  rerunOf?: { messageId: MessageId; swipeId: number };
  /** Re-narrate: the source's live fixes and materializations, with their `seq`s and the new parent path as `at`, carried at commit after the reply's read (P3). */
  copies?: PostEntry[];
  /** Re-narrate: the source's undos of the copies' events, which stay undone. */
  undone?: EventRef[];
  /** Re-narrate: copies a plan journaled before copies were carried at commit had already dropped (P3), still noted. */
  dropped?: CarryDrop[];
  /** The prompt set the engine run made the turn's narrator prompt from (DESIGN §6.12), recorded on the turn's record at commit. */
  prompts?: string;
  /** An agent turn whose memory runs before the next turn (`Rec.memoryNext`), recorded on its record at commit. */
  memoryNext?: true;
  /** An agent turn's committed operations among its planned events (`Rec.agents`), recorded on its record at commit; a Re-narrate copies its source's with its `pre`. */
  agents?: RecAgent[];
  /** What the turn's final review changed in the narrator's prompt (`Rec.finalEdits`), recorded on its record at commit; a Re-narrate copies its source's and keeps those it told again. */
  finalEdits?: FinalEdit[];
  /** Each part the turn's final review saw, as made (`Rec.finalParts`), recorded on its record at commit. */
  finalParts?: Record<string, string>;
}

/** Latest journal state of one message's ledger. */
export interface JournalMessage {
  ledger: MessageLedger;
  /** True once the metadata mirror holds this state. */
  flushed: boolean;
}

export interface Journal {
  v: 1;
  chatId: ChatId;
  /** Last issued chat-wide `seq`; never reused (L9). */
  seq: number;
  chain: ChainEntry[];
  messages: Record<MessageId, JournalMessage>;
  pauses: Pause[];
  tombstones: Tombstone[];
  held: HeldEntry[];
  /** Open in-flight windows (P2). */
  windows: GenerationId[];
  /**
   * Open pre-reply windows (P2), by engine run id: a run's, from its start until the generation
   * that takes its turn takes the window over, or the run ends without a reply. At most one is open.
   * It holds every write made meanwhile, so none makes the turn stale. Apart from `windows`: a turn
   * being planned is not in flight. Absent when none.
   */
  prereply?: GenerationId[];
  pending: Record<GenerationId, PendingTurn>;
  /** Whether the starting markers have been written for this chat (L20). */
  started: boolean;
  /** The chat run the journal belongs to; a journal from another run (a re-attached world) is reset. */
  run?: { worldId: WorldId; runSeed: string };
  /** Held writes refused when their window closed, newest last (a few at most); absent when none. */
  refused?: RefusedWrite[];
}

// ---------------------------------------------------------------- fold outputs

/** `fix`: a ✎ fix or GM edit in the Journal (built by the view, never by a fold); `not_carried`: an entry a swipe or a Re-read dropped (`Rec.dropped`). */
export type NoteKind = "dropped" | "inert" | "not_carried" | "tombstoned" | "note" | "fix";

/** A derived Journal note (L16: every stored entry the fold doesn't apply has one). */
export interface JournalNote {
  kind: NoteKind;
  messageId: MessageId;
  ref: EventRef | { marker: number } | null;
  text: string;
  /** A `fix` note's maker, where the main agent's digest frames it apart (DESIGN §11): the player's out-of-play action told to the story or not, or the GM's (an edit, an applied review card). Absent: a ✎ correction. */
  source?: "told" | "untold" | "gm";
}

/** One line of a Keep report (DESIGN §4.3). */
export interface KeepLine {
  messageId: MessageId;
  parentPath: PathHash;
  ref: EventRef | { marker: number };
  status: "dropped" | "inert" | "converted";
  text: string;
  /** The dropped event's group, when it belongs to one: its members drop and convert as one unit. */
  group?: string;
}

/** How a message folded. */
export type MessageFold = "user" | "plain" | "on_path" | "view" | "paused" | "tombstoned";
