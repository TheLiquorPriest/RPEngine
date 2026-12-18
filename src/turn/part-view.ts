// The reply-part view (`reply:part(<part>)` / `reply:part`, patch 4.01 task 4.59 (a);
// `4.01-means.md` section 5.2, `4.01-workflows.md` section 7):
//   Laid out exclusively by `guidance/.prompts/part-given.md`, holding for one part of a reply:
//   - the part's beats from the outline (`turn.outlineWindow`), excluding beats already given to
//     earlier parts of the same turn unless explicitly named for this part;
//   - each beat's mark, text, and Author amendment reason (`versions.length > 1`);
//   - each beat's hour from `turn.hoursWindow` or the turn ledger (`beatHour`), or omitted so
//     the template renders "No hour was written down for it.";
//   - each table (`window:play/...` with token count) played for that beat;
//   - people asked alone for `asked` beats;
//   - settled text from `turn.toldWindow` for `told` beats;
//   - promises made of the beat's place (hook-ready for 4.69);
//   - how each person who speaks or acts in the part speaks, whole, once per person;
//   - `played_for` when an understudy played for the player's character in this part (hook-ready for 4.73).
//
// Nothing here authors model-facing prose: every sentence comes from `guidance/.prompts/part-given.md`.

import type { SharedWindowView } from "../shared/host-contracts";
import type { JsonObject, Log } from "rp-harness/contracts";
import type { AgentRef, AttachMoment, Scope } from "../app/host-contracts";
import { type Fields, type Guidance, loadGuidance } from "../app/guidance";
import { groupAt, isUserCharacter } from "../cast/ensemble";
import { baseOf, charactersOf, chatLine, findCharacter, type Character } from "../cast/record";
import { worldAt } from "../cast/secrets";
import { JoinedTurnError, type Store, StoreInputError } from "../store";
import type { TreeFiles } from "../tree";
import { extractPeopleKeys, normalizePersonKey, parseBeatFirstLine, type TurnLedgerStore } from "./ledger";
import { turnSettings } from "./settings";
import { stageAt } from "./stage";

/** Bare view name for the current reply part (`reply:part`). */
export const REPLY_PART_VIEW = "reply:part";

/** Matches `reply:part(<part>)`. */
const REPLY_PART_RE = /^reply:part\(([^)]+)\)$/;

/** Matches explicit table window references like `play/lantern` or `window:play/lantern`. */
const PLAY_WINDOW_RE = /(?:window:)?(play\/[A-Za-z0-9_/-]+)/g;

/** Matches explicit place references like `@place:p-pier` or `place:p-pier`. */
const PLACE_REF_RE = /@?place:([A-Za-z0-9_-]+)/g;

/** Parses `reply:part` or `reply:part(<part>)`; returns `{ part }` (undefined means current/default part) or null. */
export function parseReplyPartView(ref: string): { part?: string } | null {
  const trimmed = ref.trim();
  if (trimmed === REPLY_PART_VIEW) return {};
  const match = REPLY_PART_RE.exec(trimmed);
  if (match === null) return null;
  const part = (match[1] ?? "").trim();
  return part === "" ? {} : { part };
}

export interface PartViewDeps {
  store: Store;
  files: TreeFiles;
  ledger: TurnLedgerStore;
  windows(): { read(scope: import("rp-harness/contracts").Scope, name: string): Promise<SharedWindowView | undefined> };
  log: Log;
}

/** Estimates tokens of a shared window's current parts + conversation lines at `charsPerToken`. */
function windowTokens(view: SharedWindowView, charsPerToken: number): number {
  let chars = 0;
  for (const part of view.parts) chars += (part.versions.at(-1)?.text.length ?? 0) + part.name.length;
  for (const line of view.conversation) chars += line.text.length + line.from.length;
  return Math.max(1, Math.ceil(chars / Math.max(1, charsPerToken)));
}

/** Splits an outline beat's text into an optional leading mark line and its body text. */
function splitBeatMark(rawText: string): { mark?: string; mode: ReturnType<typeof parseBeatFirstLine>["mode"]; text: string } {
  const lines = rawText.split(/\r?\n/);
  const firstIdx = lines.findIndex((l) => l.trim() !== "");
  if (firstIdx < 0) return { mode: null, text: "" };
  const firstLine = lines[firstIdx]!.trim();
  const parsed = parseBeatFirstLine(rawText);
  const rest = lines
    .slice(firstIdx + 1)
    .join("\n")
    .trim();
  const looksLikeTableMark = /^(?:window:)?play\/[A-Za-z0-9_/-]+$/.test(firstLine);
  if ((parsed.mode !== null || looksLikeTableMark) && rest !== "") {
    return { mark: firstLine, mode: parsed.mode, text: rest };
  }
  if (parsed.mode !== null || looksLikeTableMark) {
    return { mark: firstLine, mode: parsed.mode, text: firstLine };
  }
  return { mode: null, text: rawText.trim() };
}

/** Escapes special regex characters in a character's display name for whole-word matching. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Maximum length for the single-line `Temperament:` excerpt drawn from a character's `seed` base record. */
const VOICE_SEED_MAX_CHARS = 240;

/** Formats a character's `seed` into a compact single-line excerpt truncated cleanly at <= 240 chars. */
function compactSeedLine(seed: string): string {
  const oneLine = seed.replace(/\s+/g, " ").trim();
  if (oneLine.length <= VOICE_SEED_MAX_CHARS) return oneLine;
  const cut = oneLine.slice(0, VOICE_SEED_MAX_CHARS - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const clean = lastSpace > VOICE_SEED_MAX_CHARS * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${clean.trimEnd()}…`;
}

/** Resolves a character's speech/voice text whole from their cast base record (`lines`, falling back to `inner_voice`, plus compact `seed` temperament). */
async function voiceOf(store: Store, user: string, chat: string, characterId: string): Promise<string | null> {
  const base = await baseOf(store.db, user, characterId, chat);
  const lines = base.get("lines")?.text.trim() ?? "";
  const inner = base.get("inner_voice")?.text.trim() ?? "";
  const seed = base.get("seed")?.text.trim() ?? "";
  const speech = lines !== "" ? lines : inner;
  if (speech === "") {
    return seed !== "" ? `Temperament: ${compactSeedLine(seed)}` : null;
  }
  if (seed !== "" && !speech.includes(seed)) {
    const compact = compactSeedLine(seed);
    if (!speech.includes(compact)) {
      return `Temperament: ${compact}\n\n${speech}`;
    }
  }
  return speech;
}

/** Renders `reply:part` or `reply:part(<part>)` using `guidance/.prompts/part-given.md`. */
export async function renderReplyPart(
  deps: PartViewDeps,
  scope: Scope,
  agent: AgentRef,
  requestedPart: string | undefined,
  moment: AttachMoment,
  guidanceInput?: Guidance,
): Promise<string | null> {
  const guidance = (guidanceInput ?? loadGuidance(deps.files, scope)).as(agent.definition);
  const layout = await guidance.part("part-given");
  if (layout?.format !== "template") return null;

  const initialPartName = requestedPart ?? moment.reply?.part;
  const turnId = scope.turn;
  if (turnId === undefined) return layout.render({ part: initialPartName ?? "reply" }).text.trim();

  await deps.ledger.settled();
  const settings = await turnSettings(deps.files, scope, deps.log);
  const outlineName = settings.outlineWindow;
  const hoursName = settings.hoursWindow;
  const toldName = settings.toldWindow;

  const windows = deps.windows();
  const isReplyWriter = moment.reply !== undefined;
  const [outlineView, hoursView, toldView, replyView, ledger] = await Promise.all([
    windows.read(scope, outlineName).catch(() => undefined),
    windows.read(scope, hoursName).catch(() => undefined),
    windows.read(scope, toldName).catch(() => undefined),
    !isReplyWriter && requestedPart === undefined ? windows.read(scope, "reply").catch(() => undefined) : Promise.resolve(undefined),
    deps.ledger.read(scope.user, scope.chat, turnId).catch(() => null),
  ]);

  const outlineParts =
    outlineView === undefined
      ? []
      : [...outlineView.parts].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // Resolve the active/latest draft part(s) when a non-writer (such as a delegated `editor`) requests bare `reply:part`.
  let partName = initialPartName ?? "reply";
  let reviewedPartNames: string[] | null = null;
  if (!isReplyWriter && requestedPart === undefined) {
    const ledgerParts = ledger?.parts ?? [];
    const draftParts =
      replyView !== undefined && replyView.parts.length > 0
        ? [...replyView.parts].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((p) => p.name)
        : [];
    const unreleasedLedgerParts = ledgerParts.filter((p) => p.releasedAt === null).map((p) => p.part);
    const activeParts =
      unreleasedLedgerParts.length > 0
        ? unreleasedLedgerParts
        : draftParts.length > 0
          ? draftParts
          : ledgerParts.length > 0
            ? [ledgerParts.at(-1)!.part]
            : [];
    if (activeParts.length > 0) {
      reviewedPartNames = activeParts;
      partName = activeParts.length === 1 ? activeParts[0]! : activeParts.join(", ");
    }
  }

  // Choose which beats belong to this part:
  // 1. Explicit beats named by `write_reply` (`moment.reply.beats`), OR
  // 2. Explicit beats already noted for `(turn, partName)` (or the active draft part(s) for a reviewer) on the ledger, OR
  // 3. For a writer: remaining outline beats excluding beats already given to earlier parts of this turn;
  //    for a non-writer reviewer (`editor`) with no noted part beats yet: all non-`end` outline beats so the review sees the full part context.
  const explicitFromMoment = moment.reply?.beats?.map((b) => b.trim()).filter((b) => b !== "");
  const explicitFromLedger =
    reviewedPartNames !== null
      ? await (async () => {
          const union = new Set<string>();
          for (const name of reviewedPartNames) {
            for (const b of (await deps.ledger.beatsForPart(scope.user, turnId, name)) ?? []) union.add(b);
          }
          return union.size > 0 ? [...union] : null;
        })()
      : await deps.ledger.beatsForPart(scope.user, turnId, partName);
  const explicitBeats =
    explicitFromMoment !== undefined && explicitFromMoment.length > 0
      ? explicitFromMoment
      : explicitFromLedger !== null && explicitFromLedger.length > 0
        ? explicitFromLedger
        : null;

  const givenBefore = await deps.ledger.beatsGivenBefore(scope.user, turnId, partName);
  const selectedParts =
    explicitBeats !== null
      ? (() => {
          const wanted = new Set(explicitBeats);
          return outlineParts.filter((p) => wanted.has(p.name));
        })()
      : isReplyWriter
        ? outlineParts.filter((p) => p.name !== "end" && !givenBefore.has(p.name))
        : (() => {
            const remaining = outlineParts.filter((p) => p.name !== "end" && !givenBefore.has(p.name));
            return remaining.length > 0 ? remaining : outlineParts.filter((p) => p.name !== "end");
          })();

  // Record this part's beats only for reply writers (`moment.reply`) so read-only reviewers like `editor` never steal beats from later parts.
  if (isReplyWriter && moment.preview !== true && selectedParts.length > 0) {
    deps.ledger.notePartBeats(
      scope.user,
      turnId,
      partName,
      selectedParts.map((p) => p.name),
    );
  }

  // Collect known `play/...` windows from ledger spots, trials, pieces, and speech for table lookup & token counts.
  const playWindowNames = new Set<string>();
  if (ledger !== null) {
    for (const s of ledger.spots) if (s.kind === "table" && s.key !== "") playWindowNames.add(s.key.startsWith("play/") ? s.key : `play/${s.key}`);
    for (const t of ledger.trials) if (t.table && t.name !== "") playWindowNames.add(t.name.startsWith("play/") ? t.name : `play/${t.name}`);
    for (const p of ledger.pieces) if (p.window !== null && p.window.startsWith("play/")) playWindowNames.add(p.window);
    for (const s of ledger.said) if (s.window && s.to.startsWith("play/")) playWindowNames.add(s.to);
  }
  const playWindows = new Map<string, SharedWindowView>();
  const readWindow = async (name: string): Promise<SharedWindowView | undefined> => {
    const cached = playWindows.get(name);
    if (cached !== undefined) return cached;
    const loaded = await windows.read(scope, name).catch(() => undefined);
    if (loaded !== undefined && name.startsWith("play/")) playWindows.set(name, loaded);
    return loaded;
  };

  // Index cast characters for resolving person keys and names into speech voices.
  const u = deps.store.user(scope.user);
  const stageTurn = (await u.turn(turnId)) !== null ? turnId : null;
  let cachedWorldCtx: Awaited<ReturnType<typeof worldAt>> | undefined;
  const loadWorldCtx = async (): Promise<Awaited<ReturnType<typeof worldAt>>> => {
    if (cachedWorldCtx !== undefined) return cachedWorldCtx;
    try {
      cachedWorldCtx = await worldAt(deps.store, scope.user, stageTurn, null, scope.chat);
    } catch (error) {
      if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
      cachedWorldCtx = null;
    }
    return cachedWorldCtx;
  };
  const chats = (await u.chat(scope.chat)) !== null ? await chatLine(u, scope.chat) : [scope.chat];
  const allCharacters = await charactersOf(deps.store.db, scope.user, chats);
  const characterById = new Map<string, Character>(allCharacters.map((c) => [c.id, c]));
  const characterByPerson = new Map<string, Character>();
  const characterByNameLower = new Map<string, Character>();
  for (const c of allCharacters) {
    if (c.person !== null && c.person !== "") characterByPerson.set(c.person, c);
    characterByNameLower.set(c.name.trim().toLowerCase(), c);
  }

  const resolveCharacter = (raw: string): Character | null => {
    const key = normalizePersonKey(raw) ?? raw.trim().replace(/^@/, "");
    const bare = key.startsWith("character:") ? key.slice("character:".length) : key;
    return characterById.get(bare) ?? characterByPerson.get(bare) ?? characterByNameLower.get(bare.toLowerCase()) ?? null;
  };

  const peopleOrdered: Character[] = [];
  const peopleSeen = new Set<string>();
  const addPersonFromRaw = (raw: string): void => {
    const char = resolveCharacter(raw);
    if (char !== null && !peopleSeen.has(char.id)) {
      peopleSeen.add(char.id);
      peopleOrdered.push(char);
    }
  };
  const scanTextForPeople = (text: string): void => {
    for (const key of extractPeopleKeys(text)) addPersonFromRaw(key);
    for (const c of allCharacters) {
      if (peopleSeen.has(c.id) || c.name.trim() === "") continue;
      if (new RegExp(`\\b${escapeRegExp(c.name.trim())}\\b`, "i").test(text)) {
        peopleSeen.add(c.id);
        peopleOrdered.push(c);
      }
    }
  };

  const hoursByBeat = new Map<string, string>();
  if (hoursView !== undefined) {
    for (const p of hoursView.parts) {
      const txt = p.versions.at(-1)?.text.trim() ?? "";
      if (txt !== "") hoursByBeat.set(p.name, txt);
    }
  }
  const toldByBeat = new Map<string, string>();
  if (toldView !== undefined) {
    for (const p of toldView.parts) {
      const txt = p.versions.at(-1)?.text.trim() ?? "";
      if (txt !== "") toldByBeat.set(p.name, txt);
    }
  }

  const beatsOut: JsonObject[] = [];
  const allPartTables = new Set<string>();
  const understudyTableLines: { name: string; text: string }[] = [];
  const playedBeatCount = selectedParts.filter((p) => {
    const m = parseBeatFirstLine(p.versions.at(-1)?.text ?? "").mode;
    return m === "campfire" || m === "tabletop";
  }).length;

  for (const part of selectedParts) {
    const latest = part.versions.at(-1);
    const rawText = latest?.text ?? "";
    const { mark, mode, text } = splitBeatMark(rawText);
    scanTextForPeople(rawText);

    // Amendment from Author when the outline part has more than one version.
    let amended: JsonObject | undefined;
    if (part.versions.length > 1) {
      const withReason = [...part.versions].reverse().find((v) => v.reason !== undefined && v.reason.trim() !== "");
      amended = { reason: withReason?.reason?.trim() || "amended" };
    }

    // Beat's hour: full text from `turn.hoursWindow`, falling back to ledger `beatHour`.
    const hourFromWindow = hoursByBeat.get(part.name);
    const hourFromLedger =
      hourFromWindow !== undefined
        ? hourFromWindow
        : (await deps.ledger.beatHour(scope.user, scope.chat, scope.session, turnId, part.name)) ?? undefined;
    const hour = hourFromLedger !== undefined && hourFromLedger.trim() !== "" ? hourFromLedger.trim() : undefined;

    // Tables played for this beat (from ledger spots, trials, explicit `play/...` refs, or single campfire window).
    const tableNames = new Set<string>();
    const addTableName = (raw: string): void => {
      const clean = raw.trim().replace(/^window:/, "");
      if (clean === "") return;
      if (clean.startsWith("play/")) tableNames.add(clean);
      else if (playWindowNames.has(`play/${clean}`)) tableNames.add(`play/${clean}`);
      else tableNames.add(clean);
    };
    if (ledger !== null) {
      for (const s of ledger.spots) {
        if (s.kind === "table" && s.beat === part.name) addTableName(s.key);
      }
      for (const t of ledger.trials) {
        if (t.table && t.at === part.name) addTableName(t.name);
      }
    }
    for (const match of rawText.matchAll(PLAY_WINDOW_RE)) {
      if (match[1] !== undefined) addTableName(match[1]);
    }
    if (tableNames.size === 0 && (mode === "campfire" || mode === "tabletop")) {
      const exact = `play/${part.name}`;
      if (playWindowNames.has(exact) || (await readWindow(exact)) !== undefined) {
        tableNames.add(exact);
      } else {
        for (const winName of playWindowNames) {
          const slug = winName.slice("play/".length);
          if (slug !== "" && new RegExp(`\\b${escapeRegExp(slug)}\\b`, "i").test(rawText)) {
            tableNames.add(winName);
          }
        }
        if (tableNames.size === 0 && playedBeatCount === 1 && playWindowNames.size === 1) {
          for (const winName of playWindowNames) tableNames.add(winName);
        }
      }
    }

    const tables: JsonObject[] = [];
    for (const winName of tableNames) {
      allPartTables.add(winName);
      const view = await readWindow(winName);
      if (view !== undefined) {
        for (const who of [view.members.owner, ...view.members.writers, ...view.members.readers]) addPersonFromRaw(who);
        for (const line of view.conversation) {
          addPersonFromRaw(line.from);
          const speaker = resolveCharacter(line.from);
          if (speaker !== null && line.text.trim() !== "") {
            const worldCtx = await loadWorldCtx();
            if (await isUserCharacter(deps.store, scope.user, scope.chat, speaker, turnId, worldCtx)) {
              understudyTableLines.push({ name: speaker.name, text: line.text.trim() });
            }
          }
        }
      }
      const tokens = view === undefined ? undefined : windowTokens(view, settings.charsPerToken);
      tables.push({ window: winName, ...(tokens !== undefined ? { tokens } : {}) });
    }

    // Asked alone (`asked` beat mark or direct non-window speech for this beat).
    let asked: JsonObject | undefined;
    if (mode === "asked") {
      const askedNames: string[] = [];
      const addAsked = (raw: string): void => {
        const char = resolveCharacter(raw);
        const label = char !== null ? char.name : raw.replace(/^@(?:character|ensemble):/, "").trim();
        if (label !== "" && !askedNames.includes(label)) askedNames.push(label);
      };
      for (const key of extractPeopleKeys(rawText)) addAsked(key);
      if (askedNames.length === 0 && ledger !== null) {
        for (const s of ledger.said) {
          if (!s.window) {
            const norm = normalizePersonKey(s.to);
            if (norm !== null) addAsked(norm);
          }
        }
      }
      if (askedNames.length > 0) asked = { who: askedNames.join(", ") };
    }

    // Told and not played (`turn.toldWindow` part named for this beat).
    const toldSettled = toldByBeat.get(part.name);
    let told: JsonObject | undefined;
    if (toldSettled !== undefined && toldSettled !== "") {
      scanTextForPeople(toldSettled);
      told = { window: toldName, settled: toldSettled };
    }

    // Promised of its place, and not yet built (hook-ready for 4.69).
    let promised: JsonObject | undefined;
    if (ledger !== null && ledger.promises.length > 0) {
      const beatPlaces = new Set<string>();
      for (const s of ledger.spots) {
        if (s.kind === "beat" && s.key === part.name && s.spot !== "") beatPlaces.add(s.spot);
        if (s.kind === "table" && s.beat === part.name && s.spot !== "") beatPlaces.add(s.spot);
      }
      for (const match of rawText.matchAll(PLACE_REF_RE)) {
        if (match[1] !== undefined) beatPlaces.add(match[1]);
      }
      const lines: string[] = [];
      for (const p of ledger.promises) {
        if (p.delivered) continue;
        const bareRef = p.ref.replace(/^place:/, "");
        const matchesPlace =
          beatPlaces.has(p.ref) ||
          beatPlaces.has(bareRef) ||
          p.ref === part.name ||
          (beatPlaces.size === 0 && p.kind === "place");
        if (!matchesPlace) continue;
        const line = p.settled !== null && p.settled.trim() !== ""
          ? p.settled.trim()
          : `${p.name}${p.owed.length > 0 ? ` (${p.owed.join(", ")})` : ""}`;
        if (line !== "" && !lines.includes(line)) lines.push(line);
      }
      if (lines.length > 0) promised = { lines };
    }

    beatsOut.push({
      id: part.name,
      ...(mark !== undefined ? { mark } : {}),
      text,
      ...(amended !== undefined ? { amended } : {}),
      ...(hour !== undefined ? { hour } : {}),
      ...(tables.length > 0 ? { tables } : {}),
      ...(asked !== undefined ? { asked } : {}),
      ...(told !== undefined ? { told } : {}),
      ...(promised !== undefined ? { promised } : {}),
    });
  }

  // When the Author skipped writing an `outline` window (e.g. direct `write_reply` or rewrite swipe),
  // fall back to on-stage characters, characters mentioned in `told`, and characters played in ledger
  // pieces on this turn, and preserve any non-empty `told` notes so voices and settled details are kept.
  if (selectedParts.length === 0) {
    const ensembleKeys = new Set<string>();
    if (ledger !== null) {
      for (const p of ledger.pieces) {
        const key = normalizePersonKey(p.key ?? p.plays ?? "", p.definition);
        if (key !== null && key.startsWith("ensemble:")) ensembleKeys.add(key);
      }
    }
    let fallbackCtx: { stage: Awaited<ReturnType<typeof stageAt>>; worldCtx: Awaited<ReturnType<typeof worldAt>>; ensembleMembers: Character[] };
    try {
      const stage = await stageAt(deps.store, scope.user, scope.chat, stageTurn);
      const worldCtx = await worldAt(deps.store, scope.user, stageTurn, null, scope.chat);
      const ensembleMembers: Character[] = [];
      for (const key of ensembleKeys) {
        const group = await groupAt(deps.store, scope.user, scope.chat, stageTurn, key);
        if (group !== null) {
          for (const member of group.members) ensembleMembers.push(member.character);
        }
      }
      fallbackCtx = { stage, worldCtx, ensembleMembers };
      cachedWorldCtx = fallbackCtx.worldCtx;
    } catch (error) {
      if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
      cachedWorldCtx = null;
      fallbackCtx = { stage: null, worldCtx: null, ensembleMembers: [] };
    }

    const userCharIds = new Set<string>();
    for (const c of allCharacters) {
      if (await isUserCharacter(deps.store, scope.user, scope.chat, c, stageTurn, fallbackCtx.worldCtx)) userCharIds.add(c.id);
    }
    const isNonUser = (char: Character): boolean => !userCharIds.has(char.id);
    const addFallbackChar = (char: Character | null): void => {
      if (char !== null && !peopleSeen.has(char.id) && isNonUser(char)) {
        peopleSeen.add(char.id);
        peopleOrdered.push(char);
      }
    };
    const addFallbackRaw = (raw: string): void => {
      addFallbackChar(resolveCharacter(raw));
    };
    const scanFallbackText = (text: string): void => {
      for (const key of extractPeopleKeys(text)) addFallbackRaw(key);
      for (const c of allCharacters) {
        if (peopleSeen.has(c.id) || c.name.trim() === "") continue;
        if (new RegExp(`\\b${escapeRegExp(c.name.trim())}\\b`, "i").test(text)) {
          addFallbackChar(c);
        }
      }
    };

    if (fallbackCtx.stage !== null) {
      for (const who of fallbackCtx.stage.who) addFallbackRaw(who);
    }

    if (toldView !== undefined) {
      const sortedToldParts = [...toldView.parts].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const part of sortedToldParts) {
        const settled = part.versions.at(-1)?.text.trim() ?? "";
        if (settled === "") continue;
        scanFallbackText(settled);
        const hourFromWindow = hoursByBeat.get(part.name);
        const hour = hourFromWindow !== undefined && hourFromWindow !== "" ? hourFromWindow : undefined;
        beatsOut.push({
          id: part.name,
          text: "",
          ...(hour !== undefined ? { hour } : {}),
          told: { window: toldName, settled },
        });
      }
      const convoLines: string[] = [];
      for (const line of toldView.conversation) {
        addFallbackRaw(line.from);
        const txt = line.text.trim();
        if (txt !== "") {
          scanFallbackText(txt);
          convoLines.push(txt);
        }
      }
      if (beatsOut.length === 0 && convoLines.length > 0) {
        beatsOut.push({
          id: toldName,
          text: "",
          told: { window: toldName, settled: convoLines.join("\n") },
        });
      }
    }

    if (ledger !== null) {
      for (const p of ledger.pieces) {
        const key = normalizePersonKey(p.key ?? p.plays ?? "", p.definition);
        if (key !== null && key.startsWith("character:")) addFallbackRaw(key);
        else if (p.definition === "character" && p.plays !== null) addFallbackRaw(p.plays);
      }
    }
    for (const member of fallbackCtx.ensembleMembers) addFallbackChar(member);
  }

  // How each person who speaks or acts in the part speaks, whole, once per person.
  const peopleOut: JsonObject[] = [];
  for (const c of peopleOrdered) {
    const voice = await voiceOf(deps.store, scope.user, scope.chat, c.id);
    if (voice !== null) peopleOut.push({ name: c.name, voice });
  }

  // Understudy play for the player's character in this part (`4.73 (c)`):
  // checks explicit ledger mark first, then lines spoken by the understudy at this part's tables, then turn ledger understudy speech.
  let playedForRaw = await deps.ledger.playedForUser(scope.user, turnId, partName);
  let understudyName = "";
  if (playedForRaw === null) {
    if (understudyTableLines.length > 0) {
      understudyName = understudyTableLines[0]!.name;
      const joined = [...new Set(understudyTableLines.map((l) => l.text))].join(" / ");
      playedForRaw = joined.length > 400 ? `${joined.slice(0, 399).trimEnd()}…` : joined;
    } else {
      const fromLedger = await deps.ledger.understudyPlayForTurn(scope.user, turnId, allPartTables.size > 0 ? allPartTables : undefined);
      if (fromLedger !== null) {
        understudyName = fromLedger.name;
        playedForRaw = fromLedger.what;
      }
    }
    if (playedForRaw !== null && moment.preview !== true) {
      await deps.ledger.setUserCharacterPlay(scope.user, turnId, partName, playedForRaw);
    }
  }
  let playedFor: JsonObject | undefined;
  if (playedForRaw !== null) {
    let name = understudyName;
    if (name === "") {
      const resolved = resolveCharacter(playedForRaw);
      name = resolved?.name ?? "";
    }
    if (name === "" && allCharacters.length > 0) {
      const worldCtx = await loadWorldCtx();
      for (const c of allCharacters) {
        if (await isUserCharacter(deps.store, scope.user, scope.chat, c, turnId, worldCtx)) {
          name = c.name;
          break;
        }
      }
    }
    if (name === "") {
      try {
        const state = (await u.turn(turnId)) !== null ? (await u.stateAt(turnId)).state : (await u.headState(scope.chat)).state;
        const doc = deps.store.env.worlds(state.world.revision);
        const povId = doc?.pov ?? null;
        const povName = povId !== null ? state.world.entities[povId]?.name : undefined;
        name = typeof povName === "string" && povName.trim() !== "" ? povName.trim() : playedForRaw;
      } catch (error) {
        if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
        name = playedForRaw;
      }
    }
    const noticesPart = await guidance.part("notices").catch(() => undefined);
    const label = noticesPart?.format === "lines" ? noticesPart.line("played_for", { name }) : undefined;
    playedFor = { name, what: playedForRaw, ...(label !== undefined ? { mark: label } : {}) };
  }

  const fields: Fields = {
    part: partName,
    ...(beatsOut.length > 0 ? { beats: beatsOut } : {}),
    ...(peopleOut.length > 0 ? { people: peopleOut } : {}),
    ...(playedFor !== undefined ? { played_for: playedFor } : {}),
  };
  return layout.render(fields).text.trim();
}
