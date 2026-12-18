// The per-beat cast view (`cast:beat(<beat>)` / `cast:beat`, patch 4.01 task 4.72 (c);
// `4.01-means.md` section 5.11): laid out exclusively by `guidance/.prompts/cast-beat.md`.
// Reads the beat's part from the turn's outline window (`turn.outlineWindow`, default `outline`),
// resolves every person key (`@character:<id|name>`, `@ensemble:<group>`) named in that beat and
// nobody else, and renders for each cast person their mind (`cast:self(mind)`), how they regard
// the others in that beat (`relationships:present`), what they carry toward them (`carried`), and
// what lately reached them (`perceived-since`). Keys naming people with no cast record of their
// own are listed under `uncast`. Never given to an agent that plays a person.

import type { FilesPort, JsonObject, Log } from "rp-harness/contracts";
import type { AgentRef, AttachMoment, Scope } from "../app/host-contracts";
import type { SharedWindowView } from "../shared/host-contracts";
import { type Guidance, loadGuidance } from "../app/guidance";
import { castViews, type CastViewName, type MemorySearch, type SourceReader } from "../cast";
import { groupsOn } from "../cast/ensemble";
import { castAt } from "../cast/path";
import { baseOf, castingInForce, CastRecord, type Character, charactersOf, chatLine, findCharacter, groupKey } from "../cast/record";
import { textOf } from "../iface/texts";
import type { Store } from "../store";
import { extractPeopleKeys } from "./ledger";
import { turnSettings } from "./settings";
import { scenesAcross } from "./stage";
import { castLayouts, tokenCount } from "./turns";

/** Bare view name for the current beat (`cast:beat`). */
export const CAST_BEAT_VIEW = "cast:beat";

/** Matches `cast:beat(<beat>)`. */
const CAST_BEAT_RE = /^cast:beat\(([^)]+)\)$/;

/** Matches explicit `@uncast:<name>` keys if written in a beat part alongside `@character:` / `@ensemble:`. */
const UNCAST_KEY_RE = /@uncast:([A-Za-z0-9_-]+(?:[:.][A-Za-z0-9_-]+)*)/g;

/** The four sub-views combined for each person in a beat. */
const BEAT_SUBVIEWS: readonly CastViewName[] = ["mind", "relationships:present", "carried", "perceived-since"];

/** Parses `cast:beat` or `cast:beat(<beat>)`; returns `{ beat }` (undefined means inferred from moment) or null. */
export function parseCastBeatView(ref: string): { beat?: string } | null {
  const trimmed = ref.trim();
  if (trimmed === CAST_BEAT_VIEW) return {};
  const match = CAST_BEAT_RE.exec(trimmed);
  if (match === null) return null;
  const beat = (match[1] ?? "").trim();
  return beat === "" ? {} : { beat };
}

export interface BeatViewDeps {
  store: Store;
  files: FilesPort;
  sources: SourceReader;
  search?: MemorySearch;
  windows(): { read(scope: import("rp-harness/contracts").Scope, name: string): Promise<SharedWindowView | undefined> };
  log: Log;
}

/** Whether a cast character holds any record of their own (a casting, any cast item on the path, or any base part). */
async function hasOwnRecord(store: Store, user: string, chat: string, record: CastRecord, character: Character): Promise<boolean> {
  if (castingInForce(record, character) !== null) return true;
  for (const item of record.items.values()) {
    if (item.character === character.id && !item.dropped) return true;
  }
  return (await baseOf(store.db, user, character.id, chat)).size > 0;
}

/** Escapes special regex characters for matching a beat name in a helper's task/message. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Renders `cast:beat(<beat>)` or `cast:beat` using `guidance/.prompts/cast-beat.md`. */
export async function renderCastBeat(
  deps: BeatViewDeps,
  scope: Scope,
  agent: AgentRef,
  requestedBeat: string | undefined,
  moment: AttachMoment,
  guidanceInput?: Guidance,
): Promise<string | null> {
  // Omniscient side view (Story's helper): never handed to an agent that plays a person.
  if (agent.plays !== undefined) return null;

  const guidance = guidanceInput ?? loadGuidance(deps.files, scope);
  const layout = await guidance.part("cast-beat");
  if (layout?.format !== "template") return null;

  const settings = await turnSettings(deps.files, scope, deps.log);
  const outlineView = await deps.windows().read(scope, settings.outlineWindow).catch(() => undefined);

  let beatName = requestedBeat?.trim();
  if ((beatName === undefined || beatName === "") && outlineView !== undefined) {
    const contextText = `${moment.task ?? ""} ${moment.message ?? ""}`;
    for (const part of outlineView.parts) {
      if (part.name === "end") continue;
      if (new RegExp(`\\b${escapeRegExp(part.name)}\\b`, "i").test(contextText)) {
        beatName = part.name;
        break;
      }
    }
  }
  const beatLabel = beatName ?? "";
  const part =
    outlineView === undefined || beatLabel === ""
      ? undefined
      : (outlineView.parts.find((p) => p.name === beatLabel) ?? outlineView.parts.find((p) => p.name.toLowerCase() === beatLabel.toLowerCase()));
  const text = part?.versions.at(-1)?.text ?? "";

  const user = deps.store.user(scope.user);
  const turn = scope.turn ?? null;
  const hasChat = (await user.chat(scope.chat)) !== null;
  const chats = hasChat ? await chatLine(user, scope.chat) : [scope.chat];
  const record = hasChat ? await CastRecord.read(deps.store, scope.user, await castAt(user, scope.chat, turn), agent.job ?? null) : null;
  const allChars = hasChat ? await charactersOf(deps.store.db, scope.user, chats) : [];
  const groups = record !== null ? groupsOn(record, allChars) : new Map();

  const resolved = new Map<string, Character>();
  const uncast: string[] = [];
  const addUncast = (name: string): void => {
    const clean = name.trim();
    if (clean !== "" && !uncast.includes(clean)) uncast.push(clean);
  };

  for (const key of extractPeopleKeys(text)) {
    const bare = key.replace(/^@/, "");
    if (bare.startsWith("character:")) {
      const target = bare.slice("character:".length);
      const found = hasChat ? await findCharacter(deps.store.db, scope.user, chats, target) : null;
      if (found === null) {
        addUncast(target);
      } else if (record !== null && (await hasOwnRecord(deps.store, scope.user, scope.chat, record, found))) {
        if (!resolved.has(found.id)) resolved.set(found.id, found);
      } else {
        addUncast(found.name);
      }
    } else if (bare.startsWith("ensemble:")) {
      const target = bare.slice("ensemble:".length);
      const group = groups.get(groupKey(target));
      if (group === undefined || group.members.length === 0) {
        addUncast(target);
      } else {
        for (const member of group.members) {
          if (record !== null && (await hasOwnRecord(deps.store, scope.user, scope.chat, record, member.character))) {
            if (!resolved.has(member.character.id)) resolved.set(member.character.id, member.character);
          } else {
            addUncast(member.character.name);
          }
        }
      }
    }
  }
  for (const match of text.matchAll(UNCAST_KEY_RE)) {
    if (match[1] !== undefined) addUncast(match[1]);
  }

  const peopleList = [...resolved.values()];
  if (peopleList.length === 0) {
    return layout
      .render({
        beat: beatLabel,
        none: true,
        ...(uncast.length > 0 ? { uncast: textOf(uncast) } : {}),
      })
      .text.trim();
  }

  const subLayouts = await castLayouts(guidance, BEAT_SUBVIEWS);
  const presentInBeat = peopleList.map((c) => c.name);
  const count = tokenCount(settings.charsPerToken);
  const peopleFields: JsonObject[] = [];

  for (const character of peopleList) {
    const views = await castViews(BEAT_SUBVIEWS, {
      store: deps.store,
      user: scope.user,
      chat: scope.chat,
      turn,
      job: agent.job ?? null,
      character: character.id,
      present: presentInBeat,
      sources: deps.sources,
      ...(deps.search !== undefined ? { search: deps.search } : {}),
      layouts: subLayouts,
      settings: settings.cast,
      tokens: count,
      scenes: (turns) => scenesAcross(deps.store, scope.user, scope.chat, turn, turns),
    });
    const byName = new Map(views.map((v) => [v.name, v.text.trim()]));
    const casting = record === null ? null : castingInForce(record, character);
    peopleFields.push({
      name: character.name,
      ...(casting !== null ? { as: casting.as } : {}),
      mind: byName.get("mind") ?? "",
      relationships: byName.get("relationships:present") ?? "",
      carried: byName.get("carried") ?? "",
      perceived: byName.get("perceived-since") ?? "",
    });
  }

  return layout
    .render({
      beat: beatLabel,
      people: peopleFields,
      ...(uncast.length > 0 ? { uncast: textOf(uncast) } : {}),
    })
    .text.trim();
}
