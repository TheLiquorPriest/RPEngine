// The session panel of a character's sheet, read from its view as drawn and from its reads, the routes standing in as their plan shapes
// them: who plays the character and where its session stands, its window against its model's, what waits for it, its last work; each
// setting written through the route that keeps it (the profile through the session's, trust and off-screen play through the sheet's,
// group and parking through the casting, sent with the casting as it stands), and everything read again after.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import { NO_SESSION, readSession, type SessionShown, SessionView, type SessionWrite } from "../../src/ui/pages/cast-session";
import type { SessionReply } from "../../src/ui/pages/cast-routes";
import { SettingName } from "../../src/ui/pages/settings/names";
import type { CastRole } from "../../src/shared/api";
import { askingClient, settle } from "./asking";
import { banners, elements, press, textOf, expand } from "./vnodes";

const CHAT = "chat-ferry";

const SESSION: SessionReply = {
  key: "character:char-odile",
  definition: "character",
  tier: "principal",
  lane: "cast",
  state: "idle",
  window: { tokens: 12400, of: 200000 },
  inbox: { words: 2, payloads: 1 },
  last: { stretch: "st-4", turn: "turn-9", job: null, status: "done", began: Date.UTC(2026, 3, 1, 9, 0), ended: Date.UTC(2026, 3, 1, 9, 2), calls: 3, tokensIn: 14000, tokensOut: 820, text: "She keeps the pole across her knees and says nothing.", error: null },
  settings: { profile: null, line: false, offscreen: null, group: null, parked: false },
  profiles: ["deep", "quick"],
};

function view(shown: Partial<SessionShown>, casting: CastRole = "principal") {
  const wrote: (SessionWrite | ["group", string])[] = [];
  const stand = new Map<unknown, (props: Record<string, unknown>) => unknown>([[SettingName, (p) => String(p.settingKey)]]);
  const tree = expand(h(SessionView, { shown: { ...NO_SESSION, ...shown }, casting, onWrite: (w) => wrote.push(w), onGroup: (g) => wrote.push(["group", g]) }), stand);
  return { tree, text: textOf(tree), wrote };
}

const changeOf = (tree: unknown, label: string, event: unknown): void => {
  const field = elements(tree).find((e) => (e.type === "label" && textOf(e.props.children).includes(label)));
  const control = elements(field?.props.children).find((e) => e.type === "select" || e.type === "input");
  (control?.props.onChange as (e: unknown) => void)(event);
};

describe("the session panel", () => {
  test("says who plays the character and where its session stands, its window against its model's, what waits for it and its last work, its last words behind a press", () => {
    const { tree, text } = view({ session: SESSION, lineOn: true, offscreen: { "offscreen.principals.together": "played", "offscreen.principals.alone": "told" } });
    expect(text).toContain("Its own session plays it: character:char-odile.");
    expect(text).toContain("idle: open, and nothing for it to do now");
    expect(text).toContain("definition character · tier principal · lane cast");
    expect(text).toContain("Its window holds 12,400 of the 200,000 tokens its model takes (6%).");
    expect(text).toContain("Waiting for it: 2 things said to it and 1 payload.");
    expect(text).toContain("Its last work: turn turn-9, ");
    expect(text).toContain("done; 3 calls, 14,000 tokens in and 820 out.");
    const last = elements(tree).find((e) => e.type === "details");
    expect(textOf(last?.props.children)).toContain("She keeps the pole across her knees and says nothing.");
    expect(text).toContain("cast.line is on in this chat, so its trust counts.");
    expect(text).toContain("As its casting: offscreen.principals.together played, offscreen.principals.alone told.");
  });

  test("its last work that failed says so and gives the cause whole, as the harness recorded it; work that did not fail shows no cause", () => {
    const cause = "the model call failed after 3 tries: 503 Service Unavailable (upstream overloaded)";
    const failed = view({ session: { ...SESSION, last: { ...SESSION.last!, status: "failed", error: cause } } });
    expect(failed.text).toContain("failed; 3 calls");
    expect(banners(failed.tree)).toEqual([{ title: "That work failed. Its cause, as it was recorded:", text: `That work failed. Its cause, as it was recorded:${cause}` }]);
    expect(banners(view({ session: SESSION }).tree)).toEqual([]);
  });

  test("a supporting character is played by its group's ensemble; a parked principal rests; an extra has no session, and only its off-screen play to set", () => {
    const ensemble = view({ session: { ...SESSION, key: "ensemble:the-mill", settings: { ...SESSION.settings, group: "The Mill" } } }, "supporting");
    expect(ensemble.text).toContain("Its group's ensemble plays it, with the others of the group The Mill: ensemble:the-mill.");
    expect(elements(ensemble.tree).some((e) => e.props["data-parked"] !== undefined)).toBe(false);
    const stale = view({ session: { ...SESSION, key: "ensemble:the-mill", settings: { ...SESSION.settings, group: "The Mill", parked: true } } }, "supporting");
    changeOf(stale.tree, "Clear the old parking mark", { currentTarget: { checked: false } });
    expect(stale.wrote).toEqual([{ what: "parked", parked: false }]);
    const parked = view({ session: { ...SESSION, state: "resting", settings: { ...SESSION.settings, parked: true } } });
    expect(parked.text).toContain("resting: the character is parked, so it is not woken");
    const extra = view({ session: { ...SESSION, state: "not opened", window: null, last: null, inbox: { words: 0, payloads: 0 } }, offscreen: { "offscreen.extras": "off", "offscreen.on": false } }, "extra");
    expect(elements(extra.tree).some((e) => e.props["data-parked"] !== undefined)).toBe(false);
    expect(extra.text).toContain("An extra has no session of its own");
    expect(extra.text).toContain("No window yet: it has not run.");
    expect(extra.text).toContain("Nothing waits for it.");
    expect(extra.text).toContain("It has done no work yet.");
    expect(extra.text).toContain("offscreen.extras off. Off-screen play is switched off for this chat.");
    expect(extra.text).not.toContain("The profile it runs on");
    expect(extra.text).not.toContain("Trusted to answer as the reply");
  });

  test("each setting is his press: the profile (or the chat's), trust, off-screen play (or as its casting), the group typed then set or cleared, parking", () => {
    const { tree, wrote } = view({ session: SESSION, group: "The Ferry" });
    changeOf(tree, "The profile it runs on", { currentTarget: { value: "deep" } });
    changeOf(tree, "The profile it runs on", { currentTarget: { value: "" } });
    changeOf(tree, "Trusted to answer as the reply", { currentTarget: { checked: true } });
    changeOf(tree, "How it is played off-screen", { currentTarget: { value: "told" } });
    changeOf(tree, "How it is played off-screen", { currentTarget: { value: "" } });
    press(tree, "Set its group");
    changeOf(tree, "Parked", { currentTarget: { checked: true } });
    expect(wrote).toEqual([
      { what: "profile", profile: "deep" },
      { what: "profile", profile: null },
      { what: "line", line: true },
      { what: "offscreen", offscreen: "told" },
      { what: "offscreen", offscreen: null },
      { what: "group", group: "The Ferry" },
      { what: "parked", parked: true },
    ]);
    const cleared = view({ session: { ...SESSION, settings: { ...SESSION.settings, group: "The Ferry" } }, group: "" });
    press(cleared.tree, "Clear its group");
    expect(cleared.wrote).toEqual([{ what: "group", group: null }]);
    // With no group to clear, the press offers to set one, and waits for a name.
    const grouped = (tree: Parameters<typeof press>[0]): string[] => elements(tree).filter((e) => e.type === "button").map((e) => textOf(e.props.children)).filter((t) => t.endsWith("its group"));
    expect(grouped(view({ session: SESSION, group: "" }).tree)).toEqual(["Set its group"]);
    expect(view({ session: SESSION, lineOn: false }).text).toContain("cast.line is off in this chat: its trust counts once you switch it on.");
    expect(banners(view({ session: SESSION, writeProblem: "A turn of this chat is running." }).tree)).toEqual([{ title: "Not done", text: "Not doneA turn of this chat is running." }]);
  });

  test("it reads the session and the settings beside it; each write goes through its route and reads again; a refusal is kept; what comes after stop() is let go", async () => {
    const { client, asked } = askingClient();
    const shown: SessionShown[] = [];
    const reader = readSession(client, CHAT, "char-odile", { as: "principal", pinned: true }, (s) => shown.push(s));
    expect(asked.map((a) => [a.key, a.query])).toEqual([
      ["GET /api/v1/chats/:chat/cast/:character/session", undefined],
      ["GET /api/v1/settings/values", { under: "cast.line", chat: CHAT }],
      ["GET /api/v1/settings/values", { under: "offscreen.", chat: CHAT }],
    ]);
    asked[0]?.answer(SESSION);
    asked[1]?.answer({ values: { "cast.line": true }, facts: [] });
    asked[2]?.answer({ values: { "offscreen.on": true }, facts: [] });
    await settle();
    expect(shown.at(-1)).toMatchObject({ session: SESSION, lineOn: true, offscreen: { "offscreen.on": true } });

    const wrote = async (write: SessionWrite): Promise<{ key: string; body: unknown; then: string[] }> => {
      const before = asked.length;
      reader.write(write);
      const sent = asked[before];
      sent?.answer({ changed: true, character: null, notes: ["Told to the Author in the next briefing."] });
      await settle();
      return { key: sent?.key ?? "", body: sent?.body, then: asked.slice(before + 1).map((a) => a.key) };
    };
    const again = ["GET /api/v1/chats/:chat/cast/:character/session", "GET /api/v1/settings/values", "GET /api/v1/settings/values"];
    expect(await wrote({ what: "profile", profile: "deep" })).toEqual({ key: "PUT /api/v1/chats/:chat/cast/:character/session/profile", body: { profile: "deep" }, then: again });
    expect(await wrote({ what: "line", line: true })).toEqual({ key: "PUT /api/v1/chats/:chat/cast/:character/settings", body: { line: true }, then: again });
    expect(await wrote({ what: "offscreen", offscreen: null })).toEqual({ key: "PUT /api/v1/chats/:chat/cast/:character/settings", body: { offscreen: null }, then: again });
    // A group or parking is sent with the casting as it stands, its pin kept.
    reader.typeGroup("The Ferry");
    expect(await wrote({ what: "group", group: "The Ferry" })).toEqual({ key: "POST /api/v1/chats/:chat/cast/:character/casting", body: { as: "principal", pin: true, group: "The Ferry" }, then: again });
    expect(shown.at(-1)).toMatchObject({ writing: null, wrote: { what: "group", notes: ["Told to the Author in the next briefing."] }, group: null });
    expect(await wrote({ what: "parked", parked: true })).toEqual({ key: "POST /api/v1/chats/:chat/cast/:character/casting", body: { as: "principal", pin: true, parked: true }, then: again });

    const before = asked.length;
    reader.write({ what: "line", line: false });
    asked[before]?.fail(new Error("Odile is not in this chat's cast."));
    await settle();
    expect(shown.at(-1)).toMatchObject({ writing: null, writeProblem: "Odile is not in this chat's cast." });
    expect(asked.length).toBe(before + 1);

    reader.refresh();
    const count = shown.length;
    reader.stop();
    asked.at(-3)?.answer(SESSION);
    await settle();
    expect(shown.length).toBe(count);
  });

  test("an unpinned character's group and parking go alone, naming no casting, so nothing else of its casting is written", () => {
    const { client, asked } = askingClient();
    const reader = readSession(client, CHAT, "char-wren", { as: "supporting", pinned: false }, () => undefined);
    reader.write({ what: "group", group: "The Mill" });
    expect(asked.at(-1)).toMatchObject({ key: "POST /api/v1/chats/:chat/cast/:character/casting", body: { as: null, pin: false, group: "The Mill" } });
  });
});
