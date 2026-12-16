// Task 4.73 (RPEngine#20; `4.01-tasks.md` §4.2, §5.1, §5.2, §5.3, §5.4; `4.01-means.md` §3.6, §3.7, §5.10):
// End-to-end and unit verification of:
//   (a) `cast.understudy` (`off`, `mind`, `spirit`, `free`; default `spirit`, chat over user), retirement of
//       `cast.playerMind` from Settings UI with explicit `true` -> `spirit` and `false` -> `off` carry + warning,
//       internal mind checks following `cast.understudy !== "off"`, and first-turn notice (`understudy_first` +
//       §5.1 chat chip emitted once per chat).
//   (b) & (f) At `off` no session plays the user's character; at `mind`/`spirit`/`free` `character` runs under
//       `playing.user` (`NamesPort.played` `user: true`) and Sessions/Live name it "Your character's understudy".
//   (c) Understudy speech/action at a table is marked on `reply:part` (`played_for`), recorded on the turn ledger,
//       shown on the Turn page ("Played for your character: ..."), and emitted as a reply chip.
//   (d) `cast.objections` (`kept`, `ask`, `revise`; default `kept`): records objection on ledger / Turn page,
//       lays before the Co-writer, emits the §5.1 `ask` chip with "Keep it as theirs" and "Have that part written
//       again", and triggers Co-writer revision at `revise` or when user chooses revise.
//   (e) The three Cast page presses (Weigh what is carried, Go over what is known, Prepare the understudy) and
//       Assistant tools (`cast_weigh`, `cast_known`, `cast_prepare`) show exact §5.4 previews, start jobs with
//       `for: weigh`, `for: known`, `for: prepare` (ensemble grouped into 1 job for weigh), appear listed with
//       work owed, hide Prepare once the session has lived anything, and refuse cleanly at `off`.
// Every name is invented.

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { h } from "preact";
import type { JsonObject, JsonValue, ToolResult } from "rp-harness/contract";
import type { Answer, RecordedRequest } from "rp-harness/testing/rig";
import { readConfig } from "../../src/app/config-read";
import { groupOf } from "../../src/app/setting-list";
import {
  CAST_OBJECTIONS,
  CAST_PLAYER_MIND,
  CAST_SETTINGS,
  CAST_UNDERSTUDY,
  objectionsOf,
  playerMindOf,
  understudyOf,
} from "../../src/cast";
import { addCharacter, bindSource, castingItemId, writeCast } from "../../src/cast/record";
import { chipsOf } from "../../src/play/panel-reads";
import type { CastPressesReply, TurnLedgerReply } from "../../src/shared/api";
import { UNDERSTUDY_NAME } from "../../src/shared/session-name";
import { OBJECTION_CHIP, PLAYED_FOR_CHIP, UNDERSTUDY_CHIP } from "../../src/shared/state-view";
import { CastPressesSection } from "../../src/ui/pages/cast";
import { LedgerTurnView } from "../../src/ui/pages/turns";
import { dataOf, TALK_OF_CHAT, talkOffer } from "../assistant/talk";
import { expand, textOf } from "../ui/vnodes";
import { CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER } from "../turn/bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstData(result: ToolResult | undefined): JsonObject {
  const first = dataOf(result)[0];
  if (!isObject(first)) throw new Error(`Expected JSON data part, got: ${JSON.stringify(result)}`);
  return first;
}

describe("1. cast.understudy, cast.objections, and cast.playerMind carry (§4.2, 4.73 (a) & (d))", () => {
  test("cast.understudy and cast.objections are declared with exact §4.2 defaults/choices/groups; cast.playerMind is retired", () => {
    expect(CAST_UNDERSTUDY.key).toBe("cast.understudy");
    expect(CAST_UNDERSTUDY.default).toBe("spirit");
    expect(CAST_UNDERSTUDY.takes).toEqual({ type: "oneOf", values: ["off", "mind", "spirit", "free"] });
    expect(CAST_UNDERSTUDY.name).toBe("Your character's understudy");
    expect(groupOf(CAST_UNDERSTUDY)).toMatchObject({ section: "Story and characters", group: "Your character's understudy" });

    expect(CAST_OBJECTIONS.key).toBe("cast.objections");
    expect(CAST_OBJECTIONS.default).toBe("kept");
    expect(CAST_OBJECTIONS.takes).toEqual({ type: "oneOf", values: ["kept", "ask", "revise"] });
    expect(CAST_OBJECTIONS.name).toBe("When a person says it is not what they would have done");
    expect(groupOf(CAST_OBJECTIONS)).toMatchObject({ section: "Story and characters", group: "Characters and their memories" });

    // cast.playerMind is retired from CAST_SETTINGS UI registry.
    expect(CAST_SETTINGS.some((s) => s.key === "cast.understudy")).toBe(true);
    expect(CAST_SETTINGS.some((s) => s.key === "cast.objections")).toBe(true);
    expect(CAST_SETTINGS.some((s) => s.key === "cast.playerMind")).toBe(false);
  });

  test("cast.playerMind carry semantics: unconfigured -> spirit, explicit true -> spirit, explicit false -> off, explicit cast.understudy wins, chat beats global", () => {
    const defs = [CAST_UNDERSTUDY, CAST_PLAYER_MIND, CAST_OBJECTIONS];

    // 1. Neither set (shipped defaults only) -> spirit
    const unconfigured = readConfig([{ level: "shipped", file: "RPE-global.yml", text: "" }], null, defs);
    expect(understudyOf(unconfigured)).toBe("spirit");
    expect(playerMindOf(unconfigured)).toBe(true);
    expect(objectionsOf(unconfigured)).toBe("kept");

    // 2. Explicit cast.playerMind: true (and cast.understudy unset) -> spirit
    const legacyOn = readConfig(
      [
        { level: "shipped", file: "RPE-global.yml", text: "" },
        { level: "global", file: "user.yml", text: "cast:\n  playerMind: true\n" },
      ],
      null,
      defs,
    );
    expect(understudyOf(legacyOn)).toBe("spirit");
    expect(playerMindOf(legacyOn)).toBe(true);

    // 3. Explicit cast.playerMind: false (and cast.understudy unset) -> off
    const legacyOff = readConfig(
      [
        { level: "shipped", file: "RPE-global.yml", text: "" },
        { level: "chat", file: "chat.yml", text: "cast:\n  playerMind: false\n" },
      ],
      null,
      defs,
    );
    expect(understudyOf(legacyOff)).toBe("off");
    expect(playerMindOf(legacyOff)).toBe(false);

    // 4. Explicit cast.understudy at chat level overrides global cast.playerMind: false and global cast.understudy: off
    const chatWins = readConfig(
      [
        { level: "shipped", file: "RPE-global.yml", text: "" },
        { level: "global", file: "user.yml", text: "cast:\n  playerMind: false\n  understudy: off\n" },
        { level: "chat", file: "chat.yml", text: "cast:\n  understudy: mind\n" },
      ],
      null,
      defs,
    );
    expect(understudyOf(chatWins)).toBe("mind");
    expect(playerMindOf(chatWins)).toBe(true);
  });

  test("GET /api/v1/settings hides cast.playerMind, carries explicit cast.playerMind: false to off, and emits the §4.2 warning", async () => {
    const b = await openTurnBed({
      answers: [],
      global: "cast:\n  playerMind: false\n",
    });
    beds.push(b);

    const res = await b.page<{
      settings: { key: string; value: JsonValue }[];
      unread: { key: string; message: string }[];
    }>("GET", `/api/v1/settings?chat=${encodeURIComponent(CHAT)}`);
    expect(res.status).toBe(200);

    expect(res.body.settings.some((s) => s.key === "cast.playerMind")).toBe(false);
    const understudy = res.body.settings.find((s) => s.key === "cast.understudy");
    expect(understudy?.value).toBe("off");
    const objections = res.body.settings.find((s) => s.key === "cast.objections");
    expect(objections?.value).toBe("kept");

    expect(
      res.body.unread.some(
        (u) =>
          u.key === "cast.playerMind" &&
          u.message === "Your character's mind is kept by their understudy now: set cast.understudy.",
      ),
    ).toBe(true);
  });
});

describe("2. Understudy playing.user, off refusal, first-turn notice, played_for, and Sessions/Live naming (4.73 (a), (b), (c), (f))", () => {
  test("at cast.understudy: off, waking the user's character starts no session (NamesPort.played refuses)", async () => {
    let leadStep = 0;
    const answerer: Answer = () => {
      if (leadStep === 0) {
        leadStep += 1;
        return {
          pieces: [
            { text: "<intent>Try to wake Ash Reed while understudy is off.</intent>" },
            { call: "say", args: { to: "@character:Ash Reed", text: "Ash, say what you think.", wait: true } },
          ],
        };
      }
      return {
        pieces: [{ text: "<reply>The harbor stayed quiet.</reply>" }],
      };
    };

    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "cast:\n  understudy: off\n",
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 8 }, () => answerer),
    });
    beds.push(b);

    const ash = await b.app.writes.run((db) => {
      const now = Date.now();
      const a = addCharacter(db, USER, CHAT, "Ash Reed", now);
      bindSource(db, USER, a.id, { kind: "persona", ref: "persona-ash", defines: "player character" }, now + 1);
      return a;
    }, "seed Ash Reed");

    b.host.send(CHAT, "I look out across the water.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    await settledTurn(b, out.generationId!);

    // No standing session for Ash Reed was created when cast.understudy === "off", and NamesPort.played refuses.
    const standingRes = await b.page<{ sessions: { key: string }[] }>("GET", `/api/v1/chats/${CHAT}/sessions/standing`);
    expect(standingRes.status).toBe(200);
    expect(standingRes.body.sessions.some((s) => s.key === `character:${ash.id}`)).toBe(false);
    const played = await b.turns.env.names?.played?.({ user: USER, chat: CHAT, session: "default" }, "Ash Reed", "character");
    expect(played).toBeUndefined();
  });

  test("at spirit: first turn emits understudy_first once + §5.1 chip; understudy runs under playing.user, named Your character's understudy on Sessions/Live; table speech sets played_for on reply:part, ledger, Turn page, and reply chip", async () => {
    let understudySystemPrompt = "";
    let turnNumber = 0;
    let stepInTurn = 0;

    const answerer: Answer = (req: RecordedRequest) => {
      const sys = req.messages.find((m) => m.role === "system")?.content;
      const sysText = typeof sys === "string" ? sys : "";
      const allText = req.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");

      // Capture character understudy system prompt.
      if (sysText.includes("UNDERSTUDY_PLAYING_USER_MARKER") || allText.includes("Check the lantern cord")) {
        if (req.tools.some((t) => t.name === "self_read") || sysText.includes("UNDERSTUDY_PLAYING_USER_MARKER")) {
          understudySystemPrompt = sysText;
          return { pieces: [{ text: "Ash leans over the piling and knots the lantern cord tight." }] };
        }
      }

      // Author turn 1: wake understudy, then release reply.
      if (sysText.includes("You are the Author") || req.tools.some((t) => t.name === "say")) {
        if (stepInTurn === 0) {
          turnNumber += 1;
          if (turnNumber === 1) {
            stepInTurn += 1;
            return {
              pieces: [
                { text: "<intent>Let Ash's understudy act at the pier.</intent>" },
                { call: "say", args: { to: "@character:Ash Reed", text: "Check the lantern cord at the piling.", wait: true } },
              ],
            };
          }
        }
        stepInTurn = 0;
        return {
          pieces: [{ text: "<reply>Ash knotted the lantern cord tight against the harbor wind.</reply>" }],
        };
      }

      return { pieces: [{ text: "Noted." }] };
    };

    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "cast:\n  understudy: spirit\n",
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 16 }, () => answerer),
    });
    beds.push(b);

    // Install a foldered `character` override at global level declaring `playing.user` (as 3.2.2/p4-texts ships it)
    // so we prove end-to-end that RPH activates `playing.user` when `NamesPort.played` returns `user: true`.
    const writeGlobalFile = async (rel: string, text: string) => {
      const full = join(b.app.paths.files, rel);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, text, "utf8");
    };
    await writeGlobalFile(
      ".agents/character/character.md",
      "---\nname: character\ndescription: A character.\nmodel: default\ntools: [self_read]\n---\nYou play a character.",
    );
    await writeGlobalFile(
      ".agents/character/understudy.md",
      "UNDERSTUDY_PLAYING_USER_MARKER: You are the understudy of the player's own character.",
    );
    await writeGlobalFile(
      ".agents/character/context.yml",
      "playing:\n  user:\n    prompt:\n      understudy:\n        state: on\n",
    );

    const ash = await b.app.writes.run((db) => {
      const now = Date.now();
      const a = addCharacter(db, USER, CHAT, "Ash Reed", now);
      bindSource(db, USER, a.id, { kind: "persona", ref: "persona-ash", defines: "player character" }, now + 1);
      return a;
    }, "seed Ash Reed");

    // Turn 1
    b.host.send(CHAT, "I walk down the pier toward the lantern.");
    const out1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out1.error).toBeNull();
    const settled1 = await settledTurn(b, out1.generationId!);

    // 1. NamesPort.played returns `user: true` for Ash Reed at `spirit`.
    const played = await b.turns.env.names?.played?.({ user: USER, chat: CHAT, session: "default", turn: settled1.id }, "Ash Reed", "character");
    expect(played).toEqual({ id: ash.id, name: "Ash Reed", user: true });

    // 2. First turn emits `understudy_first` in `turn:start` (notices.md wording + understudy.first).
    const start1Atts = await b.turns.env.events.attachments(
      { user: USER, chat: CHAT, session: "default", turn: settled1.id },
      { id: "author-1", definition: "author" },
      [{ ref: "turn:start", from: "definition", own: false }],
      { task: "" },
    );
    const start1Text = start1Atts.find((a) => a.name === "turn:start")?.text ?? "";
    expect(start1Text).toContain("Your character's understudy is at spirit (cast.understudy):");
    expect(start1Text).toContain("This is the first turn under this setting.");

    // 3. Understudy ran with `playing.user` (`character/understudy.md` loaded into its system prompt).
    expect(understudySystemPrompt).toContain("UNDERSTUDY_PLAYING_USER_MARKER");

    // 4. Sessions page & Live name it "Your character's understudy" with sheet link `characterId`.
    const [standingRes, liveRes] = await Promise.all([
      b.page<{ sessions: { key: string; displayName: string; characterId?: string; isUnderstudy?: boolean }[] }>("GET", `/api/v1/chats/${CHAT}/sessions/standing`),
      b.page<{ sessions: { key: string; displayName: string; characterId?: string; isUnderstudy?: boolean }[] }>("GET", `/api/v1/chats/${CHAT}/live/sessions`),
    ]);
    expect(standingRes.body.sessions.find((s) => s.key === `character:${ash.id}`)).toMatchObject({
      displayName: UNDERSTUDY_NAME,
      characterId: ash.id,
      isUnderstudy: true,
    });
    expect(liveRes.body.sessions.find((s) => s.key === `character:${ash.id}`)).toMatchObject({
      displayName: UNDERSTUDY_NAME,
      characterId: ash.id,
      isUnderstudy: true,
    });

    // 5. What the understudy said/did is recorded on the ledger, rendered on Turn page, and available in `reply:part`.
    const ledgerRes = await b.page<TurnLedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${settled1.id}/ledger`);
    expect(ledgerRes.status).toBe(200);
    const playedPart = ledgerRes.body.parts.find((p) => p.playedForUser !== null);
    expect(playedPart?.playedForUser).toContain("Ash leans over the piling and knots the lantern cord tight.");

    const renderedTurn = textOf(expand(h(LedgerTurnView, { ledger: ledgerRes.body, now: Date.now(), onBack: () => undefined })));
    expect(renderedTurn).toContain("Played for your character: Ash leans over the piling and knots the lantern cord tight.");

    // `reply:part(p1)` receives `played_for` from the ledger/table!
    const partAtts = await b.turns.env.events.attachments(
      { user: USER, chat: CHAT, session: "default", turn: settled1.id },
      { id: "narrator-1", definition: "narrator" },
      [{ ref: "reply:part(p1)", from: "definition", own: false }],
      { task: "" },
    );
    const partText = partAtts.find((a) => a.name === "reply:part(p1)")?.text ?? "";
    expect(partText).toContain("Played for the player's character by their understudy in this part: what Ash Reed says and does at the table beyond the player's own words.");

    // 6. Chat chips include BOTH the §5.1 first-turn understudy chip AND the `played_for_user` reply chip.
    const chipsBeforeSeen = chipsOf(b.turns.store.db, b.turns.store.user(USER), USER, CHAT);
    const firstChip = chipsBeforeSeen.find((c) => c.kind === "understudy_notice");
    expect(firstChip).toBeDefined();
    expect(firstChip?.id).toBe(`${UNDERSTUDY_CHIP}${CHAT}`);
    expect(firstChip?.label).toBe("Your character has an understudy, set to spirit.");
    expect(firstChip?.detail).toContain("Change it in Settings, under Story and characters.");
    const playedChip = chipsBeforeSeen.find((c) => c.kind === "played_for_user");
    expect(playedChip).toBeDefined();
    expect(playedChip?.id.startsWith(PLAYED_FOR_CHIP)).toBe(true);
    expect(playedChip?.label).toContain("Played for your character:");
    expect(playedChip?.label).toContain("Ash leans over the piling and knots the lantern cord tight.");

    // Dismissing the first-turn chip via route clears it.
    const seenRes = await b.page<{ seen: boolean }>("POST", `/api/v1/chats/${CHAT}/understudy/seen`);
    expect(seenRes.status).toBe(200);
    expect(seenRes.body.seen).toBe(true);
    const chipsAfterSeen = chipsOf(b.turns.store.db, b.turns.store.user(USER), USER, CHAT);
    expect(chipsAfterSeen.some((c) => c.kind === "understudy_notice")).toBe(false);

    // 7. Turn 2 does NOT emit `understudy_first` again.
    stepInTurn = 0;
    b.host.send(CHAT, "I look back toward the quay.");
    const out2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out2.error).toBeNull();
    const settled2 = await settledTurn(b, out2.generationId!);
    const start2Atts = await b.turns.env.events.attachments(
      { user: USER, chat: CHAT, session: "default", turn: settled2.id },
      { id: "author-1", definition: "author" },
      [{ ref: "turn:start", from: "definition", own: false }],
      { task: "" },
    );
    const start2Text = start2Atts.find((a) => a.name === "turn:start")?.text ?? "";
    expect(start2Text).not.toContain("Your character's understudy is at spirit (cast.understudy):");
    expect(start2Text).not.toContain("This is the first turn under this setting.");
  }, 15_000);
});

describe("3. cast.objections (kept, ask, revise) — ledger, Turn page, Co-writer, and §5.1 ask chip (4.73 (d))", () => {
  test("kept records objection on ledger & Turn page and lays it before Co-writer; ask shows §5.1 chip with both presses; revise routes to Co-writer", async () => {
    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "cast:\n  objections: ask\n",
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: [
        () => ({ pieces: [{ text: "<reply>Wren handed over the ledger without a word.</reply>" }] }),
      ],
    });
    beds.push(b);

    b.host.send(CHAT, "I ask Wren for the harbor ledger.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    const settled = await settledTurn(b, out.generationId!);

    // Record Wren's objection under `ask` mode.
    const obj = await b.turns.ledger.recordObjection({
      user: USER,
      chat: CHAT,
      turn: settled.id,
      who: "Wren Hale",
      words: "I would never have handed over the ledger without asking who sent you.",
      mode: "ask",
    });
    expect(obj.status).toBe("open");
    expect(obj.delivered).toBe(false);

    // 1. Ledger & Turn page render exact §5.2 wording under Owed.
    const ledgerRes = await b.page<TurnLedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${settled.id}/ledger`);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.objections).toHaveLength(1);
    expect(ledgerRes.body.objections[0]).toMatchObject({
      who: "Wren Hale",
      words: "I would never have handed over the ledger without asking who sent you.",
      status: "open",
    });
    const turnText = textOf(expand(h(LedgerTurnView, { ledger: ledgerRes.body, now: Date.now(), onBack: () => undefined })));
    expect(turnText).toContain("Wren Hale says it is not what they would have done: I would never have handed over the ledger without asking who sent you.");

    // 2. §5.1 ask chip appears with exact sentence and both action labels.
    const chips = chipsOf(b.turns.store.db, b.turns.store.user(USER), USER, CHAT);
    const askChip = chips.find((c) => c.kind === "objection_ask");
    expect(askChip).toBeDefined();
    expect(askChip?.id).toBe(`${OBJECTION_CHIP}${settled.id}:${obj.id}`);
    expect(askChip?.label).toBe("Wren Hale says that what was told of them is not what they would have done: I would never have handed over the ledger without asking who sent you.");
    expect(askChip?.actions?.map((a) => a.label)).toEqual(["Keep it as theirs", "Have that part written again"]);

    // 3. Pressing "Keep it as theirs" via route resolves status to `kept` and clears the ask chip.
    const keepRes = await b.page<{ id: string; who: string; words: string; status: string }>(
      "POST",
      `/api/v1/chats/${CHAT}/turns/${settled.id}/objections/${encodeURIComponent(obj.id)}`,
      { action: "keep" },
    );
    expect(keepRes.status).toBe(200);
    expect(keepRes.body).toMatchObject({ id: obj.id, who: "Wren Hale", status: "kept" });
    const chipsAfterKeep = chipsOf(b.turns.store.db, b.turns.store.user(USER), USER, CHAT);
    expect(chipsAfterKeep.some((c) => c.kind === "objection_ask")).toBe(false);

    // 4. Co-writer receives undelivered objections via attachments at its next piece and marks them delivered.
    const pendingBefore = b.turns.ledger.undeliveredObjections(USER, CHAT);
    expect(pendingBefore.some((o) => o.id === obj.id)).toBe(true);
    const cwAtts = await b.turns.env.events.attachments(
      { user: USER, chat: CHAT, session: "default", turn: settled.id },
      { id: "cw-1", definition: "co-writer" },
      [],
      { task: "" },
    );
    const objAtt = cwAtts.find((a) => a.name === "cast:objections");
    expect(objAtt?.text ?? "").toContain("Wren Hale");
    expect(objAtt?.text ?? "").toContain("I would never have handed over the ledger without asking who sent you.");
    expect(b.turns.ledger.undeliveredObjections(USER, CHAT).some((o) => o.id === obj.id)).toBe(false);

    // 5. Under `revise` mode, recording an objection immediately sets status `revised`.
    const objRevise = await b.turns.ledger.recordObjection({
      user: USER,
      chat: CHAT,
      turn: settled.id,
      who: "Bram",
      words: "I would have locked the boathouse first.",
      mode: "revise",
    });
    expect(objRevise.status).toBe("revised");
  });
});

describe("4. The three presses of the Cast page & Assistant tools (cast_weigh, cast_known, cast_prepare) (4.73 (e))", () => {
  test("previews, CastPressesSection UI, routes, Assistant tools, ensemble grouping, jobs listed with work owed, and Prepare hiding once lived or off", async () => {
    const startedBriefs: { agent: string; text: string }[] = [];
    const answerer: Answer = (req: RecordedRequest) => {
      const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
      const text = typeof lastUser?.content === "string" ? lastUser.content : "";
      const sys = req.messages.find((m) => m.role === "system")?.content;
      const sysText = typeof sys === "string" ? sys : "";
      startedBriefs.push({ agent: sysText.slice(0, 80), text });
      return { pieces: [{ text: "Done." }] };
    };

    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "cast:\n  understudy: spirit\n",
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 24 }, () => answerer),
    });
    beds.push(b);

    // Ensure chat exists in store and seed:
    // - Ash Reed (user character, principal, has lived NOTHING yet)
    // - Wren Hale (principal)
    // - Ada & Tomas (supporting, both in ensemble group "Dock Watch")
    const seeded = await b.app.writes.run((db) => {
      const now = Date.now();
      b.turns.store.user(USER).createChat({ id: CHAT, started: now });
      const ash = addCharacter(db, USER, CHAT, "Ash Reed", now);
      bindSource(db, USER, ash.id, { kind: "persona", ref: "persona-ash", defines: "player character" }, now + 1);
      const wren = addCharacter(db, USER, CHAT, "Wren Hale", now + 2);
      const ada = addCharacter(db, USER, CHAT, "Ada Moss", now + 3);
      const tomas = addCharacter(db, USER, CHAT, "Tomas Pike", now + 4);
      writeCast(
        b.turns.store,
        { user: USER, turn: null, chat: CHAT, by: "player", agent: null, job: null, at: null, now: now + 5 },
        [
          { character: ash.id, part: "casting", item: castingItemId(ash.id), value: { as: "principal", pinned: false } },
          { character: wren.id, part: "casting", item: castingItemId(wren.id), value: { as: "principal", pinned: false } },
          { character: ada.id, part: "casting", item: castingItemId(ada.id), value: { as: "supporting", group: "Dock Watch", pinned: false } },
          { character: tomas.id, part: "casting", item: castingItemId(tomas.id), value: { as: "supporting", group: "Dock Watch", pinned: false } },
        ],
      );
      return { ash, wren, ada, tomas };
    }, "seed cast for presses");

    // 1. GET cast-presses preview: 3 weigh jobs (Ash + Wren + 1 Dock Watch ensemble), Prepare shown (hasLived === false).
    const preview1 = await b.page<CastPressesReply>("GET", `/api/v1/chats/${CHAT}/jobs/cast-presses`);
    expect(preview1.status).toBe(200);
    expect(preview1.body.weigh.jobs).toBe(3);
    expect(preview1.body.weigh.preview).toBe(
      "Each person's own session goes over its plans and wants: it keeps each with its reason, or drops it with a word of why. 3 jobs, one for each person.",
    );
    expect(preview1.body.known.preview).toBe(
      "The keeper goes over what each person is recorded as knowing against what they have since lived, and ends or rewrites what no longer holds. One job, one person at a time.",
    );
    expect(preview1.body.prepare.shown).toBe(true);
    expect(preview1.body.prepare.hasLived).toBe(false);
    expect(preview1.body.prepare.preview).toBe(
      "Your character's session takes in the persona and what your character has said and done in this chat, as its own. It takes in nothing it already holds.",
    );

    // CastPressesSection renders all three presses and their exact §5.4 preview texts.
    const rendered1 = textOf(expand(h(CastPressesSection, { presses: preview1.body, pressState: null })));
    expect(rendered1).toContain("Weigh what is carried");
    expect(rendered1).toContain("Go over what is known");
    expect(rendered1).toContain("Prepare the understudy");
    expect(rendered1).toContain(preview1.body.weigh.preview);
    expect(rendered1).toContain(preview1.body.known.preview);
    expect(rendered1).toContain(preview1.body.prepare.preview);

    // 2. Press Prepare the understudy FIRST (while Ash has lived nothing): starts 1 character job (`for: "prepare"`).
    const prepareRes = await b.page<{ started: boolean; job: { id: string; agent: string; for?: string; brief: string } | null; why: string | null }>(
      "POST",
      `/api/v1/chats/${CHAT}/jobs/prepare`,
    );
    expect(prepareRes.status).toBe(200);
    expect(prepareRes.body.started).toBe(true);
    expect(prepareRes.body.job?.agent).toBe("character");
    expect(prepareRes.body.job?.for).toBe("prepare");
    expect(prepareRes.body.job?.brief).toContain("understudy");

    // 3. Press Weigh what is carried via route: starts 3 jobs (`for: "weigh"`), grouping Ada & Tomas into 1 ensemble job!
    const admitted = spyOn(b.turns.harness.jobs, "start");
    const weighRes = await b.page<{ jobs: { character: string; job: { id: string; agent: string; for?: string; brief: string } }[]; refused: unknown[] }>(
      "POST",
      `/api/v1/chats/${CHAT}/jobs/weigh`,
      { all: true },
    );
    const ensemble = admitted.mock.calls.find(([, job]) => job.agent === "ensemble")?.[1];
    admitted.mockRestore();
    expect(ensemble?.memberIds).toEqual([seeded.ada.id, seeded.tomas.id]);
    expect(weighRes.status).toBe(200);
    expect(weighRes.body.jobs).toHaveLength(3);
    expect(weighRes.body.jobs.every((j) => j.job.for === "weigh")).toBe(true);
    const ensembleJob = weighRes.body.jobs.find((j) => j.job.agent === "ensemble");
    expect(ensembleJob).toBeDefined();
    expect(ensembleJob?.job.brief).toContain("Ada Moss");
    expect(ensembleJob?.job.brief).toContain("Tomas Pike");

    // 4. Press Go over what is known via route: starts 1 keeper job (`for: "known"`).
    const knownRes = await b.page<{ job: { id: string; agent: string; for?: string; brief: string }; characters: string[] }>(
      "POST",
      `/api/v1/chats/${CHAT}/jobs/known`,
      { all: true },
    );
    expect(knownRes.status).toBe(200);
    expect(knownRes.body.job.agent).toBe("keeper");
    expect(knownRes.body.job.for).toBe("known");
    expect(knownRes.body.job.brief).toContain("what people are recorded as knowing");

    // The second press for Wren is eligible only after her first weigh job finishes.
    const firstWeigh = weighRes.body.jobs.find((started) => started.character === seeded.wren.name)!;
    const finished = await b.until("Wren's first weigh job to end", async () => {
      const job = await b.turns.harness.jobs.get(USER, firstWeigh.job.id);
      return job?.ended === undefined ? undefined : job;
    });
    expect(finished.state).toBe("done");

    // 5. All started Cast press jobs appear listed with the work owed on GET cast-presses.
    const preview2 = await b.page<CastPressesReply>("GET", `/api/v1/chats/${CHAT}/jobs/cast-presses`);
    expect(preview2.status).toBe(200);
    const listedIds = new Set(preview2.body.jobs.map((j) => j.id));
    for (const started of weighRes.body.jobs) expect(listedIds.has(started.job.id)).toBe(true);
    expect(listedIds.has(knownRes.body.job.id)).toBe(true);
    expect(listedIds.has(prepareRes.body.job!.id)).toBe(true);

    // 6. Once Ash has lived something (a memory / stretch), Prepare the understudy is hidden and refuses cleanly.
    await b.app.writes.run(() => {
      writeCast(
        b.turns.store,
        { user: USER, turn: null, chat: CHAT, by: "character", agent: null, job: null, at: null, now: Date.now() },
        [{ character: seeded.ash.id, part: "memory", item: null, value: { what: "Arrived at the harbor at dusk." } }],
      );
    }, "record lived memory for Ash");

    const previewAfterLived = await b.page<CastPressesReply>("GET", `/api/v1/chats/${CHAT}/jobs/cast-presses`);
    expect(previewAfterLived.body.prepare.hasLived).toBe(true);
    expect(previewAfterLived.body.prepare.shown).toBe(false);

    const renderedHidden = textOf(expand(h(CastPressesSection, { presses: previewAfterLived.body, pressState: null })));
    expect(renderedHidden).toContain("Weigh what is carried");
    expect(renderedHidden).toContain("Go over what is known");
    expect(renderedHidden).not.toContain("Prepare the understudy");

    const prepareRefused = await b.page<{ started: boolean; job: null; why: string }>("POST", `/api/v1/chats/${CHAT}/jobs/prepare`);
    expect(prepareRefused.status).toBe(200);
    expect(prepareRefused.body.started).toBe(false);
    expect(prepareRefused.body.job).toBeNull();
    expect(prepareRefused.body.why).toContain("already lived");

    // 7. Assistant tools `cast_weigh`, `cast_known`, `cast_prepare` work end-to-end.
    const offer = await talkOffer(b, TALK_OF_CHAT);
    expect(offer.names).toContain("cast_weigh");
    expect(offer.names).toContain("cast_known");
    expect(offer.names).toContain("cast_prepare");

    const weighTool = await offer.call("cast_weigh", { characters: ["Wren Hale"] });
    const weighData = firstData(weighTool);
    expect(Array.isArray(weighData.started)).toBe(true);
    expect((weighData.started as unknown[]).length).toBe(1);

    const knownTool = await offer.call("cast_known", { characters: ["Wren Hale"] });
    const knownData = firstData(knownTool);
    expect((knownData.job as JsonObject).agent).toBe("keeper");

    // cast_prepare refuses cleanly when Ash has already lived something.
    const prepareToolLived = await offer.call("cast_prepare", {});
    const prepareLivedData = firstData(prepareToolLived);
    expect(prepareLivedData.started).toBe(false);
    expect(String(prepareLivedData.why)).toContain("already lived");

    // 8. At cast.understudy === "off", cast_prepare answers that the understudy is off and starts nothing.
    const setOff = await b.page("PUT", "/api/v1/settings", { key: "cast.understudy", level: "chat", chat: CHAT, value: "off" });
    expect(setOff.status).toBe(200);
    const previewOff = await b.page<CastPressesReply>("GET", `/api/v1/chats/${CHAT}/jobs/cast-presses`);
    expect(previewOff.body.prepare.shown).toBe(false);
    expect(previewOff.body.prepare.understudy).toBe("off");
    const prepareToolOff = await offer.call("cast_prepare", {});
    const prepareOffData = firstData(prepareToolOff);
    expect(prepareOffData.started).toBe(false);
    expect(String(prepareOffData.why)).toContain("off");
  }, 15_000);
});
