// The Cast page (plan §14 Cast, §7; build 4: the Cast page as the sheet): the owner's view of a chat's cast, and his hand on it. The cast
// listed by casting: the principals; the supporting characters under their group, with the state of the ensemble that plays them; the
// extras with their line; those not cast yet. One opened is its sheet, in the order of the design (2.1.7): who they are, how they look,
// how they speak with lines of their own, their past, what they want and plan, whom they know and how, what they know, what they remember
// (with what waits for its own agent and the press that has it take it in), what they own (the world's person, its game side, its money,
// where it is while away), the lore bound to them (the sources a base was drawn from, read live in Lumiverse), the notes kept on them (his
// notes, and the mind files a migration carried word for word), its casting with its group and parking, and its session
// (`cast-session.tsx`). A casting's share of the sheet is shown, and every other section that holds anything; an empty one outside the
// share is offered to add. Nothing is cut by what a character knows: struck entries are marked struck, secrets and plans are shown. An
// entry can be struck, or its strike taken back; a perception written for a turn the character was on stage in and has none of; its
// casting set or pinned with its group and parking; its base redrawn, appearance and lines included; a source bound, said again or taken
// away; the person it is named; a note kept, changed or taken away; and the page says what the cast did with each. A character can be read
// as it stood at a turn; a turn that was joined to another is shown at the turn it joined, and said so. It reads when it opens, after each
// edit, and when the chat's live view says its record changed or a run began or ended.

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { CastMemberRow, CastPressesReply, CastReply, BaseDocument, CarriedKnowledgeRow, CharacterListName, CharacterReply, DefinitionRun, EntryRow, EntryCounts, EntryItems, CastStrikeReply, CastRole, JobView, KnowledgeItems, MemoryBand, PerceptionRecordReply } from "../../shared/api";
import { groupKey } from "../../shared/cast-group";
import { isRecord } from "../../shared/json";
import { useApp } from "../app";
import { Badge, Banner, Button, Disclosure, Empty, PageHeader, Pre, Row, SearchField, Section } from "../../frontend/components";
import { isJoined, replyOf, type RpeClient } from "../client";
import { onChatChange } from "../live/chat-refresh";
import { type EntryCardProps, Fields, type StrikeAsk } from "../records";
import { counted, errorWords, num } from "../words";
import type { PageEntry } from "../page-entry";
import { KeptSlot } from "../kept/slot";
import { useUiSettings } from "../ui-settings";
import { BASE_WORDS, BaseEditor, CastingEditor, type CastEdit, type Drafts, NoteLine, NoteWriter, PerceptionWriter, PersonEditor, SourceBinder, SourceLine, WordingEditor } from "./cast-edit";
import { type SessionState, sheetCall } from "./cast-routes";
import { CastEntry, MaterialReality, SecretLens, SessionPanel, WriteSource } from "./cast-session";
/** How many of the latest turns the page looks through for one a character was on stage in and has no perception of. */
const STAGE_TURNS = 12;
/** What the page shows: the cast, the character open with its record, what is being read, and the last strike and edit with what came of them. */
export interface CastShown {
  list: CastReply | null;
  /** The state of each group's ensemble, by the group's key (`groupKey`, the server's rule); null where it could not be read. */
  ensembles: Readonly<Record<string, SessionState | null>>;
  /** What the list is narrowed to: words a name, a line or a group holds. */
  find: string;
  open: string | null;
  character: CharacterReply | null;
  loading: boolean;
  /** What could not be read, in RPE's words. */
  problem: string | null;
  /** The entry whose strike is out now. */
  striking: string | null;
  struck: { ask: StrikeAsk; answer: CastStrikeReply } | null;
  /** Why the last strike was not done, in the cast's words. */
  strikeProblem: string | null;
  /** The turn the character is read at; null: the chat's newest. */
  at: string | null;
  /** The turn asked for was joined to another: the character is shown at the turn it joined. */
  joined: { turn: string; joined: string } | null;
  /** How far back each list is read: how many of its newest entries it passes over. */
  skips: Partial<Record<CharacterListName, number>>;
  /** The perception record of the latest turns: who was on stage, and of whom has none of a turn. */
  stage: PerceptionRecordReply | null;
  /** The kind of edit that is out now. */
  editing: CastEdit["what"] | null;
  /** What the last edit did: whether anything changed, and what it left, in the cast's words. */
  edited: { edit: CastEdit["what"]; changed: boolean; notes: string[] } | null;
  /** Why the last edit was not done, in the cast's words. */
  editProblem: string | null;
  /** What is typed in the forms and not sent, by the name of the field. */
  drafts: Drafts;
  /** The press that starts the jobs in which characters' own agents take in what waits: the open character's, or from the list everyone's who holds any; null while it is not pressed. */
  takeIn: TakeInShown | null;
  /** The press that starts the jobs in which the agents that play characters put their records in order: the open character's, or from the list everyone's with something waiting; null while it is not pressed. */
  inOrder: InOrderShown | null;
  /** Previews for the three Cast page presses (Weigh what is carried, Go over what is known, Prepare the understudy) and their listed jobs. */
  presses: CastPressesReply | null;
  /** Where an active Cast page press stands (confirm, out, started, refused). */
  pressState: CastPressShown | null;
}

/** One of the three Cast page presses (`4.01-tasks.md` §5.4). */
export type CastPressKind = "weigh" | "known" | "prepare";

export interface CastPressShown {
  press: CastPressKind;
  stage: "asked" | "out" | "started" | "refused";
  summary: string | null;
  problem: string | null;
}
/** A step of that press: asked (the confirm shown), go (started), cancel (not now). */
export type TakeInStep = "ask" | "go" | "cancel";

/**
 * Where that press stands: asked, for the characters it names, with what the character definition runs on in this chat (null while it is
 * read); the start out; the jobs it started, one for each, and the characters none was started for with why; or why nothing was started.
 */
export interface TakeInShown {
  who: string[];
  stage: "asked" | "out" | "started" | "refused";
  runsOn: DefinitionRun | null;
  jobs: { character: string; job: JobView }[];
  refused: { character: string; why: string }[];
  problem: string | null;
}

/** Where the press that puts records in order stands: asked, for the characters it names by id; the start out; the jobs it started and the characters none was started for with why; or why nothing was started. */
export interface InOrderShown {
  who: string[];
  stage: "asked" | "out" | "started" | "refused";
  jobs: { character: string; job: JobView }[];
  refused: { character: string; why: string }[];
  problem: string | null;
}

export const NO_CAST: CastShown = { list: null, ensembles: {}, find: "", open: null, character: null, loading: true, problem: null, striking: null, struck: null, strikeProblem: null, at: null, joined: null, skips: {}, stage: null, editing: null, edited: null, editProblem: null, drafts: {}, takeIn: null, inOrder: null, presses: null, pressState: null };

export interface CastReader {
  /** Opens a character, as it stands at the chat's newest turn or, with `at`, at that turn. */
  open(character: string, at?: string): void;
  close(): void;
  strike(ask: StrikeAsk): void;
  /** Makes an edit of the character open and reads again. */
  edit(edit: CastEdit): void;
  /** Reads a list of the character open further back (or forward again): `skip` of its newest entries are passed over. */
  more(list: CharacterListName, skip: number): void;
  /** Reads the character open as it stands now, after being shown at a turn. */
  newest(): void;
  /** Keeps what is typed in a form. */
  draft(name: string, value: string | boolean): void;
  /** A step of the press that starts the jobs in which characters' own agents take in what waits: asked for `who` by name, or for the open character where none is given. */
  takeIn(step: TakeInStep, who?: readonly string[]): void;
  /** A step of the press that starts the jobs in which the agents that play characters put their records in order: asked for `who` by id, or for the open character where none is given. */
  inOrder(step: TakeInStep, who?: readonly string[]): void;
  /** A step of one of the three Cast page presses: Weigh what is carried, Go over what is known, or Prepare the understudy. */
  castPress(press: CastPressKind, step: TakeInStep): void;
  /** Reads the previews for the three Cast page presses and their listed jobs. */
  readPresses(): void;
  /** Narrows the list to the characters whose name, line or group holds these words. */
  find(words: string): void;
  /** Reads the cast again, and the character open. */
  refresh(): void;
  stop(): void;
}

/** Reads a chat's cast, and the character opened; edits and strikes an entry of it and reads again. What comes back once `stop()` is called is let go, and so is a character's record once another is open. */
export function readCast(client: Pick<RpeClient, "call">, chat: string, onChange: (shown: CastShown) => void): CastReader {
  let shown: CastShown = NO_CAST;
  let alive = true;
  const show = (next: Partial<CastShown>): void => {
    if (!alive) return;
    shown = { ...shown, ...next };
    onChange(shown);
  };
  // The state of each group's ensemble, read from the session of one of its members (every member's is the ensemble's).
  const readEnsembles = (list: CastReply): void => {
    const groups = new Map<string, string>();
    for (const m of list.characters) {
      const group = m.casting?.as === "supporting" ? (m.casting.group ?? null) : null;
      if (group !== null && !groups.has(groupKey(group))) groups.set(groupKey(group), m.id);
    }
    for (const [key, character] of groups) {
      sheetCall(client, "GET /api/v1/chats/:chat/cast/:character/session", { chat, character }).then(
        (session) => show({ ensembles: { ...shown.ensembles, [key]: session.state } }),
        () => show({ ensembles: { ...shown.ensembles, [key]: null } }),
      );
    }
  };
  const readPresses = (): void => {
    client
      .call("GET /api/v1/chats/:chat/jobs/cast-presses", { chat })
      .then(replyOf)
      .then(
        (presses) => show({ presses }),
        () => {
          // Non-fatal where a lightweight mock client omits the presses route.
        },
      );
  };
  const readList = (): void => {
    client.call("GET /api/v1/chats/:chat/cast", { chat }).then(replyOf).then(
      (list) => {
        show({ list, loading: false, problem: null });
        readEnsembles(list);
      },
      (error: unknown) => show({ loading: false, problem: errorWords(error) }),
    );
  };
  const ask = (character: string, at: string | null, more: { part?: CharacterListName; skip?: number }) => client.call("GET /api/v1/chats/:chat/cast/:character", { chat, character }, { query: { ...(at === null ? {} : { turn: at }), ...more } });
  const readOne = (character: string): void => {
    const at = shown.at;
    const current = (): boolean => shown.open === character && shown.at === at;
    ask(character, at, {}).then(
      async (answer) => {
        if (!current()) return;
        // A turn that was joined to another is read as the turn it joined, and the page says so.
        if (isJoined(answer)) {
          show({ joined: answer.joined, at: answer.joined.joined });
          readOne(character);
          return;
        }
        let read: CharacterReply = answer;
        // The lists he read further back stay where he left them.
        for (const [list, skip] of Object.entries(shown.skips) as [CharacterListName, number][]) {
          if (skip <= 0) continue;
          const further = await ask(character, at, { part: list, skip });
          if (!isJoined(further)) read = { ...read, ...Object.fromEntries([[list, further[list]]]) };
        }
        if (current()) show({ character: read, problem: null });
      },
      (error: unknown) => {
        if (shown.open === character) show({ problem: errorWords(error) });
      },
    );
  };
  // Who was on stage in the latest turns and of whom has no perception of it: what a perception is written for.
  const readStage = (): void => {
    client.call("GET /api/v1/chats/:chat/perceptions", { chat }, { query: { count: STAGE_TURNS } }).then(replyOf).then(
      (stage) => show({ stage }),
      () => show({ stage: null }),
    );
  };
  readList();
  return {
    open(character, at) {
      show({ open: character, at: at ?? null, joined: null, character: null, struck: null, strikeProblem: null, skips: {}, stage: null, edited: null, editProblem: null, drafts: {}, takeIn: null, inOrder: null });
      readOne(character);
      readStage();
    },
    close() {
      show({ open: null, at: null, joined: null, character: null, struck: null, strikeProblem: null, skips: {}, stage: null, edited: null, editProblem: null, drafts: {}, takeIn: null, inOrder: null });
    },
    strike(ask) {
      const character = shown.open;
      if (character === null || shown.striking !== null) return;
      show({ striking: ask.id, strikeProblem: null });
      client.call("POST /api/v1/chats/:chat/cast/:character/strike", { chat, character }, { body: ask }).then(
        (answer) => {
          show({ striking: null, struck: { ask, answer } });
          readList();
          if (shown.open === character) readOne(character);
        },
        (error: unknown) => show({ striking: null, strikeProblem: errorWords(error) }),
      );
    },
    edit(edit) {
      const character = shown.open;
      if (character === null || shown.editing !== null) return;
      const target = edit.what === "reword" ? shown.character?.character.id : character;
      if (target === undefined || (edit.what === "reword" && shown.at !== null)) return;
      show({ editing: edit.what, edited: null, editProblem: null });
      const params = { chat, character: target };
      const done = (words: { changed: boolean; notes: string[] }): void => {
        const drafts = { ...shown.drafts };
        if (edit.what === "reword") delete drafts[`reword.${edit.body.rev}`];
        else for (const name of Object.keys(drafts)) if (!name.startsWith("reword.")) delete drafts[name];
        show({ editing: null, edited: { edit: edit.what, ...words }, drafts });
        readList();
        if (shown.open === character) {
          readOne(character);
          readStage();
        }
      };
      const failed = (error: unknown): void => show({ editing: null, editProblem: errorWords(error) });
      switch (edit.what) {
        case "reword":
          client.call("POST /api/v1/chats/:chat/cast/:character/reword", params, { body: edit.body }).then((answer) => done({ changed: answer.changed, notes: [] }), failed);
          break;
        case "casting":
          client.call("POST /api/v1/chats/:chat/cast/:character/casting", params, { body: edit.body }).then(done, failed);
          break;
        case "base":
          client.call("POST /api/v1/chats/:chat/cast/:character/base", params, { body: edit.body }).then(done, failed);
          break;
        case "note":
          client.call("POST /api/v1/chats/:chat/cast/:character/notes", params, { body: edit.body }).then(done, failed);
          break;
        case "sources":
          client.call("POST /api/v1/chats/:chat/cast/:character/sources", params, { body: edit.body }).then(done, failed);
          break;
        case "person":
          client.call("POST /api/v1/chats/:chat/cast/:character/person", params, { body: edit.body }).then(done, failed);
          break;
        case "perception":
          client.call("POST /api/v1/chats/:chat/cast/:character/perceptions", params, { body: edit.body }).then((answer) => done({ changed: replyOf(answer).id !== null, notes: replyOf(answer).notes }), failed);
          break;
      }
    },
    more(list, skip) {
      const character = shown.open;
      if (character === null) return;
      const at = shown.at;
      show({ skips: { ...shown.skips, [list]: skip } });
      ask(character, at, { part: list, skip }).then(
        (answer) => {
          if (isJoined(answer) || shown.open !== character || shown.at !== at || shown.character === null) return;
          show({ character: { ...shown.character, ...Object.fromEntries([[list, answer[list]]]) } });
        },
        (error: unknown) => {
          if (shown.open === character) show({ problem: errorWords(error) });
        },
      );
    },
    draft(name, value) {
      show({ drafts: { ...shown.drafts, [name]: value } });
    },
    takeIn(step, who) {
      if (step === "cancel") {
        show({ takeIn: null });
        return;
      }
      if (step === "ask") {
        const names = who ?? (shown.character === null ? [] : [shown.character.character.name]);
        if (names.length === 0) return;
        const asked: TakeInShown = { who: [...names], stage: "asked", runsOn: null, jobs: [], refused: [], problem: null };
        show({ takeIn: asked });
        // What the character definition runs on in this chat, for the confirm: the Agents page's own reading.
        client.call("GET /api/v1/agents", {}, { query: { chat } }).then(replyOf).then(
          (agents) => {
            const run = agents.agents.find((a) => a.name === "character")?.runsOn ?? { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null };
            if (shown.takeIn?.stage === "asked") show({ takeIn: { ...shown.takeIn, runsOn: run } });
          },
          (error: unknown) => show({ takeIn: { ...asked, stage: "refused", problem: errorWords(error) } }),
        );
        return;
      }
      const asked = shown.takeIn;
      if (asked?.stage !== "asked") return;
      show({ takeIn: { ...asked, stage: "out" } });
      client.call("POST /api/v1/chats/:chat/jobs/take-in", { chat }, { body: { characters: asked.who } }).then(replyOf).then(
        (answer) => {
          show({ takeIn: { ...asked, stage: answer.jobs.length > 0 ? "started" : "refused", runsOn: null, jobs: answer.jobs, refused: answer.refused } });
          // What a job started has in hand no longer waits: the list and the open character are read again, and the press goes by what still does.
          if (answer.jobs.length === 0) return;
          readList();
          if (shown.open !== null) readOne(shown.open);
        },
        (error: unknown) => show({ takeIn: { ...asked, stage: "refused", runsOn: null, problem: errorWords(error) } }),
      );
    },
    inOrder(step, who) {
      if (step === "cancel") {
        show({ inOrder: null });
        return;
      }
      if (step === "ask") {
        const ids = who ?? (shown.character === null ? [] : [shown.character.character.id]);
        if (ids.length > 0) show({ inOrder: { who: [...ids], stage: "asked", jobs: [], refused: [], problem: null } });
        return;
      }
      const asked = shown.inOrder;
      if (asked?.stage !== "asked") return;
      show({ inOrder: { ...asked, stage: "out" } });
      client.call("POST /api/v1/chats/:chat/jobs/take-in", { chat }, { body: { characters: asked.who, for: "in-order" } }).then(replyOf).then(
        (answer) => {
          show({ inOrder: { ...asked, stage: answer.jobs.length > 0 ? "started" : "refused", jobs: answer.jobs, refused: answer.refused } });
          if (answer.jobs.length === 0) return;
          readList();
          if (shown.open !== null) readOne(shown.open);
        },
        (error: unknown) => show({ inOrder: { ...asked, stage: "refused", problem: errorWords(error) } }),
      );
    },
    castPress(press, step) {
      if (step === "cancel") {
        show({ pressState: null });
        return;
      }
      if (step === "ask") {
        show({ pressState: { press, stage: "asked", summary: null, problem: null } });
        return;
      }
      const asked = shown.pressState;
      if (asked?.stage !== "asked" || asked.press !== press) return;
      show({ pressState: { ...asked, stage: "out" } });
      if (press === "weigh") {
        client
          .call("POST /api/v1/chats/:chat/jobs/weigh", { chat }, { body: { all: true } })
          .then(replyOf)
          .then(
            (answer) => {
              const started = answer.jobs.length;
              show({
                pressState: {
                  press,
                  stage: started > 0 ? "started" : "refused",
                  summary: started > 0 ? `${counted(started, "job")} started to weigh what is carried.` : null,
                  problem: started === 0 ? answer.refused.map((r) => `${r.character}: ${r.why}`).join(" ") || "No job was started." : null,
                },
              });
              readPresses();
            },
            (error: unknown) => show({ pressState: { press, stage: "refused", summary: null, problem: errorWords(error) } }),
          );
        return;
      }
      if (press === "known") {
        client
          .call("POST /api/v1/chats/:chat/jobs/known", { chat }, { body: { all: true } })
          .then(replyOf)
          .then(
            (answer) => {
              show({
                pressState: {
                  press,
                  stage: "started",
                  summary: `Job ${answer.job.id} started for the keeper to go over what is known.`,
                  problem: null,
                },
              });
              readPresses();
            },
            (error: unknown) => show({ pressState: { press, stage: "refused", summary: null, problem: errorWords(error) } }),
          );
        return;
      }
      client
        .call("POST /api/v1/chats/:chat/jobs/prepare", { chat })
        .then(replyOf)
        .then(
          (answer) => {
            show({
              pressState: {
                press,
                stage: answer.started && answer.job !== null ? "started" : "refused",
                summary: answer.started && answer.job !== null ? `Job ${answer.job.id} started to prepare your character's understudy.` : null,
                problem: answer.started ? null : (answer.why ?? "No job was started."),
              },
            });
            readPresses();
          },
          (error: unknown) => show({ pressState: { press, stage: "refused", summary: null, problem: errorWords(error) } }),
        );
    },
    readPresses,
    find(words) {
      show({ find: words });
    },
    newest() {
      const character = shown.open;
      if (character === null) return;
      show({ at: null, joined: null, character: null, skips: {}, drafts: {} });
      readOne(character);
    },
    refresh() {
      readList();
      if (shown.open !== null) {
        readOne(shown.open);
        readStage();
      }
    },
    stop() {
      alive = false;
    },
  };
}

const CASTING_WORDS: Readonly<Record<CastRole, string>> = { principal: "principal", supporting: "supporting", extra: "extra" };
const TIER_WORDS: Readonly<Record<MemoryBand, string>> = { top: "top of mind", short: "short term", long: "long term" };
/** The parts of a character's record that hold entries, as the cast counts them. */
type CastKind = keyof EntryCounts;
/** The kinds a character's record counts, in the order the page shows them. */
const KIND_WORDS: readonly [CastKind, string][] = [
  ["mind", "mind"],
  ["memories", "memories"],
  ["relationships", "relationships"],
  ["knowledge", "knowledge"],
  ["history", "history"],
  ["perceptions", "perceptions"],
  ["growth", "growth"],
  ["files", "carried mind files"],
];

/** "mind 3 · memories 2 (1 struck) · carried mind files 2 (1 filed)": every kind that holds anything. */
export function countWords(member: CastMemberRow): string {
  return KIND_WORDS.flatMap(([kind, words]) => {
    const held = member.counts[kind];
    if (held.held === 0 && held.struck === 0) return [];
    const notes = [held.struck > 0 ? `${held.struck} struck` : null, kind === "files" ? `${member.counts.files.filed} filed` : null].filter((n) => n !== null);
    return [`${words} ${held.held}${notes.length === 0 ? "" : ` (${notes.join(", ")})`}`];
  }).join(" · ");
}

function CastingBadge(props: { member: CastMemberRow }) {
  const { casting } = props.member;
  if (casting === null) return <Badge>not cast</Badge>;
  return (
    <>
      <Badge tone={casting.as === "principal" ? "accent" : undefined}>{casting.pinned ? `${CASTING_WORDS[casting.as]}, pinned by you` : CASTING_WORDS[casting.as]}</Badge>
      {casting.parked === true ? <Badge tone="warn">parked</Badge> : null}
    </>
  );
}

/** Where a character's record came from. */
function originWords(member: CastMemberRow): string {
  const { carried, played } = member.from;
  return carried && played ? "Imported · Played on RPE" : carried ? "Imported" : played ? "played on RPE" : "nothing written yet";
}

/** When a character last dreamt, in words: at which message and on which day, where those are known; or that it never dreamt. */
function dreamWords(waits: CastMemberRow["waits"]): string {
  return waits.dreamt === null ? "never dreamt" : `last dreamt${waits.dreamt.message === null ? "" : ` at message ${waits.dreamt.message}`}${waits.dreamt.date === null ? "" : `, ${waits.dreamt.date}`}`;
}
/** What waits for the agent that plays a character (its own, or its group's), in one line: the perceptions it has not taken in and when it last dreamt. Empty, where nothing waits, for one no session of its own plays (`own`). */
export function waitsWords(member: CastMemberRow): string {
  const { waits } = member;
  if (!waits.own && waits.perceptions === 0) return "";
  const held =
    waits.perceptions === 0
      ? "no perception waits to be taken in"
      : `${counted(waits.perceptions, "perception")} the agent that plays it has not taken in${waits.since === null ? "" : `, the oldest of message ${waits.since}`}${waits.turns === 0 ? "" : ` (${counted(waits.turns, "turn")} ago)`}`;
  return `${held} · ${dreamWords(waits)}`;
}
/** What a definition runs on in this chat, in words for the confirm. */
function runsOnWords(run: DefinitionRun | null): string {
  if (run === null) return "the connection its definition names (being read)";
  if (run.connection === null) return "no connection: none resolves for it in this chat, so it will not start";
  return `connection ${run.connection.name}${run.model === null ? "" : `, model ${run.model}`}`;
}
/** How large what waits for a character is, in words after its count: about how many tokens, and in how many batches its agent hands it to instances of itself where it is more than one. Nothing where no size is at hand. */
export function sizeWords(waits: CastMemberRow["waits"]): string {
  if (waits.tokens === undefined) return "";
  return `, about ${counted(waits.tokens, "token")}${waits.batches !== undefined && waits.batches > 1 ? `, which its agent hands to instances of itself in ${num(waits.batches)} batches` : ""}`;
}

/**
 * The press that starts the jobs in which characters' own agents take in what waits, for the characters `members` holds: it asks him
 * first, saying what it will run, for whom and on which connection, then says what was started and what was not.
 */
function TakeInPress(props: { members: readonly CastMemberRow[]; label: string; takeIn: TakeInShown | null; onTakeIn(step: TakeInStep): void }) {
  const { members, takeIn } = props;
  const one = members.length === 1 ? members[0] : undefined;
  if (takeIn?.stage === "asked" || takeIn?.stage === "out") {
    return (
      <div class="lre-stack" data-confirm="true">
        <span class="rpe-meta">
          {one !== undefined
            ? `This starts a job of yours: the character definition, playing ${one.name}, on ${runsOnWords(takeIn.runsOn)}. Its agent is given the ${counted(one.waits.perceptions, "perception")} it has not taken in${sizeWords(one.waits) === "" ? "" : `${sizeWords(one.waits)},`} and writes from them; what it writes counts from the next turn.`
            : `This starts ${counted(members.length, "job")} of yours, one for each character: the character definition, playing it, on ${runsOnWords(takeIn.runsOn)}. Each agent is given the perceptions it has not taken in and writes from them; what they write counts from the next turn.`}
        </span>
        {one !== undefined ? null : (
          <ul class="rpe-meta" data-take-in-who>
            {members.map((m) => (
              <li key={m.id}>
                {m.name}: {counted(m.waits.perceptions, "perception")}
                {sizeWords(m.waits)}
              </li>
            ))}
          </ul>
        )}
        <div class="lre-inline rpe-wrap">
          <Button size="sm" busy={takeIn.stage === "out"} disabled={takeIn.stage === "out" || takeIn.runsOn?.connection === null} onClick={() => props.onTakeIn("go")}>
            {one !== undefined ? "Start it" : "Start them"}
          </Button>
          <Button size="sm" variant="ghost" disabled={takeIn.stage === "out"} onClick={() => props.onTakeIn("cancel")}>
            Not now
          </Button>
        </div>
      </div>
    );
  }
  const started = takeIn?.jobs ?? [];
  const refused = takeIn?.refused ?? [];
  return (
    <div class="lre-stack">
      {started.length === 0 ? null : (
        <Banner tone="info" icon="check" title={started.length === 1 ? `Job ${started[0]?.job.id} started` : `${counted(started.length, "job")} started`}>
          <span>
            {started.length === 1 ? "Its agent takes in what waits" : `Their agents take in what waits: ${started.map((s) => `${s.character} (job ${s.job.id})`).join(", ")}`}; the Jobs page follows {started.length === 1 ? "it" : "them"}. What {started.length === 1 ? "it writes" : "they write"} counts from the next turn.
          </span>
        </Banner>
      )}
      {takeIn?.stage === "refused" || refused.length > 0 ? (
        <Banner tone="neg" icon="alert" title={started.length === 0 ? "No job was started" : "Not started for everyone"}>
          <span data-problem>{takeIn?.problem ?? refused.map((r) => (one !== undefined ? r.why : `${r.character}: ${r.why}`)).join(" ")}</span>
        </Banner>
      ) : null}
      <div class="lre-inline rpe-wrap">
        <Button size="sm" disabled={members.every((m) => m.waits.perceptions === 0)} onClick={() => props.onTakeIn("ask")}>
          {props.label}
        </Button>
      </div>
    </div>
  );
}
/** What waits on a character's record to be put in order, in the page's two counts: the perceptions not taken in and the carried files not filed; and how much is on its mind. */
export function recordWords(waits: CastMemberRow["waits"]): string {
  const mind = waits.mind.tokens === undefined ? `${num(waits.mind.count)} on its mind` : `${num(waits.mind.count)} on its mind, ${counted(waits.mind.tokens, "token")}`;
  return `${counted(waits.perceptions, "perception")} not taken in, ${counted(waits.files.length, "carried file")} not filed · ${mind}`;
}

const IN_ORDER_HELP =
  "The agent that plays this character takes in what it has perceived and not taken in, files what an earlier build left with it into its memories and what it feels for people, and goes through everything on its mind: what is live stays, what happened is kept as a memory, what is settled comes off. Nothing it lived is lost, and the files stay on its record. This runs as a job on your account.";
const ALL_IN_ORDER_HELP = "Starts a job for each character with something waiting: perceptions not taken in, carried files not filed, or a mind that has grown.";

/**
 * The press that starts the jobs in which the agents that play characters put their records in order, for the characters `members`
 * holds: it asks him first, then says what was started and what was not, the server's why for each.
 */
function InOrderPress(props: { members: readonly CastMemberRow[]; every: boolean; label: string; help: string; inOrder: InOrderShown | null; onInOrder(step: TakeInStep): void }) {
  const { members, inOrder } = props;
  // The sheet's press is for its one character; the list's for each of those it names, however many.
  const one = props.every ? undefined : members[0];
  if (inOrder?.stage === "asked" || inOrder?.stage === "out") {
    return (
      <div class="lre-stack" data-confirm="true">
        <span class="rpe-meta">
          {one !== undefined
            ? `This starts a job of yours, in which the agent that plays ${one.name} puts ${one.name}'s record in order. It spends on your account, and what it writes counts from the next turn.`
            : "This starts jobs of yours that put these records in order, one for each character with a session of its own and one for each group's members together. They spend on your account, and what they write counts from the next turn."}
        </span>
        {one !== undefined ? null : (
          <ul class="rpe-meta" data-in-order-who>
            {members.map((m) => (
              <li key={m.id}>
                {m.name}: {recordWords(m.waits)}
              </li>
            ))}
          </ul>
        )}
        <div class="lre-inline rpe-wrap">
          <Button size="sm" busy={inOrder.stage === "out"} disabled={inOrder.stage === "out"} onClick={() => props.onInOrder("go")}>
            {one !== undefined ? "Start it" : "Start them"}
          </Button>
          <Button size="sm" variant="ghost" disabled={inOrder.stage === "out"} onClick={() => props.onInOrder("cancel")}>
            Not now
          </Button>
        </div>
      </div>
    );
  }
  const started = inOrder?.jobs ?? [];
  const refused = inOrder?.refused ?? [];
  return (
    <div class="lre-stack">
      {started.length === 0 ? null : (
        <Banner tone="info" icon="check" title={started.length === 1 ? `Job ${started[0]?.job.id} started` : `${counted(started.length, "job")} started`}>
          <span>
            {started.length === 1
              ? "The agent that plays it puts its record in order; the Jobs page follows the job. What it writes counts from the next turn."
              : `These records are being put in order: ${started.map((s) => `${s.character} (job ${s.job.id})`).join(", ")}; the Jobs page follows the jobs. What is written counts from the next turn.`}
          </span>
        </Banner>
      )}
      {inOrder?.stage === "refused" || refused.length > 0 ? (
        <Banner tone="neg" icon="alert" title={started.length === 0 ? "No job was started" : "Not started for everyone"}>
          <span data-problem>{inOrder?.problem ?? refused.map((r) => (one !== undefined ? r.why : `${r.character}: ${r.why}`)).join(" ")}</span>
        </Banner>
      ) : null}
      <div class="lre-inline rpe-wrap">
        <Button size="sm" onClick={() => props.onInOrder("ask")}>
          {props.label}
        </Button>
      </div>
      <p class="rpe-meta">{props.help}</p>
    </div>
  );
}

/**
 * What waits for the agent that plays the open character, and the presses: its take-in, where a session of its own plays it, and for
 * anyone a session plays, putting its record in order. Read at the chat's newest turn only: at an earlier turn there is no press.
 */
function WaitsSection(props: { member: CastMemberRow; at: string | null; takeIn: TakeInShown | null; onTakeIn(step: TakeInStep): void; inOrder: InOrderShown | null; onInOrder(step: TakeInStep): void }) {
  const { member } = props;
  const words = waitsWords(member);
  // One its own session plays with no perception waiting: the counts below say so, and of the line above only the dream is left, which joins them.
  const dreamAlone = words !== "" && member.waits.perceptions === 0;
  return (
    <Section id="waits" title="What waits on its record">
      {dreamAlone ? null : (
        <p class="rpe-line" data-waits>
          {words === "" ? "No session of its own plays it, and it holds no perception that has not been taken in." : words}
        </p>
      )}
      <p class="rpe-line" data-record-waits>
        {dreamAlone ? `${recordWords(member.waits)} · ${dreamWords(member.waits)}` : recordWords(member.waits)}
      </p>
      {props.at !== null || words === "" || !member.waits.own ? null : <TakeInPress members={[member]} label="Have its agent take them in now" takeIn={props.takeIn} onTakeIn={props.onTakeIn} />}
      {props.at !== null || !member.waits.played ? null : <InOrderPress members={[member]} every={false} label="Put in order" help={IN_ORDER_HELP} inOrder={props.inOrder} onInOrder={props.onInOrder} />}
    </Section>
  );
}

/**
 * Above the cast's list: the characters a session of their own plays (`own`) who hold perceptions it has not taken in, counted, with
 * one press that starts a job for each. A group's member is taken in with its group. Nothing where none holds any.
 */
function WaitsForAll(props: { members: readonly CastMemberRow[]; takeIn: TakeInShown | null; onTakeIn(step: TakeInStep, who?: readonly string[]): void }) {
  const holding = props.members.filter((m) => m.waits.own && m.waits.perceptions > 0);
  if (holding.length === 0) return null;
  const perceptions = holding.reduce((n, m) => n + m.waits.perceptions, 0);
  const sized = holding.every((m) => m.waits.tokens !== undefined);
  const tokens = holding.reduce((n, m) => n + (m.waits.tokens ?? 0), 0);
  // The press is for those it was asked for: who holds something may change under a confirm that is open.
  const asked = props.takeIn === null ? holding : holding.filter((m) => props.takeIn?.who.includes(m.name));
  return (
    <Section id="waits-all" title="What waits for the characters' own sessions">
      <p class="rpe-line" data-waits>
        {counted(holding.length, "character holds", "characters hold")} {counted(perceptions, "perception")} their own sessions have not taken in{sized ? `, about ${counted(tokens, "token")}` : ""}.
      </p>
      <TakeInPress
        members={asked.length === 0 ? holding : asked}
        label={holding.length === 1 ? "Have its agent take them in now" : "Have their agents take them in now"}
        takeIn={props.takeIn}
        onTakeIn={(step) => props.onTakeIn(step, step === "ask" ? holding.map((m) => m.name) : undefined)}
      />
    </Section>
  );
}

/**
 * At the head of the cast's list: the characters a session plays with something on their records to put in order, counted, with one
 * press that starts a job for each. Nothing where none has anything.
 */
function RecordsToPutInOrder(props: { members: readonly CastMemberRow[]; inOrder: InOrderShown | null; onInOrder(step: TakeInStep, who?: readonly string[]): void }) {
  const waiting = props.members.filter((m) => m.waits.inOrder);
  if (waiting.length === 0 && props.inOrder === null) return null;
  // The press is for those it was asked for: who has something waiting may change under a confirm that is open.
  const asked = props.inOrder === null ? waiting : props.members.filter((m) => props.inOrder?.who.includes(m.id));
  return (
    <Section id="in-order-all" title="Records to put in order">
      <p class="rpe-line" data-in-order>
        {counted(waiting.length, "character has", "characters have")} something waiting.
      </p>
      <InOrderPress
        members={asked.length === 0 ? waiting : asked}
        every
        label="Put every record in order"
        help={ALL_IN_ORDER_HELP}
        inOrder={props.inOrder}
        onInOrder={(step) => props.onInOrder(step, step === "ask" ? waiting.map((m) => m.id) : undefined)}
      />
    </Section>
  );
}

function MemberLine(props: { member: CastMemberRow; onOpen(): void }) {
  const { member } = props;
  return (
    <li class="lre-listrow">
      <button type="button" class="lre-listrow-hit" onClick={props.onOpen} data-character={member.id}>
        <span class="lre-listrow-content">
          <span class="lre-listrow-text">
            <span class="lre-listrow-title">{member.name}</span>
            {member.casting?.line == null ? null : <span class="lre-listrow-sub">{member.casting.line}</span>}
            <span class="lre-listrow-sub">
              {originWords(member)}
              {countWords(member) === "" ? "" : ` · ${countWords(member)}`}
              {waitsWords(member) === "" ? "" : ` · ${waitsWords(member)}`}
            </span>
          </span>
          <CastingBadge member={member} />
        </span>
      </button>
    </li>
  );
}
/** What the last strike did, in the cast's own terms. */
function StruckBanner(props: { struck: { ask: StrikeAsk; answer: CastStrikeReply } }) {
  const { ask, answer } = props.struck;
  const title = !answer.changed ? "Nothing changed: it already stood so" : ask.struck ? "Struck" : "Its strike was taken back";
  return (
    <Banner tone="info" icon="check" title={title}>
      {answer.alsoStruck.length === 0 ? null : <span>Struck with it, the knowledge it gave: {answer.alsoStruck.join(", ")}.</span>}
      {answer.letGo.length === 0 ? null : <span>Secrets it no longer holds: {answer.letGo.join(", ")}.</span>}
      {answer.alsoStood.length === 0 ? null : <span>Standing again with it, the knowledge its strike struck: {answer.alsoStood.join(", ")}.</span>}
      {answer.heldAgain.length === 0 ? null : <span>Secrets it holds again: {answer.heldAgain.join(", ")}.</span>}
      {answer.notes.map((note, i) => (
        <span key={i}>{note}</span>
      ))}
    </Banner>
  );
}
/** What the last edit did, in the cast's own terms. */
function EditedBanner(props: { edited: NonNullable<CastShown["edited"]> }) {
  const { edited } = props;
  return (
    <Banner tone="info" icon="check" title={edited.changed && edited.edit === "reword" ? "Wording saved" : edited.changed ? "Done: the Author is told of it in the next briefing" : "Nothing changed: it already stood so"}>
      {edited.notes.map((note, i) => (
        <span key={i}>{note}</span>
      ))}
    </Banner>
  );
}
/** A bounded list's way back and forth: what it leaves out (the record holds `total` of them), and the pages before and after the one shown. */
function Pager(props: { id: CharacterListName; items: { total: number; before: number; after: number }; skip: number; size: number; onMore(list: CharacterListName, skip: number): void }) {
  const left = props.items.before + props.items.after;
  if (left === 0) return null;
  return (
    <div class="lre-stack" data-pager={props.id}>
      <p class="lre-muted rpe-meta" data-left-out>
        {counted(left, "entry", "entries")} of the {props.items.total} the record holds {left === 1 ? "is" : "are"} not shown here.
      </p>
      <div class="lre-inline rpe-wrap">
        {props.items.before === 0 ? null : (
          <Button size="sm" variant="ghost" onClick={() => props.onMore(props.id, props.skip + props.size)}>
            Earlier ones
          </Button>
        )}
        {props.skip === 0 ? null : (
          <Button size="sm" variant="ghost" onClick={() => props.onMore(props.id, Math.max(0, props.skip - props.size))}>
            Later ones
          </Button>
        )}
      </div>
    </div>
  );
}

export interface CastViewProps {
  shown: CastShown;
  /** Opens a character, at the chat's newest turn or at a turn. */
  onOpen(character: string, at?: string): void;
  onClose(): void;
  onStrike(ask: StrikeAsk): void;
  onEdit(edit: CastEdit): void;
  onMore(list: CharacterListName, skip: number): void;
  onNewest(): void;
  /** Keeps what is typed in a form, by the name of its field. */
  onDraft(name: string, value: string | boolean): void;
  /** A step of the press that starts the jobs in which characters' own agents take in what waits: for the open character, or from the list for the characters named. */
  onTakeIn(step: TakeInStep, who?: readonly string[]): void;
  /** A step of the press that starts the jobs in which the agents that play characters put their records in order: for the open character, or from the list for the characters given by id. */
  onInOrder(step: TakeInStep, who?: readonly string[]): void;
  /** A step of one of the three Cast page presses: Weigh what is carried, Go over what is known, or Prepare the understudy. */
  onCastPress?(press: CastPressKind, step: TakeInStep): void;
  /** The money of the world's person a character is (Cast → Money), drawn by the kept chunk; absent, the record shows no Money section. */
  money?(party: string): ComponentChildren;
  onTurn?(turn: string): void;
  onVoice?(key: string, definition: string): void;
  material?(record: CharacterReply): ComponentChildren;
  /** The Inner Voice settings follow the player of the current casting. */
  session?(character: string, casting: CastRole, pinned: boolean): ComponentChildren;
  /** Narrows the list to the characters whose name, line or group holds these words. */
  onFind(words: string): void;
}
/** What a casting write said, as words: its size, whether it is pinned, its group and whether it is parked, its line and why. */
function castingWords(wrote: Record<string, unknown>): string {
  const as = typeof wrote.as === "string" ? wrote.as : null;
  const line = typeof wrote.line === "string" ? `“${wrote.line}”` : null;
  const why = typeof wrote.why === "string" ? wrote.why : null;
  const pin = wrote.pinned === true ? "pinned by you" : wrote.pinned === false ? "pin taken away" : null;
  // A row takes a character out of its group with a null group, or with a blank one, which the cast reads as none.
  const group = typeof wrote.group === "string" && wrote.group.trim() !== "" ? `in the group ${wrote.group.trim()}` : wrote.group === null || typeof wrote.group === "string" ? "taken out of its group" : null;
  const parked = wrote.parked === true ? "parked" : wrote.parked === false ? "no longer parked" : null;
  const words = [as, pin, group, parked, line, why === null ? null : `because ${why}`].filter((w) => w !== null).join(", ");
  return words === "" ? "no change to the casting itself" : words;
}

const AWAY_WORDS: readonly [string, string][] = [
  ["whereabouts", "Where it is"],
  ["intention", "What it means to do"],
  ["until", "Until"],
  ["place", "The place"],
  ["names", "With"],
  ["how", "How"],
];
/** A line of a value the game side or an away entry gives, as plain words. */
function plain(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(plain).join(", ");
  if (isRecord(value)) return Object.values(value).map(plain).join(" · ");
  return value === null || value === undefined ? "none" : String(value);
}
/** Its game side, by reference to the world's person it is: where it is, what it has on it, what it owns elsewhere, its values. */
function GameSide(props: { game: Record<string, unknown> }) {
  const { game } = props;
  const items = (key: string): Record<string, unknown>[] => {
    const held = game[key];
    return isRecord(held) && Array.isArray(held.items) ? held.items.filter(isRecord) : [];
  };
  const where = isRecord(game.where) && Array.isArray(game.where["."]) ? game.where["."].map(plain).join(" › ") : null;
  return (
    <div class="lre-stack" data-game>
      {where === null ? null : <Row k="Location" v={where} />}
      {items("holds").length === 0 ? null : <Row k="Gear" v={items("holds").map((h) => plain(h.name)).join(", ")} />}
      {items("owns").map((o, i) => (
        <Row key={i} k="Owns, kept elsewhere" v={plain(o.name)} sub={isRecord(o.where) ? plain(o.where) : undefined} />
      ))}
      {items("values").map((v, i) => (
        <Row key={i} k={plain(v.key)} v={plain(v.value)} />
      ))}
    </div>
  );
}
/** The older minds pack's notes of a character, as the pack wrote them, with the names and dates the world gives them now. */
function MindsNotes(props: { notes: Record<string, unknown> }) {
  const { notes } = props;
  const rows = (key: string): Record<string, unknown>[] => (Array.isArray(notes[key]) ? (notes[key] as unknown[]).filter(isRecord) : []);
  const when = (row: Record<string, unknown>): string | undefined => (typeof row.date === "string" ? row.date : undefined);
  const mind = isRecord(notes.mind) ? notes.mind : null;
  return (
    <div class="lre-stack" data-minds>
      {typeof notes.summary === "string" ? <Row k="Summary" v={notes.summary} /> : null}
      {rows("notes").map((n, i) => (
        <Row key={`n${i}`} k={`Note, mattered ${plain(n.salience)} of 5`} v={plain(n.text)} sub={when(n)} />
      ))}
      {rows("commitments").map((c, i) => (
        <Row key={`c${i}`} k={`Commitment, ${plain(c.kind)}, ${plain(c.status)}`} v={plain(c.text)} sub={[c.with === "" ? undefined : `with ${plain(c.with)}`, typeof c.due === "string" ? `due ${c.due}` : undefined, when(c)].filter((s) => s !== undefined).join(" · ")} />
      ))}
      {rows("witness").map((w, i) => (
        <Row key={`w${i}`} k={w.how === "told" ? "Told" : "Saw"} v={plain(w.what)} sub={[typeof w.by === "string" ? `from ${w.by}` : undefined, typeof w.place === "string" ? `at ${w.place}` : undefined, when(w)].filter((s) => s !== undefined).join(" · ")} />
      ))}
      {mind === null ? null : <Row k={`Their last mind, ${plain(mind.level)}`} v={plain(mind.monologue)} sub={[typeof mind.intent === "string" && mind.intent !== "" ? `meant to ${mind.intent}` : undefined, typeof mind.depiction === "string" && mind.depiction !== "" ? `seemed ${mind.depiction}` : undefined, typeof mind.place === "string" ? `at ${mind.place}` : undefined, when(mind)].filter((s) => s !== undefined).join(" · ")} />}
    </div>
  );
}
/** What the badge of a statement carried from an earlier build says when asked. */
const CARRIED_HELP = "Recorded by an earlier build. It becomes an entry of its own, which you can change or strike, once this character's record is put in order.";
/** The sections of the sheet, in its order (2.1.7). */
export type SheetSection = "who" | "looks" | "speaks" | "past" | "wants" | "people" | "knows" | "remembers" | "owns" | "lore" | "notes" | "casting" | "session";

const SHEET: readonly [SheetSection, string][] = [
  ["who", "Who they are"],
  ["looks", "How they look"],
  ["speaks", "How they speak"],
  ["past", "Their past"],
  ["wants", "What they want and plan"],
  ["people", "Relationships"],
  ["knows", "What they know"],
  ["remembers", "What they remember"],
  ["owns", "Material reality"],
  ["lore", "The lore bound to them"],
  ["notes", "The notes kept on them"],
  ["casting", "Casting"],
  ["session", "Their session"],
];
/** A casting's share of the sheet; a character not cast yet has every section. */
export const SHARES: Readonly<Record<CastRole, readonly SheetSection[]>> = {
  principal: SHEET.map(([id]) => id),
  supporting: ["who", "looks", "speaks", "wants", "people", "remembers", "casting", "session"],
  extra: ["casting"],
};

const SHARE_WORDS: Readonly<Record<CastRole, string>> = {
  principal: "A principal has the whole sheet, and a session of its own.",
  supporting: "A supporting character has the short sheet: who they are in two lines, how they look, a few lines of their own, what they want, the people they meet, what they remember as the session that plays them kept it, its group, and that session: its group's ensemble, or a session of its own while it is in no group.",
  extra: "An extra has its line; the gm's lane voices it.",
};
/** The kinds of mind the sheet shows first, under what they want and plan. */
const WANTS_FIRST: readonly string[] = ["want", "plan"];

/** One character's sheet. */
function CharacterView(props: CastViewProps & { character: CharacterReply }) {
  const { character: c, shown } = props;
  const busy = shown.editing !== null;
  const form = { drafts: shown.drafts, onDraft: props.onDraft, busy, onEdit: props.onEdit };
  const skip = (list: CharacterListName): number => shown.skips[list] ?? 0;
  const card = (entry: EntryRow, title: string, extra: Partial<EntryCardProps> = {}) => (
    <CastEntry open={props.onTurn}
      key={entry.id}
      id={entry.id}
      title={title}
      fields={entry.fields}
      first={entry}
      struck={entry.struck}
      writes={entry.writes}
      busy={shown.striking === entry.id}
      onStrike={props.onStrike}
      more={shown.at === null && c.turn === null && entry.rev && !entry.struck && (entry.part === "memory" || entry.part === "mind") && typeof entry.fields.text === "string" ? (
        <WordingEditor key={entry.rev} {...form} id={entry.id} rev={entry.rev} original={entry.fields.text} />
      ) : null}
      {...extra}
    />
  );
  // A growth a reflection proposed waits for the Author's decision (accept or strike) from the turn it was written in.
  const waiting = (entry: EntryRow) => entry.part === "growth" && entry.fields.proposed === true && !entry.struck;
  const dated = (entry: EntryRow) =>
    card(entry, entry.date === null ? entry.part : `${entry.part}, ${entry.date}`, waiting(entry) ? { marks: <Badge tone="warn">{`proposed: waits for the Author's decision since ${entry.message === null ? "this turn" : `message ${entry.message}`}`}</Badge> } : {});
  const pager = (id: CharacterListName, items: { total: number; before: number; after: number }) => <Pager id={id} items={items} skip={skip(id)} size={c.listed} onMore={props.onMore} />;
  // A statement an earlier build holds that has no entry yet: listed after the entries, with nothing to change or strike.
  const carriedCard = (k: CarriedKnowledgeRow, i: number) => (
    <li key={`carried-${i}`} class="rpe-entry lre-stack" data-carried="true">
      <span class="lre-inline rpe-wrap">
        <span class="rpe-strong">{k.date === null ? "knowledge" : `knowledge, ${k.date}`}</span>
        <Badge title={CARRIED_HELP}>carried</Badge>
      </span>
      <Fields fields={k.fields} />
    </li>
  );
  const knowledge = (list: KnowledgeItems) => (
    <div class="lre-stack" data-list="knowledge">
      <span class="rpe-caption">{`Knowledge (${list.total})`}</span>
      {list.items.length === 0 && list.carried.length === 0 ? (
        <p class="lre-muted rpe-line">None.</p>
      ) : (
        <ul class="lre-stack rpe-plain">
          {list.items.map(dated)}
          {list.carried.map(carriedCard)}
        </ul>
      )}
      {pager("knowledge", list)}
      <SecretLens knowledge={list} />
    </div>
  );
  const entries = (id: CharacterListName, title: string, list: EntryItems) => (
    <div class="lre-stack" data-list={id}>
      <span class="rpe-caption">{`${title} (${list.total})`}</span>
      {list.items.length === 0 ? <p class="lre-muted rpe-line">None.</p> : <ul class="lre-stack rpe-plain">{list.items.map(dated)}</ul>}
      {pager(id, list)}
    </div>
  );
  // The base's documents of a section: each in force, its earlier versions, and the way to redraw them.
  const base = (parts: readonly BaseDocument[], summary: string) => {
    const standing = c.now.parts.filter((b) => parts.includes(b.part));
    const older = c.base.filter((b) => parts.includes(b.part) && !b.standing);
    return (
      <div class="lre-stack" data-base={parts.join(" ")}>
        {standing.length === 0 ? (
          <p class="lre-muted rpe-line">{`${parts.map((p) => BASE_WORDS[p]).join(" and ")}: not written yet.`}</p>
        ) : (
          standing.map((b) => (
            <div key={b.part} class="lre-stack">
              <span class="rpe-caption">
                {BASE_WORDS[b.part]}, version {b.version}
              </span>
              <Pre text={b.text} mono={false} />
            </div>
          ))
        )}
        {older.length === 0 ? null : (
          <Disclosure summary={`Earlier versions (${older.length})`}>
            {older.map((b) => (
              <div key={`${b.part}-${b.version}`} class="lre-stack">
                <span class="rpe-caption">
                  {BASE_WORDS[b.part]}, version {b.version}
                </span>
                <Pre text={b.text} mono={false} />
              </div>
            ))}
          </Disclosure>
        )}
        <BaseEditor key={c.base.filter((b) => parts.includes(b.part) && b.standing).map((b) => `${b.part}${b.version}`).join()} {...form} now={c.now} parts={parts} summary={summary} />
      </div>
    );
  };
  const written = (part: BaseDocument): boolean => c.base.some((b) => b.part === part);
  // The mind by kind, what they want and plan first, then the rest in the order of their entries' first appearance.
  const kinds = [...new Set([...WANTS_FIRST.filter((k) => c.mind.items.some((m) => m.fields.kind === k)), ...c.mind.items.map((m) => String(m.fields.kind ?? "other"))])];
  // The memories by tier; a struck one has none.
  const tiers: readonly [MemoryBand | null, string][] = [
    ["top", TIER_WORDS.top],
    ["short", TIER_WORDS.short],
    ["long", TIER_WORDS.long],
    [null, "struck"],
  ];
  const memory = (m: (typeof c.memories.items)[number]) =>
    card(m, m.date === null ? "memory" : `memory, ${m.date}`, {
      marks: (
        <>
          {m.strength === null ? null : <span class="rpe-meta lre-num">strength {m.strength.toFixed(2)}</span>}
          {m.faint ? <Badge tone="warn">faint: shown as its gist</Badge> : null}
        </>
      ),
      ...(m.faint && typeof m.fields.gist === "string" ? { fields: { ...m.fields, text: m.fields.gist } } : {}),
    });
  // Turns the character was on stage in and has no perception of, newest first: what a perception is written for.
  const gaps = (shown.stage?.turns ?? []).filter((t) => t.people.some((p) => p.character === c.character.id && p.perceptions.length === 0)).reverse();
  const casting = c.character.casting;
  const holds: Readonly<Record<SheetSection, boolean>> = {
    who: written("seed") || written("soul") || c.now.growth.length > 0 || c.growth.total > 0,
    looks: written("appearance"),
    speaks: written("inner_voice") || written("lines"),
    past: written("background") || c.history.total > 0,
    wants: c.mind.total > 0,
    people: c.relationships.total > 0,
    knows: c.knowledge.total > 0 || c.knowledge.carried.length > 0 || c.perceptions.total > 0 || gaps.length > 0,
    remembers: c.memories.total > 0 || c.character.waits.perceptions > 0,
    owns: c.character.person !== null || c.game !== null || c.away !== null,
    lore: c.sources.length > 0,
    notes: c.notes.total > 0 || c.files.total > 0,
    casting: true,
    session: false,
  };
  const share = casting === null ? SHARES.principal : SHARES[casting.as];
  // The session panel is the page's to mount: where none is given, the sheet has no such section to show or offer.
  const sections = SHEET.filter(([id]) => id !== "session" || props.session !== undefined);
  const shownHere = sections.filter(([id]) => share.includes(id) || holds[id] || shown.drafts[`add.${id}`] === true);
  const offered = sections.filter(([id]) => !shownHere.some(([s]) => s === id));
  const body = (id: SheetSection): ComponentChildren => {
    switch (id) {
      case "who":
        return (
          <>
            {base(["seed", "soul"], "Redraw who they are")}
            {c.now.growth.length === 0 ? null : (
              <div class="lre-stack" data-growth-over>
                <span class="rpe-caption">Growth laid over it</span>
                <ul class="lre-stack rpe-plain">
                  {c.now.growth.map((g) => (
                    <li key={g.id} class="lre-stack">
                      <span class="rpe-line">{g.text}</span>
                      <span class="rpe-meta">{[g.date, g.cause === null ? null : `because ${g.cause}`].filter((p) => p !== null).join(" · ")}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {entries("growth", "Growth", c.growth)}
          </>
        );
      case "looks":
        return base(["appearance"], "Write how they look");
      case "speaks":
        return base(["inner_voice", "lines"], "Write how they speak");
      case "past":
        return (
          <>
            {base(["background"], "Redraw their past")}
            <div class="lre-stack" data-list="history">
              <span class="rpe-caption">{`History (${c.history.total})`}</span>
              {c.history.items.length === 0 ? (
                <p class="lre-muted rpe-line">None.</p>
              ) : (
                <ul class="lre-stack rpe-plain">
                  {c.history.items.map((h) => {
                    const beats = Array.isArray(h.fields.beats) ? h.fields.beats.map(String) : [];
                    return card(h, h.date === null ? "history" : `history, ${h.date}`, { more: beats.length === 0 ? undefined : <p class="rpe-meta">Linked to beats: {beats.join(", ")}</p> });
                  })}
                </ul>
              )}
              {pager("history", c.history)}
            </div>
          </>
        );
      case "wants":
        return (
          <div class="lre-stack" data-list="mind">
            <span class="rpe-caption">{`On their mind (${c.mind.total})`}</span>
            {c.mind.items.length === 0 ? (
              <p class="lre-muted rpe-line">None.</p>
            ) : (
              kinds.map((kind) => (
                <div key={kind} class="lre-stack" data-kind={kind}>
                  <span class="rpe-caption">{kind}</span>
                  <ul class="lre-stack rpe-plain">{c.mind.items.filter((m) => String(m.fields.kind ?? "other") === kind).map(dated)}</ul>
                </div>
              ))
            )}
            {pager("mind", c.mind)}
          </div>
        );
      case "people":
        return entries("relationships", "Relationships", c.relationships);
      case "knows":
        return (
          <>
            {knowledge(c.knowledge)}
            <div class="lre-stack" data-list="perceptions">
              <span class="rpe-caption">{`Perceptions (${c.perceptions.total})`}</span>
              {c.perceptions.items.length === 0 ? (
                <p class="lre-muted rpe-line">None.</p>
              ) : (
                <ul class="lre-stack rpe-plain">{c.perceptions.items.map((p) => card(p, "perception", { more: <p class="rpe-meta">Perceived at <WriteSource write={{ turn: p.of.turn, message: p.of.message, by: null, imported: false }} open={props.onTurn} /></p> }))}</ul>
              )}
              {pager("perceptions", c.perceptions)}
            </div>
            {gaps.length === 0 ? null : (
              <div class="lre-stack" data-gaps>
                <span class="rpe-caption">Turns it was on stage in and has no perception of</span>
                {gaps.map((t) => (
                  <div key={t.turn} class="lre-stack">
                    <Disclosure summary={`${t.message === null ? `Turn ${t.turn}` : `Message ${t.message}`}, the stage read from ${t.read === "scene" ? "the open scene" : t.read === "owner" ? "where your character stands" : "no record"}`}>
                      <PerceptionWriter {...form} turn={t.turn} message={t.message} />
                      {shown.at === t.turn ? null : (
                        <Button size="sm" variant="ghost" onClick={() => props.onOpen(c.character.id, t.turn)}>
                          See it as it stood then
                        </Button>
                      )}
                    </Disclosure>
                  </div>
                ))}
              </div>
            )}
          </>
        );
      case "remembers":
        return (
          <>
            <div class="lre-stack" data-list="memories">
              <span class="rpe-caption">{`Memories (${c.memories.total})`}</span>
              {c.memories.items.length === 0 ? (
                <p class="lre-muted rpe-line">None.</p>
              ) : (
                tiers.flatMap(([tier, words]) => {
                  const held = c.memories.items.filter((m) => (tier === null ? m.tier === null : m.tier === tier));
                  return held.length === 0
                    ? []
                    : [
                        <div key={words} class="lre-stack" data-tier={tier ?? "struck"}>
                          <span class="rpe-caption">{words}</span>
                          <ul class="lre-stack rpe-plain">{held.map(memory)}</ul>
                        </div>,
                      ];
                })
              )}
              {pager("memories", c.memories)}
            </div>
            <WaitsSection member={c.character} at={shown.at} takeIn={shown.takeIn} onTakeIn={props.onTakeIn} inOrder={shown.inOrder} onInOrder={props.onInOrder} />
          </>
        );
      case "owns":
        return (
          <>
            <PersonEditor {...form} member={c.character} />
            {c.away === null ? null : (
              <div class="lre-stack" data-away>
                <span class="rpe-caption">Away</span>
                {AWAY_WORDS.flatMap(([key, label]) => (c.away?.fields[key] === undefined ? [] : [<Row key={key} k={label} v={plain(c.away.fields[key])} />]))}
              </div>
            )}
            {c.game === null ? null : (
              <div class="lre-stack" data-game-side>
                <span class="rpe-caption">Location & Gear</span>
                <GameSide game={c.game} />
              </div>
            )}
            {props.material?.(c)}
            {props.money === undefined || c.turn !== null || (c.game !== null && c.character.person === null) ? null : (
              <div class="lre-stack" data-money>
                <span class="rpe-caption">Money</span>
                {c.character.person === null ? <p class="lre-muted rpe-line" data-lre-money-none="person">{`${c.character.name} is none of the world's people yet, so no money is kept for them. Name the world's person they are above, and their money shows here.`}</p> : props.money(c.character.person)}
              </div>
            )}
          </>
        );
      case "lore":
        return (
          <>
            <p class="rpe-meta">The sources its base was drawn from, read live in Lumiverse. They stay sources of text: no part of the sheet is taken from them.</p>
            {c.sources.length === 0 ? (
              <p class="lre-muted rpe-line">None bound.</p>
            ) : (
              <ul class="lre-stack rpe-plain">
                {c.sources.map((s) => (
                  <SourceLine key={`${s.kind}:${s.ref}:${s.defines}`} {...form} source={s} />
                ))}
              </ul>
            )}
            <SourceBinder {...form} />
          </>
        );
      case "notes":
        return (
          <>
            <div class="lre-stack" data-list="notes">
              <span class="rpe-caption">{`Notes (${c.notes.total})`}</span>
              {c.notes.items.length === 0 ? (
                <p class="lre-muted rpe-line">No note kept yet.</p>
              ) : (
                <ul class="lre-stack rpe-plain">
                  {c.notes.items.map((n) => (
                    <NoteLine key={`${n.id}-${n.writes.length}-${n.struck}`} {...form} note={n} />
                  ))}
                </ul>
              )}
              {pager("notes", c.notes)}
            </div>
            <NoteWriter {...form} />
            {c.files.total === 0 ? null : (
              <div class="lre-stack" data-list="files">
                <span class="rpe-caption">{`Imported mind files (${c.files.total})`}</span>
                <ul class="lre-stack rpe-plain">
                  {c.files.items.map((f) =>
                    card(f, f.file, {
                      // Its text is shown whole below, word for word; the minds pack's notes, laid out as the pack kept them.
                      fields: Object.fromEntries(Object.entries(f.fields).filter(([name]) => name !== "text" && name !== "minds")),
                      marks: f.filed ? <Badge tone="pos">filed</Badge> : <Badge tone="warn">not filed yet</Badge>,
                      more: isRecord(f.fields.minds) ? <MindsNotes notes={f.fields.minds} /> : f.text === null ? <p class="lre-muted rpe-line">Its row holds no text.</p> : <Pre text={f.text} mono={false} />,
                    }),
                  )}
                </ul>
                {pager("files", c.files)}
              </div>
            )}
          </>
        );
      case "casting":
        return (
          <>
            <div class="lre-inline rpe-wrap">
              <CastingBadge member={c.character} />
              {casting?.group == null ? null : <span class="rpe-meta">{`of the group ${casting.group}`}</span>}
            </div>
            <CastingEditor key={`${casting?.as}-${casting?.pinned}-${casting?.group}-${casting?.parked}`} {...form} member={c.character} />
            <Section id="castings" title={`Castings (${c.castings.length})`}>
              {c.castings.length === 0 ? (
                <p class="lre-muted rpe-line">The Author has not cast it.</p>
              ) : (
                <ol class="lre-stack rpe-plain">
                  {c.castings.map((w, i) => (
                    <li key={i} class="lre-stack">
                      <span class="rpe-line">{castingWords(w.wrote)}</span>
                      <WriteSource write={w} open={props.onTurn} />
                    </li>
                  ))}
                </ol>
              )}
            </Section>
          </>
        );
      case "session":
        return casting === null ? <p class="lre-muted rpe-line">Not cast yet: its session shows once it is cast.</p> : props.session?.(c.character.id, casting.as, casting.pinned);
    }
  };
  return (
    <>
      <div class="lre-inline rpe-wrap">
        <CastingBadge member={c.character} />
        <span class="rpe-meta">{originWords(c.character)}</span>
        {shown.at === null ? null : <Badge tone="gm">as it stood at turn {shown.at}</Badge>}
      </div>
      {props.onVoice && casting && casting.as !== "extra" && <Button size="sm" onClick={() => {
        const group = casting.as === "supporting" && casting.group ? groupKey(casting.group) : "";
        if (/[\p{L}\p{N}]/u.test(group)) props.onVoice!("ensemble:" + group, "ensemble");
        else props.onVoice!("character:" + c.character.id, "character");
      }}>Open Inner Voice</Button>}
      {casting?.line == null ? null : <p class="rpe-line">{casting.line}</p>}
      <p class="rpe-meta" data-share>
        {casting === null ? "Not cast yet: the whole sheet is shown." : SHARE_WORDS[casting.as]}
      </p>
      {shown.joined === null ? null : (
        <Banner tone="info" icon="alert" title="Turn joined to another" actions={<Button size="sm" onClick={props.onNewest}>Back to the newest</Button>}>
          <span data-joined>
            Turn {shown.joined.turn} was joined to turn {shown.joined.joined}, so the record is shown at turn {shown.joined.joined}.
          </span>
        </Banner>
      )}
      {shown.edited === null ? null : <EditedBanner edited={shown.edited} />}
      {shown.editProblem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not done">
          <span data-problem>{shown.editProblem}</span>
        </Banner>
      )}
      {shownHere.map(([id, title]) => (
        <Section key={id} id={id} title={title}>
          {body(id)}
        </Section>
      ))}
      {offered.length === 0 ? null : (
        <div class="lre-stack" data-offered>
          <span class="rpe-meta">Not part of its casting's sheet, and empty. Add to its sheet:</span>
          <div class="lre-inline rpe-wrap">
            {offered.map(([id, title]) => (
              <Button key={id} size="sm" variant="ghost" onClick={() => props.onDraft(`add.${id}`, true)}>
                {title}
              </Button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

const ENSEMBLE_WORDS: Readonly<Record<SessionState, string>> = { idle: "idle", working: "at work", waiting: "waiting on an answer", listening: "listening", paused: "paused by you", resting: "resting", "not opened": "not opened yet" };
/** A group's ensemble, in a line: its state as read, or that it could not be read. */
function ensembleWords(state: SessionState | null | undefined): string {
  if (state === undefined) return "its ensemble: being read";
  return state === null ? "its ensemble: its state could not be read" : `its ensemble: ${ENSEMBLE_WORDS[state]}`;
}

/**
 * The three presses of the Cast page (`4.01-tasks.md` §5.4): Weigh what is carried, Go over what is known, and
 * (shown only when the understudy is not off and has lived nothing yet) Prepare the understudy, together with the
 * chat's Cast press jobs listed with the work owed.
 */
export function CastPressesSection(props: { presses: CastPressesReply; pressState: CastPressShown | null; onCastPress?(press: CastPressKind, step: TakeInStep): void }) {
  const { presses, pressState } = props;
  const trigger = props.onCastPress ?? (() => {});
  const items: { kind: CastPressKind; label: string; preview: string; disabled: boolean }[] = [
    { kind: "weigh", label: "Weigh what is carried", preview: presses.weigh.preview, disabled: presses.weigh.jobs === 0 },
    { kind: "known", label: "Go over what is known", preview: presses.known.preview, disabled: presses.known.characters.length === 0 },
    ...(presses.prepare.shown ? [{ kind: "prepare" as const, label: "Prepare the understudy", preview: presses.prepare.preview, disabled: false }] : []),
  ];
  return (
    <Section id="cast-presses" title="Cast upkeep">
      {pressState?.stage === "started" && pressState.summary !== null ? (
        <Banner tone="info" icon="check" title="Started">
          <span>{pressState.summary}</span>
        </Banner>
      ) : null}
      {pressState?.stage === "refused" && pressState.problem !== null ? (
        <Banner tone="neg" icon="alert" title="No job was started">
          <span data-problem>{pressState.problem}</span>
        </Banner>
      ) : null}
      <div class="lre-stack" data-cast-presses>
        {items.map((item) => {
          const confirming = pressState?.press === item.kind && (pressState.stage === "asked" || pressState.stage === "out");
          return (
            <div key={item.kind} class="lre-stack" data-cast-press={item.kind}>
              <p class="rpe-meta" data-cast-press-preview={item.kind}>
                {item.preview}
              </p>
              {confirming ? (
                <div class="lre-inline rpe-wrap" data-confirm="true">
                  <Button size="sm" busy={pressState.stage === "out"} disabled={pressState.stage === "out"} onClick={() => trigger(item.kind, "go")}>
                    {item.kind === "weigh" && presses.weigh.jobs > 1 ? "Start them" : "Start it"}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={pressState.stage === "out"} onClick={() => trigger(item.kind, "cancel")}>
                    Not now
                  </Button>
                </div>
              ) : (
                <div class="lre-inline rpe-wrap">
                  <Button size="sm" disabled={item.disabled} onClick={() => trigger(item.kind, "ask")}>
                    {item.label}
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {presses.jobs.length === 0 ? null : (
        <div class="lre-stack" data-cast-press-jobs>
          <span class="rpe-caption">Work owed and recent Cast jobs ({presses.jobs.length})</span>
          <ul class="lre-stack rpe-plain">
            {presses.jobs.map((job) => (
              <li key={job.id} class="lre-inline rpe-wrap" data-cast-job={job.id}>
                <Badge>{job.state}</Badge>
                <span class="rpe-line">{job.brief}</span>
                <span class="rpe-meta">{job.agent} · {job.id}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

export function CastView(props: CastViewProps) {
  const { shown } = props;
  const opened = shown.open === null ? null : (shown.list?.characters.find((m) => m.id === shown.open) ?? shown.character?.character ?? null);
  const problem =
    shown.problem === null ? null : (
      <Banner tone="neg" icon="alert" title={shown.open === null ? "The cast could not be read" : "This character could not be read"}>
        <span>{shown.problem}</span>
      </Banner>
    );
  if (shown.open !== null) {
    return (
      <div class="lre-stack rpe-page" data-page="cast" data-character={shown.open}>
        <PageHeader title={opened?.name ?? "Cast"} subtitle="Character Subjective Lens" onBack={props.onClose} backLabel="the cast" />
        {problem}
        {shown.strikeProblem === null ? null : (
          <Banner tone="neg" icon="alert" title="Not done">
            <span>{shown.strikeProblem}</span>
          </Banner>
        )}
        {shown.struck === null ? null : <StruckBanner struck={shown.struck} />}
        {shown.character === null ? shown.problem === null ? <p class="lre-muted rpe-line">Reading its record…</p> : null : <CharacterView {...props} character={shown.character} />}
      </div>
    );
  }
  const characters = shown.list?.characters ?? [];
  const words = shown.find.trim().toLowerCase();
  const found = words === "" ? characters : characters.filter((m) => [m.name, m.casting?.line ?? "", m.casting?.group ?? ""].some((t) => t.toLowerCase().includes(words)));
  const of = (as: CastRole | null) => found.filter((m) => (m.casting?.as ?? null) === as);
  // The supporting characters by group, one section for each group's key (the server's rule), named as the cast holds the group for its
  // first member, in the order that member comes.
  const groups = new Map<string, { name: string; members: CastMemberRow[] }>();
  const ungrouped: CastMemberRow[] = [];
  for (const m of of("supporting")) {
    const group = m.casting?.group ?? null;
    if (group === null) {
      ungrouped.push(m);
      continue;
    }
    const key = groupKey(group);
    const held = groups.get(key);
    if (held === undefined) groups.set(key, { name: group, members: [m] });
    else held.members.push(m);
  }
  const part = (id: string, title: string, members: readonly CastMemberRow[], aside?: ComponentChildren) =>
    members.length === 0 ? null : (
      <Section key={id} id={id} title={`${title} (${members.length})`} aside={aside} flush>
        <ul class="lre-rowlist">
          {members.map((m) => (
            <MemberLine key={m.id} member={m} onOpen={() => props.onOpen(m.id)} />
          ))}
        </ul>
      </Section>
    );
  return (
    <div class="lre-stack rpe-page" data-page="cast">
      <PageHeader title="Cast" subtitle="Every character this chat knows, by casting; open one for their sheet." />
      {problem}
      {shown.list === null ? null : <RecordsToPutInOrder members={characters} inOrder={shown.inOrder} onInOrder={props.onInOrder} />}
      {shown.list === null ? null : <WaitsForAll members={characters} takeIn={shown.takeIn} onTakeIn={props.onTakeIn} />}
      {shown.presses === null ? null : <CastPressesSection presses={shown.presses} pressState={shown.pressState} onCastPress={props.onCastPress} />}
      {shown.list === null ? (
        shown.loading ? (
          <p class="lre-muted rpe-line">Reading the cast…</p>
        ) : null
      ) : characters.length === 0 ? (
        <Empty icon="users" title="No character yet">
          <span>A character shows here once the Author adds one or you import one.</span>
        </Empty>
      ) : (
        <>
          <SearchField value={shown.find} label="Find a character" placeholder="A name, a line or a group" status={words === "" ? undefined : counted(found.length, "character")} onInput={props.onFind} />
          {found.length === 0 ? <p class="lre-muted rpe-line">No character's name, line or group holds those words.</p> : null}
          {part("principals", "Principals", of("principal"))}
          {[...groups].map(([key, g]) => part(`group:${key}`, `Supporting: ${g.name}`, g.members, <span class="rpe-meta" data-ensemble={key}>{ensembleWords(shown.ensembles[key])}</span>))}
          {part("supporting", groups.size === 0 ? "Supporting" : "Supporting, in no group", ungrouped)}
          {part("extras", "Extras", of("extra"))}
          {part("uncast", "Not cast yet", of(null))}
        </>
      )}
      {shown.list === null ? null : <p class="rpe-meta">{counted(characters.length, "character")}</p>}
    </div>
  );
}
/** A person's money from the kept chunk (`mountMoney`), mounted again when the chat or the person changes. */
function KeptMoney(props: { chat: string; party: string }) {
  const app = useApp();
  const settings = useUiSettings();
  const { chat, party } = props;
  return (
    <div class="rpe-play rpe-kept-money">
      <KeptSlot class="rpe-kept-money-body" keys={[chat, party]} mount={(kept, root) => kept.mountMoney(root, { client: app.client, chat, party, host: app.keptHost(), timers: app.timers, settings: () => settings.values.get(), openBuild: () => app.go({ page: "build", chat }), open: app.go })} />
    </div>
  );
}

export function CastPage(props: { chat: string; character?: string }) {
  const app = useApp();
  const { chat } = props;
  const [shown, setShown] = useState<CastShown>(NO_CAST);
  const reader = useRef<CastReader | null>(null);
  useEffect(() => {
    setShown(NO_CAST);
    const reading = readCast(app.client, chat, setShown);
    reading.readPresses();
    if (props.character) reading.open(props.character);
    reader.current = reading;
    const off = onChatChange(app.client, chat, () => {
      reading.refresh();
      reading.readPresses();
    });
    return () => {
      off();
      reading.stop();
      reader.current = null;
    };
  }, [chat, props.character]);
  return (
    <CastView
      shown={shown}
      onOpen={(id, at) => reader.current?.open(id, at)}
      onClose={() => props.character ? app.go({ page: "cast", chat }) : reader.current?.close()}
      onStrike={(ask) => reader.current?.strike(ask)}
      onEdit={(edit) => reader.current?.edit(edit)}
      onMore={(list, skip) => reader.current?.more(list, skip)}
      onNewest={() => reader.current?.newest()}
      onDraft={(name, value) => reader.current?.draft(name, value)}
      onTakeIn={(step, who) => reader.current?.takeIn(step, who)}
      onInOrder={(step, who) => reader.current?.inOrder(step, who)}
      onCastPress={(press, step) => reader.current?.castPress(press, step)}
      onFind={(words) => reader.current?.find(words)}
      material={record => <MaterialReality key={record.character.id} record={record} />}
      onVoice={(key, definition) => app.go({ page: "sessions", chat, at: ["actor", key, definition] })}
      onTurn={turn => app.go({ page: "turns", chat, at: [turn] })}
      money={(party) => <KeptMoney chat={chat} party={party} />}
      session={(character, casting, pinned) => <SessionPanel chat={chat} character={character} casting={casting} pinned={pinned} />}
    />
  );
}

export const entry: PageEntry = { id: "cast", title: "Cast", icon: "users", shells: ["web", "drawer"], needsChat: true, often: false, order: 50, render: (route) => <CastPage chat={route.chat} character={route.at?.[0]} /> };
