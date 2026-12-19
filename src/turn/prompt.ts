// RPH's prompt port (`PromptPort` in `rp-harness/contract`; plan §4.8): the raw layout of the prompt
// each turn's request carried, as the adapter laid it out when the request came, and the prompt maps,
// one per preset, kept for every chat on that preset. Also where the lore that activated for a turn is
// kept (Lumiverse's own event said it, before the request or after), which the lore lane asks for (`LoreTurns`),
// with the speaker and the persona the turn's generation named. A turn's prompt and where its slices were
// are kept only while its folder is kept whole (`prune`); the maps stay.

import type { PgDb, PgTx } from "../app";
import { expiryFilter } from "../app/retained";
import type { Log } from "rp-harness/contracts";
import type { AgentRef, LocatedSlices, PromptMap, PromptPort, RawLayout, Scope } from "../app/host-contracts";
import type { ActivatedEntry, LoreReceipt, LoreTurns } from "../lore";
import { isRecord } from "../shared/json";
import { pgTextArray } from "../store/pg-sql";
import type { Writes } from "./kv";

/** A prompt's message as RPE passed it on: its role and its content as Lumiverse sent it (text, or a list of parts). */
export interface PassedMessage {
  role: string;
  content: string | unknown[];
}

/** What a turn's request carried that the prompt port and the lore keep: its layout, the prompt as passed on, the lore that activated, and the window's cut. */
export interface Received {
  user: string;
  turn: string;
  chat: string;
  layout: RawLayout;
  /** Absent where the caller keeps no prompt (a carried turn's): nothing is then told apart against it. */
  prompt?: readonly PassedMessage[];
  lore: readonly ActivatedEntry[];
  cut: unknown;
  /** The messages Lumiverse's memory stood in for with a summary in this prompt. */
  summarized: readonly string[];
  /** The character the generation spoke as, by Lumiverse's id, and the persona it named; null where the tag named none. */
  speaker: string | null;
  persona: string | null;
  at: number;
}

export function messageText({content}: PassedMessage): string {
  return typeof content === "string" ? content : content.flatMap(b => isRecord(b) && typeof b.text === "string" ? [b.text] : []).join("");
}

/** Match the preset against the adapter's source offsets. Preserve the played
 * locations independently of later edits to the preset. */
export function locatePrompt(layout: RawLayout, prompt: readonly PassedMessage[], map?: PromptMap): LocatedSlices {
  const result: LocatedSlices = { preset: layout.preset, slices: [], unclaimed: [], notices: [], front: {length:0} };
  if (!map) result.notices.push({kind:"unmapped"});
  if (!layout.complete) result.notices.push({kind:"incomplete"});
  if (!map?.slices.length) {
    result.unclaimed = layout.messages.map((m, message) => ({ message, start: 0, end: m.length }));
    return result;
  }
  const texts = prompt.map(messageText);
  type Position = LocatedSlices["unclaimed"][number];
  const named = new Map<string, Position[]>();
  const history: Position[] = [];
  const slices = map.slices;
  // A signature split inside a named block ends at the same block boundary.
  for (const [message, raw] of layout.messages.entries()) {
    const body = texts[message] ?? "";
    const ranges = raw.parts.flatMap(part => part.blocks.map(b => ({ ...b, name: layout.blocks[b.block]?.name })));
    for (const part of raw.parts) if (part.kind === "history") history.push({ message, start: part.start, end: part.end });
    for (const { marker, find } of slices) {
      if (find.role && find.role !== raw.role || named.has(marker)) continue;
      const block = find.block && ranges.find(b => b.name === find.block);
      const signature = find.signature ? body.indexOf(find.signature) : -1;
      const start = block ? block.start : signature;
      if (start < 0 || raw.parts.some(p => p.kind === "history" && p.start <= start && start < p.end)) continue;
      const end = block ? block.end : ranges.find(b => b.start <= start && start < b.end)?.end ?? raw.length;
      named.set(marker, [{ message, start, end }]);
    }
  }
  // A moving part can have no stable text. Place it between the named
  // neighbours, excluding history even when its words match a signature.
  const at = (key: string) => key === "history" ? history : named.get(key);
  for (const { marker, find } of slices) {
    if (named.has(marker) || !find.after && !find.before) continue;
    const left = find.after ? at(find.after)?.at(-1) : { message: 0, end: 0 };
    const right = find.before ? at(find.before)?.[0] : { message: texts.length - 1, start: texts.at(-1)?.length ?? 0 };
    if (!left || !right) continue;
    const positions: Position[] = [];
    for (let message = left.message; message <= right.message; message++) {
      const raw = layout.messages[message];
      if (!raw || find.role && find.role !== raw.role) continue;
      for (const part of raw.parts) {
        if (part.kind === "history") continue;
        const start = Math.max(part.start, message === left.message ? left.end : 0);
        const end = Math.min(part.end, message === right.message ? right.start : raw.length);
        if (start < end) positions.push({ message, start, end });
      }
    }
    if (positions.length) named.set(marker, positions);
  }
  const ordered = [...named.values()].flat().sort((a, b) => a.message - b.message || a.start - b.start);
  let next = 0;
  for (const [message, raw] of layout.messages.entries()) {
    let from = 0;
    while (ordered[next]?.message === message) {
      const pos = ordered[next++]!;
      if (ordered[next]?.message === message) pos.end = Math.min(pos.end, ordered[next]!.start);
      if (pos.start > from) result.unclaimed.push({ message, start: from, end: pos.start });
      from = pos.end;
    }
    if (from < raw.length) result.unclaimed.push({ message, start: from, end: raw.length });
  }
  for (const { marker, kind } of slices) {
    const positions = named.get(marker)?.filter(p => p.start < p.end);
    if (!positions?.length) {
      result.notices.push({ kind: "gone", marker });
      continue;
    }
    const text = positions.map(p => texts[p.message]?.slice(p.start, p.end)).join("");
    const hash = new Bun.CryptoHasher("sha256").update(text).digest("hex");
    result.slices.push({ marker, kind, at: positions, length: text.length, hash });
  }
  return result;
}

export interface TurnPrompts extends PromptPort {
  /** Keeps what a turn's request carried; inside a queued write. */
  keep(db: PgTx, received: Received): Promise<void>;
  /** Keeps with a turn's request record the text of the player's message it answered, as it was sent it; inside a queued write. */
  answered(db: PgTx, user: string, turn: string, message: { message: string; hash: string; text: string }): Promise<void>;
  /** The text a message of the player's had when a kept turn answered it with that hash; null where no kept turn did. */
  answeredText(user: string, chat: string, message: string, hash: string): Promise<string | null>;
  /** Joins lore Lumiverse said activated for a turn's generation, heard after its request was kept, to the turn's record; inside a queued write. */
  addLore(db: PgTx, user: string, turn: string, lore: readonly ActivatedEntry[]): Promise<void>;
  /** Keeps with a turn's request record the lore its scene's prompts have held, as the turn found it (`lore-kept.ts` `SceneKept`); inside a queued write. */
  keepScene(db: PgTx, user: string, turn: string, scene: unknown): Promise<void>;
  /** That list as a turn of the chat kept it, as its row holds it (read with `sceneRead`); null where RPE holds no prompt for the turn, or it kept none. */
  scene(user: string, chat: string, turn: string): Promise<unknown>;
  /** The messages Lumiverse's memory stands in for with a summary in the chat's latest prompt. */
  summarized(user: string, chat: string): Promise<ReadonlySet<string>>;
  /** The receipt's cut (`Cut`, as JSON) the chat's latest kept prompt carried; null where no prompt of the chat is kept. */
  latestCut(user: string, chat: string): Promise<unknown>;
  /** The first history message a turn's prompt kept, by the cut its request carried; null where the window cut nothing, or none was kept. */
  keptFrom(user: string, turn: string): Promise<string | null>;
  /** The first history message the prompt an agent's work reads kept: its turn's, or for work of no turn (null) the chat's latest kept prompt's; null where that prompt's window cut nothing, or none is kept. */
  keptAt(user: string, chat: string, turn: string | null): Promise<string | null>;
  /** Where the slices of the chat's prompts were found, by turn, as RPH saved it; null for a turn that has none kept. */
  located(user: string, turn: string): Promise<LocatedSlices | null>;
  /** What a turn's request carried as kept: its raw layout, the receipt's cut (`Cut`, as JSON) and the prompt as passed on (null for a turn kept before it was); null for a turn whose prompt is not kept. */
  carried(user: string, turn: string, chat?: string): Promise<{ layout: RawLayout; cut: unknown; prompt: PassedMessage[] | null } | null>;
  /**
   * The chat's turns whose prompt slices are kept, newest first: `limit` of them, after the place `after` (`<received>~<turn>`) when
   * named; each with when its request came, where its slices were and the receipt's cut.
   */
  locatedPage(user: string, chat: string, limit: number, after?: string): Promise<{ turn: string; received: number; located: LocatedSlices; cut: unknown }[]>;
  /**
   * Lets go of the prompts the chat's turns carried, and where their slices were, but for the newest `keep` of them and those of turns
   * going on (`going`); inside a queued write.
   */
  prune(db: PgTx, user: string, chat: string, keep: number, going: ReadonlySet<string>): Promise<void>;
  /** The lore that activated for each turn's prompt, as the lore lane asks for it. */
  readonly lore: LoreTurns;
  /**
   * Brings the chat's `PROMPT-MAP.md` up to date with the map of the preset its latest turn was played on, or that turn's raw layout
   * where no map is learned yet; the file is written only where its text changed. A failure is logged.
   */
  mapFile(user: string, chat: string): Promise<void>;
}

/** Writes a chat's `PROMPT-MAP.md` from its preset's map (undefined: none learned yet) and its latest layout. */
export type MapFileWriter = (user: string, chat: string, map: PromptMap | undefined, layout: RawLayout | null) => Promise<void>;

/** A turn's kept layout, made before the names of its prompt's blocks were known, named by those the door found since for its chat (`Hints.named`); `prompt`: the turn's messages as passed on. */
export type LayoutNames = (chat: string, layout: RawLayout, prompt: readonly PassedMessage[]) => RawLayout;

/** The prompt part `PROMPT-MAP.md` is laid out by, and the file's name at the top of the chat's folder. */
export const PROMPT_MAP_FILE = "prompt-map-file";
export const PROMPT_MAP_FILENAME = "PROMPT-MAP.md";

export function turnPrompts(db: PgDb, writes: Writes, now: () => number, writeMapFile?: MapFileWriter, log?: Log, names?: LayoutNames): TurnPrompts {
  /** The preset the scope's turn was played on; for a scope with no turn, the chat's latest turn's. */
  const presetOf = async (scope: Scope): Promise<string | null> => {
    const row =
      scope.turn !== undefined
        ? await db.get<{ preset: string | null }>('SELECT preset FROM turn_prompt WHERE "user" = $1 AND turn = $2', [scope.user, scope.turn])
        : await db.get<{ preset: string | null }>('SELECT preset FROM turn_prompt WHERE "user" = $1 AND chat = $2 ORDER BY received DESC LIMIT 1', [scope.user, scope.chat]);
    return row?.preset ?? null;
  };
  const mapOf = async (user: string, preset: string | null): Promise<PromptMap | undefined> => {
    const row = preset === null ? null : await db.get<{ map: string }>('SELECT map FROM prompt_map WHERE "user" = $1 AND preset = $2', [user, preset]);
    return row === null ? undefined : (JSON.parse(row.map) as PromptMap);
  };
  const mapFile = async (user: string, chat: string): Promise<void> => {
    if (writeMapFile === undefined) return;
    const row = await db.get<{ layout: string; preset: string | null }>('SELECT layout, preset FROM turn_prompt WHERE "user" = $1 AND chat = $2 ORDER BY received DESC LIMIT 1', [user, chat]);
    if (row === null) return;
    await writeMapFile(user, chat, await mapOf(user, row.preset), JSON.parse(row.layout) as RawLayout).catch((error: unknown) =>
      log?.error("A chat's PROMPT-MAP.md could not be written.", { chat, error: error instanceof Error ? error.message : String(error) }),
    );
  };
  return {
    mapFile,
    async keep(into, r) {
      await into.run(
        `INSERT INTO turn_prompt ("user", turn, chat, preset, layout, lore, cut, received, summarized, speaker, persona, prompt)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT ("user", turn) DO UPDATE SET
           chat = EXCLUDED.chat, preset = EXCLUDED.preset, layout = EXCLUDED.layout, lore = EXCLUDED.lore,
           cut = EXCLUDED.cut, received = EXCLUDED.received, summarized = EXCLUDED.summarized,
           speaker = EXCLUDED.speaker, persona = EXCLUDED.persona, prompt = EXCLUDED.prompt`,
        [
          r.user,
          r.turn,
          r.chat,
          r.layout.preset?.id ?? null,
          JSON.stringify(r.layout),
          JSON.stringify(r.lore),
          JSON.stringify(r.cut ?? null),
          r.at,
          JSON.stringify(r.summarized),
          r.speaker,
          r.persona,
          r.prompt === undefined ? null : JSON.stringify(r.prompt),
        ],
      );
      if (r.prompt) {
        const layout = names?.(r.chat,r.layout,r.prompt) ?? r.layout;
        const preset = layout.preset?.id;
        const row = preset && await into.get<{map:string}>('SELECT map FROM prompt_map WHERE "user"=$1 AND preset=$2',[r.user,preset]);
        const located = locatePrompt(layout,r.prompt,row ? JSON.parse(row.map) as PromptMap : undefined);
        const prior = await into.get<{layout:string}>(
          'SELECT layout FROM turn_prompt WHERE "user"=$1 AND chat=$2 AND turn<>$3 ORDER BY received DESC LIMIT 1',[r.user,r.chat,r.turn]);
        if (prior) {
          const before = JSON.parse(prior.layout) as RawLayout;
          for (const [i,m] of layout.messages.entries()) {
            if (m.hash !== before.messages[i]?.hash) {
              const broken = located.slices.find(s => s.at.some(a => a.message === i));
              if (broken) located.front.brokenBy = broken.marker;
              break;
            }
            located.front.length += m.length;
          }
        }
        await into.run('INSERT INTO prompt_located ("user",turn,located,saved) VALUES ($1,$2,$3,$4) ON CONFLICT ("user", turn) DO UPDATE SET located=EXCLUDED.located, saved=EXCLUDED.saved',
          [r.user,r.turn,JSON.stringify(located),now()]);
      }
    },
    async answered(into, user, turn, m) {
      await into.run('UPDATE turn_prompt SET answered = $1, answered_hash = $2, answered_text = $3 WHERE "user" = $4 AND turn = $5', [m.message, m.hash, m.text, user, turn]);
    },
    async answeredText(user, chat, message, hash) {
      const row = await db.get<{ text: string }>(
        'SELECT answered_text AS text FROM turn_prompt WHERE "user" = $1 AND chat = $2 AND answered = $3 AND answered_hash = $4 ORDER BY received DESC LIMIT 1',
        [user, chat, message, hash],
      );
      return row?.text ?? null;
    },

    async addLore(into, user, turn, lore) {
      const row = await into.get<{ lore: string }>('SELECT lore FROM turn_prompt WHERE "user" = $1 AND turn = $2', [user, turn]);
      if (row === null) return;
      const had = JSON.parse(row.lore) as ActivatedEntry[];
      const known = new Set(had.map((e) => e.id));
      await into.run('UPDATE turn_prompt SET lore = $1 WHERE "user" = $2 AND turn = $3', [JSON.stringify([...had, ...lore.filter((e) => !known.has(e.id))]), user, turn]);
    },

    async keepScene(into, user, turn, scene) {
      await into.run('UPDATE turn_prompt SET scene = $1 WHERE "user" = $2 AND turn = $3', [JSON.stringify(scene), user, turn]);
    },
    async scene(user, chat, turn) {
      const row = await db.get<{ scene: string | null }>('SELECT scene FROM turn_prompt WHERE "user" = $1 AND chat = $2 AND turn = $3', [user, chat, turn]);
      if (row === null || row.scene === null) return null;
      try {
        return JSON.parse(row.scene) as unknown;
      } catch {
        // A row that does not parse holds nothing to compare with.
        return null;
      }
    },

    async summarized(user, chat) {
      const row = await db.get<{ summarized: string }>('SELECT summarized FROM turn_prompt WHERE "user" = $1 AND chat = $2 ORDER BY received DESC LIMIT 1', [user, chat]);
      return new Set(row === null ? [] : (JSON.parse(row.summarized) as string[]));
    },

    async latestCut(user, chat) {
      const row = await db.get<{ cut: string }>('SELECT cut FROM turn_prompt WHERE "user" = $1 AND chat = $2 ORDER BY received DESC LIMIT 1', [user, chat]);
      return row === null ? null : (JSON.parse(row.cut) as unknown);
    },

    async keptFrom(user, turn) {
      const row = await db.get<{ cut: string }>('SELECT cut FROM turn_prompt WHERE "user" = $1 AND turn = $2', [user, turn]);
      const cut: unknown = row === null ? null : JSON.parse(row.cut);
      return isRecord(cut) && isRecord(cut.keep) && typeof cut.keep.id === "string" ? cut.keep.id : null;
    },

    async keptAt(user, chat, turn) {
      if (turn !== null) return await this.keptFrom(user, turn);
      const cut = await this.latestCut(user, chat);
      return isRecord(cut) && isRecord(cut.keep) && typeof cut.keep.id === "string" ? cut.keep.id : null;
    },

    async located(user, turn) {
      const row = await db.get<{ located: string }>('SELECT located FROM prompt_located WHERE "user" = $1 AND turn = $2', [user, turn]);
      return row === null ? null : (JSON.parse(row.located) as LocatedSlices);
    },

    async carried(user, turn, chat) {
      const row = await db.get<{ layout: string; cut: string; prompt: string | null }>('SELECT layout, cut, prompt FROM turn_prompt WHERE "user" = $1 AND turn = $2', [user, turn]);
      if (!row) return null;
      const prompt = row.prompt === null ? null : JSON.parse(row.prompt) as PassedMessage[];
      const raw = JSON.parse(row.layout) as RawLayout;
      const layout = chat && prompt && names ? names(chat, raw, prompt) : raw;
      return { layout, cut: JSON.parse(row.cut) as unknown, prompt };
    },

    async locatedPage(user, chat, limit, after) {
      const at = after?.indexOf("~") ?? -1;
      const from = after === undefined || at < 0 ? null : { received: Number(after.slice(0, at)), turn: after.slice(at + 1) };
      const base = 'SELECT p.turn, p.received, p.cut, l.located FROM turn_prompt p JOIN prompt_located l ON l."user" = p."user" AND l.turn = p.turn WHERE p."user" = $1 AND p.chat = $2';
      const rows =
        from === null
          ? await db.all<{ turn: string; received: number; cut: string; located: string }>(`${base} ORDER BY p.received DESC, p.turn DESC LIMIT $3`, [user, chat, limit])
          : await db.all<{ turn: string; received: number; cut: string; located: string }>(
              `${base} AND (p.received < $3 OR (p.received = $3 AND p.turn < $4)) ORDER BY p.received DESC, p.turn DESC LIMIT $5`,
              [user, chat, from.received, from.turn, limit],
            );
      return rows.map((r) => ({ turn: r.turn, received: r.received, located: JSON.parse(r.located) as LocatedSlices, cut: JSON.parse(r.cut) as unknown }));
    },

    async prune(into, user, chat, keep, going) {
      const old = (await into.all<{ turn: string }>(
        `SELECT turn FROM (SELECT "user", chat, turn FROM turn_prompt WHERE "user" = $1 AND chat = $2
          ORDER BY received DESC OFFSET $3) AS turn_prompt WHERE TRUE` + await expiryFilter(into, user, "turn_prompt"),
        [user, chat, keep],
      )).flatMap((r) => (going.has(r.turn) ? [] : [r.turn]));
      if (old.length === 0) return;
      const turns = JSON.stringify(old);
      await into.run(`DELETE FROM prompt_located WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})`, [user, turns]);
      await into.run(`DELETE FROM turn_prompt WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})`, [user, turns]);
    },

    async layout(scope) {
      if (scope.turn === undefined) throw new Error("A prompt's layout is asked for a turn, and this scope names none.");
      const kept = await this.carried(scope.user, scope.turn, scope.chat);
      if (!kept) throw new Error(`RPE received no prompt for turn ${scope.turn}.`);
      return kept.layout;
    },

    async map(scope) {
      return await mapOf(scope.user, await presetOf(scope));
    },

    async saveMap(scope, map: PromptMap, by: AgentRef) {
      await writes.run(
        async (into) =>
          await into.run(
            'INSERT INTO prompt_map ("user", preset, map, by, saved) VALUES ($1, $2, $3, $4, $5) ON CONFLICT ("user", preset) DO UPDATE SET map = EXCLUDED.map, by = EXCLUDED.by, saved = EXCLUDED.saved',
            [
              scope.user,
              map.preset.id,
              JSON.stringify(map),
              JSON.stringify(by),
              now(),
            ],
          ),
        "keeping a prompt map",
      );
      // Each chat played on the preset now shows the map as saved.
      const chats = await db.all<{ chat: string; preset: string | null }>(
        'SELECT chat, preset FROM turn_prompt t WHERE "user" = $1 AND received = (SELECT max(received) FROM turn_prompt u WHERE u."user" = t."user" AND u.chat = t.chat)',
        [scope.user],
      );
      for (const c of chats) if (c.preset === map.preset.id) await mapFile(scope.user, c.chat);
    },

    async saveLocated(scope, located: LocatedSlices) {
      if (scope.turn === undefined) throw new Error("Where the slices were found is kept for a turn, and this scope names none.");
      const turn = scope.turn;
      await writes.run(
        async (into) => await into.run(
          'INSERT INTO prompt_located ("user", turn, located, saved) VALUES ($1, $2, $3, $4) ON CONFLICT ("user", turn) DO UPDATE SET located = EXCLUDED.located, saved = EXCLUDED.saved',
          [scope.user, turn, JSON.stringify(located), now()],
        ),
        "keeping where the prompt's slices were found",
      );
    },

    lore: {
      async activated(user, chat, turn) {
        const row = await db.get<{ lore: string }>('SELECT lore FROM turn_prompt WHERE "user" = $1 AND chat = $2 AND turn = $3', [user, chat, turn]);
        return row === null ? null : (JSON.parse(row.lore) as ActivatedEntry[]);
      },
      async generation(user, chat, turn) {
        const row = await db.get<{ speaker: string | null; persona: string | null }>('SELECT speaker, persona FROM turn_prompt WHERE "user" = $1 AND chat = $2 AND turn = $3', [user, chat, turn]);
        return row === null ? null : { speaker: row.speaker, persona: row.persona };
      },
      // What the check of the lore on receipt did, as the receipt's cut kept it (`Cut.lore`): each entry it named, by Lumiverse's id.
      async receipt(user, chat, turn) {
        const row = await db.get<{ cut: string }>('SELECT cut FROM turn_prompt WHERE "user" = $1 AND chat = $2 AND turn = $3', [user, chat, turn]);
        const cut: unknown = row === null ? null : JSON.parse(row.cut);
        const lore = isRecord(cut) && isRecord(cut.lore) && cut.lore.checked === true ? cut.lore : null;
        if (lore === null) return null;
        const out = new Map<string, LoreReceipt>();
        const named = (list: unknown, as: LoreReceipt): void => {
          if (Array.isArray(list)) for (const e of list) if (isRecord(e) && typeof e.id === "string") out.set(e.id, as);
        };
        named(lore.notFound, "not-found");
        named(lore.reworded, "reworded");
        named(lore.removed, "kept-out");
        return out;
      },
    },
  };
}
