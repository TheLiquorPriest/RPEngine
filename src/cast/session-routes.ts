// A character's session on its sheet (plan 3.2.2 §2.1.7, "Their session"): the standing session that plays it (its own,
// `character:<id>`, or its group's ensemble, `ensemble:<key>`), where it stands, its window against its model's, what waits for
// it, its last work, and its settings, as the harness's view of the chat's standing sessions has them (`SessionsApi.standing`); and
// the profile it runs on, written at the chat's level as the Settings page writes a setting (`standing.<key>.profile`). The rest of its
// settings are the sheet's (`sheet-routes.ts`) and the casting's, each written through its own route. A write here is his own change
// of no turn: a config file's key, which no swipe touches. The words of every refusal are lines of `.prompts/cast-answers.md`.

import type { DefinitionView, StandingView } from "../shared/host-contracts";
import { type Infer, route, type SettingsService, shape } from "../app";
import { castingInForce, findCharacter, sheetSettings } from "./record";
import { type CastRoutesDeps, editTarget, formWords, inWords, readingAt, Refused } from "./routes";
import { offscreenMode } from "./shapes";
import { sessionOf } from "./ensemble";
import { sessionKeyOf } from "./views";

export const CHARACTER_SESSION_PATH = "/api/v1/chats/:chat/cast/:character/session";
export const CHARACTER_SESSION_PROFILE_PATH = "/api/v1/chats/:chat/cast/:character/session/profile";

/** What the session's routes read beside the cast's: the chat's standing sessions and agent definitions as the harness has them, and the settings as the Settings page reads and writes them. */
export interface SessionRoutesDeps extends CastRoutesDeps {
  /** The chat's standing sessions, each as the harness views it (B3.10). */
  standing(user: string, chat: string): Promise<readonly StandingView[]>;
  /** The agent definitions in force for the chat: a session's tier and lane are its definition's. */
  definitions(user: string, chat: string): Promise<readonly Pick<DefinitionView, "name" | "tier" | "lane">[]>;
  /** The Settings page's own reading and writing of settings, asked when a route answers. */
  configs(): Pick<SettingsService, "read" | "write">;
}

const T = shape.text();
const N = shape.number();
const field = shape.field;
const nullable = shape.nullable;

const SESSION_STATES = ["idle", "working", "waiting", "listening", "paused", "resting", "not opened"] as const;
type SessionState = (typeof SESSION_STATES)[number];

const sessionState = shape.named(
  "CastSessionState",
  "Where a character's session stands: open with nothing to do (idle), at work (working), waiting on an answer it asked for (waiting), listening in a window (listening), paused by the owner (paused), its character parked so that it is not woken (resting), or not opened yet: it opens at the first words said to it (not opened).",
  shape.oneOf(...SESSION_STATES),
);
const stretchStatus = shape.named("StretchStatus", "How a stretch of a standing session ended, or that it is still at work.", shape.oneOf("working", "done", "asked", "limit", "stopped", "failed", "cut"));

export const castSessionReply = shape.named(
  "CastSession",
  "A character's session as its sheet shows it: the session that plays it and its definition's tier and lane, where it stands, its window against its model's (null: it has not run), what waits for it, its last stretch (null: none yet), its settings (the profile it runs on in this chat, null for the chat's; trust for `line` and off-screen play from its sheet; its group and parking from its casting), and the profiles it may run on, by name.",
  shape.object({
    key: field(T, "The session that plays it: `character:<id>`, or `ensemble:<key>` for a supporting character of a group."),
    definition: field(T, "The agent definition the session is of."),
    tier: field(nullable(T), "Its definition's tier; null where its header names none."),
    lane: field(nullable(T), "Its definition's lane; null where its header names none."),
    state: sessionState,
    window: field(nullable(shape.object({ tokens: N, of: field(nullable(N), "Its model's window; null where it is not known.") })), "The tokens of its own work at its last stretch's last request."),
    inbox: field(shape.object({ words: N, payloads: N }), "Words said to it that no stretch has taken yet, and payloads among what waits."),
    last: field(
      nullable(shape.object({ stretch: T, turn: T, job: nullable(T), status: stretchStatus, began: N, ended: nullable(N), calls: N, tokensIn: N, tokensOut: N, text: field(T, "Its last words at that stretch."), error: field(nullable(T), "Where it failed, its cause, whole, as its record keeps it; null where it did not fail.") })),
      "Its newest stretch on the chat's line that has ended.",
    ),
    settings: shape.object({ profile: nullable(T), line: shape.yesNo(), offscreen: nullable(offscreenMode), group: nullable(T), parked: shape.yesNo() }),
    profiles: field(shape.list(T), "Every profile the settings hold, by name."),
  }),
);
export type CastSessionShown = Infer<typeof castSessionReply>;

const profileBody = shape.named(
  "CastSessionProfileAsk",
  "The profile a character's session runs on in this chat, by name; null: none of its own here, so it runs on the chat's.",
  shape.object({ profile: nullable(shape.text({ blank: false })) }),
);
export type CastSessionProfileAsk = Infer<typeof profileBody>;

/** The setting that names the profile a standing session runs on, by its key. */
export function sessionProfileKey(key: string): string {
  return `standing.${key}.profile`;
}

/** Where the session stands, from the harness's view of it: his pause and a parked character kept apart, a session at work shown at work. */
function stateOf(view: StandingView | undefined, parked: boolean): SessionState {
  if (view?.state === "paused") return "paused";
  if (view !== undefined && view.state !== "idle") return view.state;
  if (parked) return "resting";
  return view === undefined ? "not opened" : "idle";
}

/** What the session's routes do, as functions: each does what its route does, in the cast's own words of refusal. */
export function sessionOps(deps: SessionRoutesDeps) {
  const session = (user: string, chat: string, who: string): Promise<CastSessionShown> =>
    inWords(deps, user, chat, async (): Promise<CastSessionShown> => {
      const r = await deps.store.afar(() => readingAt(deps.store, user, chat, null));
      const character = findCharacter(deps.store.db, user, r.chats, who);
      if (character === null) throw new Refused(404, "no_character", { who });
      const casting = castingInForce(r.record, character);
      const sheet = sheetSettings(deps.store.db, user, r.chats, character.id);
      const { key, definition: plays } = sessionKeyOf(character, casting);
      const [views, definitions, settings] = await Promise.all([deps.standing(user, chat), deps.definitions(user, chat), deps.configs().read(user, chat)]);
      const view = views.find((v) => v.key === key);
      const definition = view?.definition ?? plays;
      const def = definitions.find((d) => d.name === definition);
      const profile = settings.settings.find((s) => s.key === sessionProfileKey(key))?.value;
      const profiles = [...new Set(settings.settings.flatMap((s) => (s.setFor?.kind === "profile" && s.setFor.names?.[0] !== undefined ? [s.setFor.names[0]] : [])))];
      const last = view?.last;
      return {
        key,
        definition,
        tier: def?.tier ?? null,
        lane: def?.lane ?? null,
        state: stateOf(view, casting?.parked === true && sessionOf(character, casting)?.definition === "character"),
        window: view?.window ?? null,
        inbox: view?.waiting ?? { words: 0, payloads: 0 },
        last:
          last === undefined
            ? null
            : { stretch: last.stretch, turn: last.turn, job: last.job ?? null, status: last.status, began: last.began, ended: last.ended ?? null, calls: last.usage.calls, tokensIn: last.usage.input, tokensOut: last.usage.output, text: last.words, error: last.error ?? null },
        settings: { profile: typeof profile === "string" ? profile : null, line: sheet.line, offscreen: sheet.offscreen, group: casting?.group ?? null, parked: casting?.parked === true },
        profiles,
      };
    });
  return {
    session,
    /**
     * Sets the profile the character's session runs on in the chat, at the chat's level; null takes the chat's key away, and where
     * your global file still names one for the session, sets `~` at the chat's level, so that it runs on the chat's profile here.
     */
    setProfile: (user: string, chat: string, who: string, body: CastSessionProfileAsk) =>
      inWords(deps, user, chat, async (): Promise<CastSessionShown> => {
        const r = await deps.store.afar(() => readingAt(deps.store, user, chat, null));
        const character = editTarget(r, who);
        const key = sessionProfileKey(sessionKeyOf(character, castingInForce(r.record, character)).key);
        const configs = deps.configs();
        const written = await configs.write(user, { level: "chat", chat, key, value: body.profile });
        if (body.profile === null && (written.settings.find((s) => s.key === key)?.value ?? null) !== null) await configs.write(user, { level: "chat", chat, key, none: true });
        return await session(user, chat, character.id);
      }),
  };
}

export function sessionRoutes(deps: SessionRoutesDeps) {
  const ops = sessionOps(deps);
  const refusal = formWords(deps);
  return [
    route({
      method: "GET",
      path: CHARACTER_SESSION_PATH,
      access: "page",
      group: "cast",
      does: "A character's session as its sheet shows it: the standing session that plays it (its own, or its group's ensemble), where it stands, its window, what waits for it, its last stretch, its settings and the profiles it may run on.",
      reply: castSessionReply,
      refusal,
      handle: ({ user, params }) => ops.session(user, params.chat, params.character),
    }),
    route({
      method: "PUT",
      path: CHARACTER_SESSION_PROFILE_PATH,
      access: "page",
      group: "cast",
      does: "Sets the profile a character's session runs on in this chat (`standing.<key>.profile` at the chat's level), or with null none of its own here, so that it runs on the chat's; written as the Settings page writes a setting, outside turns. Answers the session as it then stands.",
      body: profileBody,
      reply: castSessionReply,
      refusal,
      handle: ({ user, params, body }) => ops.setProfile(user, params.chat, params.character, body),
    }),
  ] as const;
}
