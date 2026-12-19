// The Prompt page's routes (plan §4.8, §14): the preset's prompt map as found in a turn's prompt (the
// newest kept on the chat's path, or one named, read in the session it played in), with whether its text could be told apart, Lumiverse's own clipping
// inside the window and the old engines' blocks the preset still holds; each turn's notices and front,
// newest first, a page as long as the turn list's settings say; and his edits to the map. Showing and
// editing are RPH's (`promptMap.show`, `promptMap.edit`): nothing here touches the stored map, and each
// edit is kept as his. A refusal is RPH's, in the words of `.prompts/prompt-map.md`.

import type { PromptMapEdit, RawLayout, Scope } from "../app/host-contracts";
import { type PageSizes, route, RouteError, shape } from "../app";
import { PLAYER } from "../play/owner-edits";
import { isRecord } from "../shared/json";
import { locatePrompt, messageText } from "./prompt";
import { JoinedTurnError } from "../store";
import { pgTextArray } from "../store/pg-sql";
import type { Turns } from "./lane";
import { turnSettings } from "./settings";
import { promptEditAsk, promptShownReply, promptTurnShown } from "./shapes";
import { NO_SESSION } from "./turns";

/** A preset block of the old engines', by its name: `RPEngine · <step>`. */
const OLD_BLOCK = /^RPEngine\s*·\s*(.+)$/;
/** An old engine's outlet reference left in a block's text. */
const OLD_OUTLET = /\{\{\s*outlet::(lre_[^}\s]+)\s*\}\}/g;

/** Lumiverse's own clipping inside the window, as the receipt kept it on the turn's cut; null where it left nothing out. */
function clippedOf(cut: unknown): { count: number; by: "memory" | "message-limit" | "context-size" | null } | null {
  if (!isRecord(cut) || !isRecord(cut.clipped)) return null;
  const { count, by } = cut.clipped;
  if (typeof count !== "number" || count <= 0) return null;
  return { count, by: by === "memory" || by === "message-limit" || by === "context-size" ? by : null };
}

/** The old engines' blocks the preset still held in a turn's breakdown: blocks by their name, outlets by a reference left in a block's text. */
function oldBlocks(layout: RawLayout | null): { kind: "block" | "outlet"; name: string; in: string }[] {
  if (layout === null) return [];
  return layout.blocks.flatMap((b) => {
    const named = OLD_BLOCK.exec(b.name.trim());
    const outlets = [...b.text.matchAll(OLD_OUTLET)].map((m) => ({ kind: "outlet" as const, name: m[1] ?? "", in: b.name }));
    return [...(named?.[1] !== undefined ? [{ kind: "block" as const, name: named[1].trim(), in: b.name }] : []), ...outlets];
  });
}

/**
 * What the Prompt page does, as functions, for the parts of RPE that read the prompt map and edit it as the page does (the Assistant's
 * tools): each does what its route did, in the same words of refusal, and the routes call them.
 */
export function promptOps(turns: Turns) {
  /**
   * The scope RPH reads a turn's kept prompt in: the turn named, or where none is, the newest turn on the chat's path whose prompt RPH
   * found its slices in; each with the session it played in. A turn of another chat is not there; a joined one named is answered as a fact.
   */
  const scopeOf = async (user: string, chat: string, turn: string | undefined): Promise<Scope & { turn: string }> => {
    const store = turns.store.user(user);
    if (turn === undefined) {
      const latest = await turns.store.db.get<{ turn: string; session: string }>(
        `SELECT t.id AS turn, r.session FROM chat c
         CROSS JOIN LATERAL jsonb_array_elements(c.path::jsonb) WITH ORDINALITY AS e(step, pos)
         JOIN turn t ON t."user" = c."user" AND t.id = e.step->>'turn' AND t.joined IS NULL
         JOIN prompt_located p ON p."user" = t."user" AND p.turn = t.id
         JOIN turn_run r ON r."user" = t."user" AND r.turn = t.id
         WHERE c."user" = $1 AND c.id = $2 ORDER BY e.pos DESC, r.received DESC, r.id DESC LIMIT 1`,
        [user, chat],
      );
      if (latest) return { user, chat, ...latest };
      throw new RouteError(404, `RPE keeps no turn's prompt for chat ${chat}.`);
    }
    const row = await store.turn(turn);
    if (row !== null && row.chat === chat && row.joined !== null) throw new JoinedTurnError(turn, row.joined);
    const run = await turns.runs.record(user, turn);
    if (row === null || row.chat !== chat || run === null) throw new RouteError(404, `Chat ${chat} has no turn ${turn}.`);
    return { user, chat, session: run.session, turn };
  };

  const prompt = async (scope:Scope & {turn:string}) => {
    const [carried, located, map] = await Promise.all([
      turns.prompts.carried(scope.user, scope.turn, scope.chat), turns.prompts.located(scope.user, scope.turn), turns.prompts.map(scope),
    ]);
    if (!carried) return;
    const current = carried.prompt && map ? locatePrompt(carried.layout, carried.prompt, map) : located;
    const part = ({message,start,end}:{message:number;start:number;end:number}) => {
      const msg = carried.prompt?.[message];
      return msg ? messageText(msg).slice(start,end) : "";
    };
    const slices = current?.slices.map(({marker,kind,at,length}) => {
      const match = map?.slices.find(m=>m.marker===marker);
      return {marker,kind,at,length,text:at.map(part).join(""),...(match && {
        line:match.line,behaviour:match.behaviour,edited:match.edited,found:match.find.block ? "block" as const : match.find.signature ? "signature" as const : "place" as const })};
    }) ?? [];
    const unclaimed = current?.unclaimed ?? carried.layout.messages.map(({length},message)=>({message,start:0,end:length}));
    return { carried, turn:scope.turn, preset:carried.layout.preset, mapped:!!map, slices,
      notices:located?.notices ?? [{kind:"unmapped" as const}], front:located?.front ?? {length:0},
      unclaimed:unclaimed.map(p=>({...p,text:part(p)})) };
  };
  /** The map as found in the turn's prompt, with what RPE kept of its request beside it. */
  const shown = async (scope: Scope & { turn: string }) => {
    const map = await prompt(scope);
    if (map === undefined) throw new RouteError(404, `RPE no longer keeps the prompt of turn ${scope.turn}.`);
    const { carried } = map;
    return {
      turn: map.turn,
      preset: map.preset,
      mapped: map.mapped,
      // What was recorded when the turn was played says how its prompt was known then; the map may have been learned since.
      playedMapped: !map.notices.some((notice) => notice.kind === "unmapped"),
      complete: carried?.layout.complete ?? true,
      slices: map.slices,
      unclaimed: map.unclaimed,
      notices: map.notices,
      front: map.front,
      clipped: clippedOf(carried?.cut),
      // The thinking Lumiverse sent back with earlier replies, which the door read apart and gave no agent (`readBodyMessages`, `promptOf`).
      thinkingBack: carried?.layout.messages.filter((m) => m.thinking !== undefined).length ?? 0,
      old: oldBlocks(carried?.layout ?? null),
    };
  };

  return {
    /** The map as found in a turn's prompt (the chat's newest whose prompt RPE still keeps when `turn` is left out), with what RPE kept of its request beside it. */
    shown: async (user: string, chat: string, turn?: string) => shown(await scopeOf(user, chat, turn)),
    /** One of the user's edits to the map as found in a turn's prompt, kept as theirs for every chat on the preset; the map as found again. A refusal is RPH's, in the words of `.prompts/prompt-map.md`. */
    async edit(user: string, chat: string, turn: string | undefined, body: PromptMapEdit) {
      const scope = await scopeOf(user, chat, turn);
      const map = await turns.prompts.map(scope);
      if (!map) throw new RouteError(409,"unmapped");
      const names = body.edit === "merge" ? body.markers : [body.marker];
      const selected = map.slices.filter(s=>names.includes(s.marker));
      const first = selected[0];
      if (!first || selected.length !== names.length) throw new RouteError(400,"missing_marker");
      first.edited = true;
      switch (body.edit) {
        case "line": first.line = body.line; break;
        case "rename": first.marker = body.to; break;
        case "kind": first.kind = body.to; break;
        case "merge":
          first.marker = body.as;
          map.slices = map.slices.filter(s=>s === first || !selected.includes(s)); break;
        case "split": map.slices.splice(map.slices.indexOf(first)+1,0,{...first,marker:body.second,find:{signature:body.at}}); break;
      }
      if (new Set(map.slices.map(s=>s.marker)).size !== map.slices.length) throw new RouteError(409,"duplicate_marker");
      await turns.prompts.saveMap(scope,map,{id:PLAYER,definition:PLAYER});
      return shown(scope);
    },
    /** A history page's sizes: the turn list's own settings for the chat. */
    async sizes(user: string, chat: string): Promise<PageSizes> {
      const { turnsPage } = await turnSettings(turns.files, { user, chat, session: NO_SESSION }, turns.env.log);
      return { default: turnsPage.size, most: turnsPage.most };
    },
    /** Each turn's prompt notices and front, newest first, with its number on the chat's path and Lumiverse's clipping, for the turns whose prompt RPE still keeps; `after` is the `next` of the page before. */
    async history(user: string, chat: string, ask: { limit: number; after?: string | undefined }) {
      const rows = await turns.prompts.locatedPage(user, chat, ask.limit + 1, ask.after);
      const page = rows.slice(0, ask.limit);
      const positions = page.length === 0 ? [] : await turns.store.db.all<{ turn: string; n: number }>(
        `SELECT step->>'turn' AS turn, pos AS n FROM chat c
         CROSS JOIN LATERAL jsonb_array_elements(c.path::jsonb) WITH ORDINALITY AS e(step, pos)
         WHERE c."user" = $1 AND c.id = $2 AND (step->>'turn') = ANY(${pgTextArray("$3")})`,
        [user, chat, JSON.stringify(page.map(r => r.turn))],
      );
      const numbers = new Map(positions.map(p => [p.turn, p.n]));
      const last = page.at(-1);
      return {
        items: page.map((r) => ({ turn: r.turn, n: numbers.get(r.turn) ?? null, at: r.received, notices: r.located.notices, front: r.located.front, clipped: clippedOf(r.cut) })),
        next: rows.length > ask.limit && last !== undefined ? `${last.received}~${last.turn}` : null,
      };
    },
  };
}

/** What the Prompt page does (`promptOps`). */
export type PromptOps = ReturnType<typeof promptOps>;

const turnQuery = { turn: shape.optional(shape.turnId(), "The turn whose prompt is read; the chat's newest whose prompt RPE still keeps when left out.") };

export function promptRoutes(turns: Turns) {
  const ops = promptOps(turns);
  /** A history page's sizes: the turn list's own settings for the chat (a page's call always has its user and its chat). */
  const historySizes = (at: { readonly params: { readonly [name: string]: string }; readonly user: string | null }): Promise<PageSizes> => ops.sizes(at.user ?? "", at.params.chat ?? "");

  return [
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/prompt",
      access: "page",
      group: "turns",
      does: "The prompt map of the chat's preset as found in a turn's prompt: each slice's marker, kind, line, behaviour, text, where and how it was found and what the breakdown said; the text no slice claims; the turn's notices and front; Lumiverse's clipping; and the old engines' blocks still in the preset.",
      query: turnQuery,
      reply: promptShownReply,
      joined: true,
      handle: ({ user, params, query }) => ops.shown(user, params.chat, query.turn),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/prompt/history",
      access: "page",
      group: "turns",
      does: "Each turn's prompt notices and front, newest first, with its number on the chat's path and Lumiverse's clipping, for the turns whose prompt RPE still keeps. The settings `turns.page` and `turns.maxPage` give a page's length.",
      reply: shape.page(promptTurnShown),
      paged: { sizes: historySizes },
      handle: ({ user, params, query }) => ops.history(user, params.chat, query),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/prompt/edit",
      access: "page",
      group: "turns",
      does: "Makes one of his edits to the prompt map as found in a turn's prompt (rename a marker, merge slices, split one, correct a line, change a kind), kept as his for every chat on the preset, and answers the map as found again; a refusal is said in the prompt map's words.",
      query: turnQuery,
      body: promptEditAsk,
      reply: promptShownReply,
      joined: true,
      // What it keeps is the preset's, not the chat's, and it edits the map found in a turn's prompt, which only a chat RPE holds has.
      takesChat: false,
      handle: ({ user, params, query, body }) => ops.edit(user, params.chat, query.turn, body),
    }),
  ] as const;
}
