// The Settings page's routes (plan §14, §5.2): every setting RPH and RPE read, with its value in force
// for a chat, its default and the level and file it comes from; and a value written into one level's
// config file, which the chat's next turn reads. Played on the composed RPE over the stand-in
// Lumiverse, on a data folder of the test's own. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SETTINGS as HARNESS_SETTINGS } from "rp-harness/helpers";
import { createUiSettings } from "../../src/ui/ui-settings";
import { NO_SESSION, turnSettings } from "../../src/turn";
import { CHAT_CONFIG, CHATS_FOLDER, GLOBAL_CONFIG, SHIPPED_FOLDER } from "../../src/tree";
import type { SettingsReply, SettingView } from "../../src/app/settings-routes";
import { HARNESS_DEFAULTS, keyFor, type Setting, setFor } from "../../src/app/setting-list";
import { backWrites, chosenWrites, profilesOf, savedWrites } from "../../src/ui/pages/agents/profiles";
import type { ListedDefinition } from "../../src/shared/host-contracts";
import { loadConfig, SERVER_SETTINGS } from "../../src/app/config";
import { CHAT, CHARACTER, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** A bed whose chat has had one turn, so that it has its own folder, and so its own level. */
async function playedBed(global: string): Promise<TurnBed> {
  const b = await openTurnBed({ global, answers: [replying("The lamp catches.")] });
  beds.push(b);
  b.host.send(CHAT, "I light the lamp.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);
  return b;
}

/** A call to the settings routes as the Settings page makes it: its status and its JSON. */
async function settings<T = SettingsReply>(b: TurnBed, method: "GET" | "PUT", query: string, body?: unknown): Promise<{ status: number; body: T }> {
  const token = (await b.app.auth.mintPageToken(USER, "extension")).token;
  const res = await fetch(`${b.listening.url}/api/v1/settings${query}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as T };
}

function setting(reply: SettingsReply, key: string): SettingView {
  const found = reply.settings.find((s) => s.key === key);
  if (found === undefined) throw new Error(`no setting ${key} in the reply`);
  return found;
}

/** The chat's own config file on disk. */
async function chatFile(b: TurnBed): Promise<string> {
  const folders = await b.turns.chats.folders(USER, CHAT);
  if (folders === null) throw new Error("the chat has no folder");
  return join(b.app.paths.files, CHATS_FOLDER, folders.character, folders.chat, CHAT_CONFIG);
}

/** The window the chat's next turn runs under, as the turn lane reads it at every turn. */
async function windowAtNextTurn(b: TurnBed): Promise<number | null> {
  return (await turnSettings(b.turns.files, { user: USER, chat: CHAT, session: NO_SESSION }, b.turns.env.log)).window.size;
}

test("every setting RPH and RPE read is listed for a chat: the value in force, its default, and the level and file it comes from", async () => {
  const b = await playedBed("history:\n  window: 30\nconnections:\n  Floor model:\n    reply:\n      form: tool\n");
  const made = await b.page<{ id: string; error?: string }>("POST", "/api/v1/connections", { connection: { name: "Floor model", provider: "deepseek", auth: "key", model: "deepseek-v4-flash" }, key: "sk-invented-0000-1111" });
  expect(made.body.error).toBeUndefined();
  await writeFile(await chatFile(b), "# This chat's own.\nhistory:\n  window: 12\nlimits:\n  turn:\n    calls: -1\n");

  const { status, body } = await settings(b, "GET", `?chat=${CHAT}`);
  expect(status).toBe(200);
  expect(body.files.map((f) => [f.level, f.file])).toEqual([
    ["shipped", "@shipped/RPE-global.yml"],
    ["global", "@global/RPE-global.yml"],
    ["character", "@character/RPE.yml"],
    ["chat", "RPE.yml"],
  ]);
  // The chat's level over its character's and the global one; the shipped file's value where none sets it; the default where no file does.
  expect(setting(body, "history.window")).toMatchObject({ value: 12, default: 40, from: "chat", file: "RPE.yml", orNone: true, levels: ["global", "character", "chat"] });
  expect(setting(body, "turn.lead")).toMatchObject({ value: "author", from: "shipped", file: "@shipped/RPE-global.yml" });
  expect(setting(body, "history.step")).toMatchObject({ value: null, default: null, from: null, file: null });
  expect(setting(body, "compaction.reserveTokens")).toMatchObject({ value: 16_384, default: 16_384, from: null });
  expect(setting(body, "turn.passConnection").levels).toEqual(["global"]);
  // A value the setting does not take leaves its default in force, and says why.
  expect(setting(body, "limits.turn.calls")).toMatchObject({ value: null, from: "chat", passed: { value: -1 } });
  expect(setting(body, "limits.turn.calls").passed?.why).toContain("a whole number, at least 1");
  // Per connection: the one the global file names by its name, and by its id where no file names it.
  expect(setting(body, "connections.Floor model.reply.form")).toMatchObject({ value: "tool", from: "global", setFor: { kind: "connection", key: "Floor model", name: "Floor model" } });
  expect(setting(body, `connections.${made.body.id}.usage.weights.output`)).toMatchObject({ value: null, from: null, setFor: { kind: "connection", key: made.body.id, name: "Floor model" } });

  // With no chat, the levels every chat shares.
  const shared = await settings(b, "GET", "");
  expect(shared.body.files.map((f) => f.level)).toEqual(["shipped", "global"]);
  expect(setting(shared.body, "history.window")).toMatchObject({ value: 30, from: "global" });
});

test("GET /api/v1/settings offers every setting of RPH's exported list with its default and what it takes", async () => {
  // A profile's row, and a standing session's own setting, are listed where a file sets one: this one sets every agent's row of a profile, and the gm's session's profile.
  const b = await playedBed('profiles:\n  quick:\n    "*":\n      effort: low\nstanding:\n  gm:\n    profile: quick\n');
  const made = await b.page<{ id: string; error?: string }>("POST", "/api/v1/connections", { connection: { name: "Floor model", provider: "deepseek", auth: "key", model: "deepseek-v4-flash" }, key: "sk-invented-0000-1111" });
  expect(made.body.error).toBeUndefined();

  const { status, body } = await settings(b, "GET", `?chat=${CHAT}`);
  expect(status).toBe(200);
  expect(HARNESS_SETTINGS.length).toBeGreaterThan(0);
  for (const def of HARNESS_SETTINGS) {
    const kind = setFor(def);
    const shown = setting(body, keyFor(def, kind === "definition" || kind === "tool" ? body.settings.find((s) => s.pattern === def.key)?.setFor?.key : kind === "profile" ? ["quick", "*"] : kind === "standing" ? "gm" : made.body.id));
    // Its default is RPH's, but where RPE ships its own (`HARNESS_DEFAULTS`).
    expect({ key: def.key, default: shown.default, takes: shown.takes, none: shown.none, orNone: shown.orNone }).toEqual({ key: def.key, default: HARNESS_DEFAULTS[def.key] ?? def.default, takes: def.takes, none: def.none ?? null, orNone: def.orNone === true });
  }
});

test("a value set at a chat's level is in force at the chat's next turn, over the global one; taken away, the global one shows through; the shipped file is never written", async () => {
  const b = await playedBed("history:\n  window: 30\n");
  const shipped = join(b.app.paths.files, SHIPPED_FOLDER, GLOBAL_CONFIG);
  const shippedBefore = await readFile(shipped, "utf8");
  expect(await windowAtNextTurn(b)).toBe(30);

  const set = await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "history.window", value: 5 });
  expect(set.status).toBe(200);
  expect(setting(set.body, "history.window")).toMatchObject({ value: 5, from: "chat", file: "RPE.yml" });
  const narrow = await settings<import("../../src/shared/api").SettingsValues>(b, "GET", "/values?chat=" + CHAT + "&under=history.,pages.&meta=true");
  expect(narrow.body.values["history.window"]).toBe(5);
  expect(narrow.body.own).toEqual({ "history.window": 5 });
  expect(narrow.body.meta?.["history.window"]?.takes).toEqual(setting(set.body, "history.window").takes);
  expect(narrow.body.meta?.["pages.briefChars"]?.name).toBeTruthy();
  expect(Object.keys(narrow.body.values).every(k => /^(history|pages)\./.test(k))).toBeTrue();
  expect(await windowAtNextTurn(b)).toBe(5);

  const none = await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "history.window", none: true });
  expect(setting(none.body, "history.window")).toMatchObject({ value: null, from: "chat" });
  expect(await windowAtNextTurn(b)).toBeNull();

  const removed = await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "history.window", value: null });
  expect(setting(removed.body, "history.window")).toMatchObject({ value: 30, from: "global" });
  expect(await windowAtNextTurn(b)).toBe(30);
  expect(await readFile(await chatFile(b), "utf8")).toBe("");

  expect((await settings(b, "PUT", "", { level: "shipped", key: "history.window", value: 7 })).status).toBe(400);
  expect(await readFile(shipped, "utf8")).toBe(shippedBefore);
});

test("a write keeps the user's comments and every other line of the file, and a key written short keeps its value", async () => {
  const mine = ["# My own settings.", "stack:", "  off: [rules/turn-unrecorded]", "", "history:", "  # The prompt keeps the latest thirty.", "  window: 30", "  hold: true", "", "# Limits, mine.", "limits:", "  turn:", "    depth: 1", ""].join("\n");
  const b = await playedBed("");
  await writeFile(b.app.paths.globalConfig, mine);

  expect((await settings(b, "PUT", "", { level: "global", key: "limits.turn.calls", value: 12 })).status).toBe(200);
  const capped = await settings(b, "PUT", "", { level: "global", key: "history.hold.maxMessages", value: 3 });
  expect(capped.status).toBe(200);
  expect(setting(capped.body, "history.hold.on")).toMatchObject({ value: true, from: "global" });
  expect(setting(capped.body, "history.hold.maxMessages")).toMatchObject({ value: 3, from: "global" });

  const text = await readFile(b.app.paths.globalConfig, "utf8");
  for (const line of ["# My own settings.", "  off: [rules/turn-unrecorded]", "  # The prompt keeps the latest thirty.", "  window: 30", "# Limits, mine.", "    depth: 1"]) expect(text.split("\n")).toContain(line);
  expect(Bun.YAML.parse(text)).toEqual({ stack: { off: ["rules/turn-unrecorded"] }, history: { window: 30, hold: { on: true, maxMessages: 3 } }, limits: { turn: { depth: 1, calls: 12 } } });
  const turn = await turnSettings(b.turns.files, { user: USER, chat: CHAT, session: NO_SESSION }, b.turns.env.log);
  expect(turn.window).toEqual({ size: 30, step: null, hold: { on: true, cap: 3 }, tokens: null });
});

test("a value of the wrong kind, a key RPE does not read, ~ where it is not taken and a level a setting is not read from are refused, in RPE's words, and nothing is written", async () => {
  const b = await playedBed("history:\n  window: 30\n");
  const before = await readFile(b.app.paths.globalConfig, "utf8");
  const refused = async (body: unknown): Promise<string> => {
    const answer = await settings<{ error: string }>(b, "PUT", "", body);
    expect(answer.status).toBe(400);
    return answer.body.error;
  };
  expect(await refused({ level: "global", key: "history.window", value: 0 })).toBe("history.window takes a whole number, at least 1, or ~ for every message kept, not 0.");
  expect(await refused({ level: "global", key: "connections.Floor model.reply.form", value: "three-step" })).toContain("one of tool, text, auto");
  expect(await refused({ level: "global", key: "lore.books", value: ["Floor model", 3] })).toContain("a list of names");
  expect(await refused({ level: "global", key: "history.windows", value: 3 })).toBe('RPE reads no setting "history.windows".');
  expect(await refused({ level: "global", key: "reply.form", none: true })).toContain("takes no ~");
  expect(await refused({ level: "chat", chat: CHAT, key: "turn.passConnection", value: "Floor model" })).toBe("turn.passConnection is read from the global level alone.");
  expect(await refused({ level: "chat", key: "history.window", value: 3 })).toContain("Name the chat");
  expect(await readFile(b.app.paths.globalConfig, "utf8")).toBe(before);
});

test("the files switched off at a level are listed under it, and a write switches one on again", async () => {
  const b = await playedBed("");
  // His own file, with one `stack.off` list (the bed's own line replaced).
  await writeFile(b.app.paths.globalConfig, "stack:\n  off:\n    - rules/turn-unrecorded\n    - WORLD\n");
  await writeFile(await chatFile(b), "stack:\n  off: [SIMULATION]\n");
  const listed = setting((await settings(b, "GET", `?chat=${CHAT}`)).body, "stack.off");
  // Every level's list, each under its level; together, what is off.
  expect(listed).toMatchObject({ joined: true, value: ["rules/turn-unrecorded", "WORLD", "SIMULATION"], takes: { type: "texts" } });
  expect(listed.set).toEqual([
    { level: "shipped", file: "@shipped/RPE-global.yml", value: [] },
    { level: "global", file: "@global/RPE-global.yml", value: ["rules/turn-unrecorded", "WORLD"] },
    { level: "chat", file: "RPE.yml", value: ["SIMULATION"] },
  ]);

  // WORLD switched on again at the level that switched it off: written as the Files page writes it, a list under `stack.off`.
  const on = await settings(b, "PUT", "", { level: "global", key: "stack.off", value: ["rules/turn-unrecorded"] });
  expect(on.status).toBe(200);
  expect(setting(on.body, "stack.off").value).toEqual(["rules/turn-unrecorded"]);
  expect(Bun.YAML.parse(await readFile(b.app.paths.globalConfig, "utf8"))).toEqual({ stack: { off: ["rules/turn-unrecorded"] } });
  const chatOn = await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "stack.off", value: [] });
  expect(setting(chatOn.body, "stack.off").value).toEqual(["rules/turn-unrecorded"]);
});

test("`stack.added` is shown and written as a table of situations, each with its files", async () => {
  const b = await playedBed("");
  const shipped = setting((await settings(b, "GET", `?chat=${CHAT}`)).body, "stack.added");
  expect(shipped).toMatchObject({ value: {}, from: "shipped", takes: { type: "table", of: { type: "texts" } } });
  expect(shipped.takesWords).toBe("a table of names, each to a list of names");

  // A situation's entry at the chat's level replaces the farther one for that situation alone.
  expect((await settings(b, "PUT", "", { level: "global", key: "stack.added", value: { swipe: ["RECAP"], delete: ["GONE"] } })).status).toBe(200);
  const set = await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "stack.added", value: { swipe: ["RECAP", "AFTER"] } });
  expect(set.status).toBe(200);
  expect(setting(set.body, "stack.added").value).toEqual({ swipe: ["RECAP", "AFTER"], delete: ["GONE"] });
  expect(Bun.YAML.parse(await readFile(await chatFile(b), "utf8"))).toEqual({ stack: { added: { swipe: ["RECAP", "AFTER"] } } });

  const refused = await settings<{ error: string }>(b, "PUT", "", { level: "chat", chat: CHAT, key: "stack.added", value: { swipe: "SWIPE" } });
  expect(refused).toEqual({ status: 400, body: { error: 'stack.added.swipe takes a list of names, not "SWIPE".' } });
});

test("a list of records a test area declares is shown as a table and written back with one record added and one taken out, his comments kept", async () => {
  const marks: Setting = {
    key: "keeper.marks",
    default: [],
    takes: {
      type: "records",
      fields: [
        { name: "file", takes: { type: "text" }, about: "The note marked." },
        { name: "agent", takes: { type: "text" }, about: "Who keeps it." },
      ],
    },
    perConnection: false,
    name: "Marked notes",
    about: "Notes the keeper marks, each with the agent that keeps it.",
    effect: "use",
  };
  const mine = ["# The keeper's marks.", "keeper:", "  marks:", "    # The tide first.", "    - { file: persistent-workspace/tides.md, agent: keeper }", "    - { file: persistent-workspace/gulls.md, agent: author }", "# The end.", ""].join("\n");
  const b = await openTurnBed({ global: mine, answers: [], areas: () => [{ name: "keeper", settings: [marks] }] });
  beds.push(b);

  const shown = setting((await settings(b, "GET", "")).body, "keeper.marks");
  expect(shown).toMatchObject({ value: [{ file: "persistent-workspace/tides.md", agent: "keeper" }, { file: "persistent-workspace/gulls.md", agent: "author" }], takes: { type: "records" } });
  expect(shown.takesWords).toBe("a list of records, each with file (a line of text) and agent (a line of text)");

  const written = [{ file: "persistent-workspace/tides.md", agent: "keeper" }, { file: "persistent-workspace/lamp.md", agent: "keeper" }];
  const put = await settings(b, "PUT", "", { level: "global", key: "keeper.marks", value: written });
  expect(put.status).toBe(200);
  expect(setting(put.body, "keeper.marks").value).toEqual(written);
  const text = await readFile(b.app.paths.globalConfig, "utf8");
  for (const line of ["# The keeper's marks.", "# The end."]) expect(text.split("\n")).toContain(line);
  // The bed's own `stack.off` line stays as it was.
  expect(Bun.YAML.parse(text)).toEqual({ stack: { off: ["rules/owed"] }, keeper: { marks: written } });

  // A record short of a field is refused, and nothing is written.
  const refused = await settings<{ error: string }>(b, "PUT", "", { level: "global", key: "keeper.marks", value: [{ file: "persistent-workspace/tides.md" }] });
  expect(refused.status).toBe(400);
  expect(refused.body.error).toBe('keeper.marks[1] is a record with file (a line of text) and agent (a line of text), not {"file":"persistent-workspace/tides.md"}.');
  expect(await readFile(b.app.paths.globalConfig, "utf8")).toBe(text);
});

test("board, trace, worker and Assistant limits reach the page and the next start from Settings", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const defaults = (await settings(b, "GET", "")).body;
  const pages = { boardColumnPx: 340, boardPanePx: 440, boardRows: 300, boardStreamLines: 8, redrawMs: 100 };
  for (const [name, value] of Object.entries(pages)) {
    expect(setting(defaults, `pages.${name}`)).toMatchObject({ value, default: value, levels: ["global"], effect: "use" });
  }
  expect(setting(defaults, "pages.boardColumnPx").unit).toBe("px");
  expect(setting(defaults, "pages.boardPanePx").unit).toBe("px");
  expect(b.app.config.live).toMatchObject({ boardReadRows: 100, boardReadBytes: 262144, traceShownChars: 400, queueEvents: 512 });
  const ui = createUiSettings(null);
  expect(ui.values.get()).toMatchObject(pages);
  const values = {
    "pages.boardColumnPx": 280, "pages.boardPanePx": 480, "pages.boardRows": 501, "pages.boardStreamLines": 1, "pages.redrawMs": 40,
    "live.boardReadRows": 120, "live.boardReadBytes": 400000, "retention.traceShownChars": 0, "liveSocket.queueEvents": 800,
    "workers.backlog": 0, "workers.readTimeoutSeconds": 15, "workers.readBytes": 9000000, "workers.readSources": 17,
  };
  const writes = Object.entries(values).map(([key, value]) => ({ key, value }));
  const put = await settings(b, "PUT", "/many", { level: "global", writes });
  expect(put.status).toBe(200);
  for (const { key, value } of writes) expect(setting(put.body, key)).toMatchObject({ value, from: "global", effect: key.startsWith("pages.") ? "use" : "start" });
  const feed = await settings<{ values: Record<string, number> }>(b, "GET", "/values?under=pages.");
  expect(feed.status).toBe(200);
  ui.take(feed.body.values);
  expect(ui.values.get()).toMatchObject({ boardColumnPx: 280, boardPanePx: 480, boardRows: 501, boardStreamLines: 1, redrawMs: 40 });
  ui.take({ "pages.boardColumnPx": 0, "pages.boardPanePx": 1.2, "pages.boardStreamLines": "2" });
  expect(ui.values.get()).toMatchObject(pages);
  expect(b.app.config.live.traceShownChars).toBe(400);
  const next = await loadConfig(b.app.paths, {});
  expect(next.live).toMatchObject({ boardReadRows: 120, boardReadBytes: 400000, traceShownChars: 0, queueEvents: 800 });
  expect(next.workers).toMatchObject({ backlog: 0, readTimeoutSeconds: 15, readBytes: 9000000, readSources: 17 });
  for (const { key, value } of writes) {
    const invalid = value === 0 ? -1 : 0;
    expect((await settings(b, "PUT", "", { level: "global", key, value: invalid })).status).toBe(400);
  }
  expect((await settings(b, "PUT", "", { level: "global", key: "retention.traceShownChars", value: 700 })).status).toBe(200);
  expect((await loadConfig(b.app.paths, {})).live.traceShownChars).toBe(700);
});

test("the chat can override outline questions and Assistant change limits without changing global settings", async () => {
  const b = await playedBed("");
  const scope = { user: USER, chat: CHAT, session: NO_SESSION };
  const next = () => turnSettings(b.turns.files, scope, b.turns.env.log);
  const other = { ...scope, chat: "chat-quay" };
  b.host.addChat({ id: other.chat, user: USER, name: "The quay", character: CHARACTER, messages: [] });
  expect((await settings(b, "PUT", "/many", { level: "chat", chat: other.chat, writes: [
    { key: "story.from", value: "replies" }, { key: "story.newest", value: "leave_out" },
  ] })).status).toBe(200);
  const outline = (at = scope) => b.turns.facts.read(at, ["player.asksOutline"]);
  expect((await next()).askAtOutline).toBe(false);
  expect(await outline()).toEqual({ "player.asksOutline": { count: 0 } });
  const writes = [
    { key: "turn.askAtOutline", value: true }, { key: "assistant.changePage", value: 3 },
    { key: "assistant.changeMembers", value: 8 }, { key: "assistant.changeBytes", value: 2048 },
  ];
  const saved = await settings(b, "PUT", "/many", { level: "chat", chat: CHAT, writes });
  expect(saved.status).toBe(200);
  for (const { key, value } of writes) {
    expect(setting(saved.body, key)).toMatchObject({ levels: ["global", "character", "chat"], value, from: "chat" });
    expect((await settings(b, "PUT", "", { level: "chat", chat: CHAT, key, value: 0 })).status).toBe(400);
  }
  expect((await next()).askAtOutline).toBe(true);
  expect(await outline()).toEqual({ "player.asksOutline": { count: 1 } });
  expect(await b.turns.facts.read(other, ["player.asksOutline", "story.from", "story.newest"])).toMatchObject({
    "player.asksOutline": { count: 0 },
    "story.from": { by: { replies: 1 } },
    "story.newest": { by: { leave_out: 1 } },
  });
  expect(await outline()).toEqual({ "player.asksOutline": { count: 1 } });
  expect((await settings(b, "PUT", "", { level: "character", chat: other.chat, key: "turn.askAtOutline", value: true })).status).toBe(200);
  expect(await outline(other)).toEqual({ "player.asksOutline": { count: 1 } });
  expect((await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "turn.askAtOutline", value: false })).status).toBe(200);
  expect((await next()).askAtOutline).toBe(false);
  expect(await outline()).toEqual({ "player.asksOutline": { count: 0 } });
  expect(await outline(other)).toEqual({ "player.asksOutline": { count: 1 } });
  expect((await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "turn.askAtOutline", value: null })).status).toBe(200);
  expect(await outline()).toEqual({ "player.asksOutline": { count: 1 } });
  expect((await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "live.boardReadBytes", value: 1 })).status).toBe(400);
});

test("the server's limits are listed under RPE-global.yml with their defaults, and a write from the page lands there and is in force after a restart", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const configBefore = await readFile(b.app.paths.config, "utf8");
  const listed = (await settings(b, "GET", "")).body;
  for (const def of SERVER_SETTINGS) {
    expect(setting(listed, def.key)).toMatchObject({ key: def.key, default: def.default, effect: "start", levels: ["global"], name: def.name, about: def.about });
  }
  const key = "service.recoveryRequestsPerSecond";
  expect(setting(listed, key)).toMatchObject({ default: 4, value: 4, from: null, file: null, takes: { type: "whole", least: 1 } });
  for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    expect((await settings(b, "PUT", "", { level: "global", key, value })).status).toBe(400);
  expect((await settings(b, "PUT", "", { level: "chat", chat: CHAT, key, value: 2 })).status).toBe(400);
  const rate = await settings(b, "PUT", "", { level: "global", key, value: 6 });
  expect(setting(rate.body, key)).toMatchObject({ value: 6, from: "global", file: "@global/RPE-global.yml",
    set: [{ level: "global", file: "@global/RPE-global.yml", value: 6 }] });
  expect((await loadConfig(b.app.paths, {})).service.recoveryRequestsPerSecond).toBe(6);
  // The one of Appendix D.1: RPE listens on loopback unless an address is set.
  expect(setting(listed, "server.address")).toMatchObject({ value: "127.0.0.1", row: "RPE listens on", effectWords: "from RPE's next start" });

  const put = await settings(b, "PUT", "", { level: "global", key: "server.maxBodyBytes", value: 2_097_152 });
  expect(put.status).toBe(200);
  expect(setting(put.body, "server.maxBodyBytes")).toMatchObject({ value: 2_097_152, from: "global", file: "@global/RPE-global.yml" });
  expect(Bun.YAML.parse(await readFile(b.app.paths.globalConfig, "utf8"))).toMatchObject({ server: { maxBodyBytes: 2_097_152 } });
  // Read from the global level alone; config.json is not written.
  expect((await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "server.maxBodyBytes", value: 4096 })).status).toBe(400);
  expect(await readFile(b.app.paths.config, "utf8")).toBe(configBefore);
  // What RPE's next start reads.
  expect((await loadConfig(b.app.paths, {})).server.bodyBytes).toBe(2_097_152);
});

test("Settings checks managed readiness on the complete global batch, including removed overrides", async () => {
  const b = await openTurnBed({ answers: [], global: "# keep\n" });
  beds.push(b);
  const write = (key: string, value: number | null) => settings<{ error: string }>(b, "PUT", "", { level: "global", key, value });
  const start = { key: "commandLine.startMs", value: 2000 };
  const pulse = { key: "service.heartbeatSeconds", value: 1 };
  expect((await write(start.key, start.value)).status).toBe(400);
  // The shorter budget is possible only with the new interval in the same batch.
  expect((await settings(b, "PUT", "/many", { level: "global", writes: [start, pulse] })).status).toBe(200);
  const before = await readFile(b.app.paths.globalConfig, "utf8");
  expect(before).toContain("# keep");
  expect((await write(pulse.key, null)).body.error).toContain(start.key);
  expect((await write("commandLine.askEveryMs", 2000)).status).toBe(400);
  const refused = await settings(b, "PUT", "/many", {
    level: "global", writes: [{ key: "server.maxBodyBytes", value: 4096 }, { key: pulse.key, value: 2 }],
  });
  expect(refused.status).toBe(400);
  expect(await readFile(b.app.paths.globalConfig, "utf8")).toBe(before);
  expect((await write(start.key, null)).status).toBe(200);
  expect((await write(pulse.key, null)).status).toBe(200);
});

test("config.json's facts are listed, and no route writes config.json", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const configBefore = await readFile(b.app.paths.config, "utf8");
  const { facts } = (await settings(b, "GET", "")).body;
  expect(facts.map((f) => [f.key, f.from])).toEqual([
    ["lumiverse.url", "config.json"],
    ["lumiverse.user", "config.json"],
    ["lumiverse.database", "config.json"],
    ["port", "config.json"],
    ["lumiverse.connections", "config.json"],
    ["lumiverse.models", "config.json"],
    ["data", "install"],
    ["database", "install"],
  ]);
  expect(facts.find((f) => f.key === "lumiverse.user")?.value).toBe(USER);
  expect(facts.find((f) => f.key === "lumiverse.connections")?.value).toEqual([CONNECTION]);
  // A fact, or a limit by the key config.json gave it in earlier builds, is no setting a route writes.
  for (const key of ["port", "lumiverse.url", "lumiverse.user", "address", "live.follows"]) {
    const answer = await settings<{ error: string }>(b, "PUT", "", { level: "global", key, value: 1 });
    expect({ key, status: answer.status, error: answer.body.error }).toEqual({ key, status: 400, error: `RPE reads no setting "${key}".` });
  }
  // A limit written from the page lands in RPE-global.yml alone.
  expect((await settings(b, "PUT", "", { level: "global", key: "server.address", value: "0.0.0.0" })).status).toBe(200);
  expect(await readFile(b.app.paths.config, "utf8")).toBe(configBefore);
});

/** The Files page's switch of a file at a level, as the page calls it: its status. */
async function switchOff(b: TurnBed, path: string, body: unknown): Promise<number> {
  const token = (await b.app.auth.mintPageToken(USER, "extension")).token;
  const res = await fetch(`${b.listening.url}/api/v1/files-off/${path}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return res.status;
}

test("a setting written while the Files page switches a file off: both changes are in the file", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  await writeFile(b.app.paths.globalConfig, "# Mine.\nhistory:\n  window: 30\n");
  for (const [round, file] of ["owed", "perceptions-owed", "raised"].entries()) {
    const [setting, switched] = await Promise.all([settings(b, "PUT", "", { level: "global", key: "history.window", value: 20 + round }), switchOff(b, `@shipped/.rules/${file}.md`, { level: "global", off: true })]);
    expect({ round, setting: setting.status, switched }).toEqual({ round, setting: 200, switched: 200 });
    const text = await readFile(b.app.paths.globalConfig, "utf8");
    expect({ round, comment: text.startsWith("# Mine.\n") }).toEqual({ round, comment: true });
    expect({ round, doc: Bun.YAML.parse(text) }).toMatchObject({ round, doc: { history: { window: 20 + round }, stack: { off: expect.arrayContaining([`rules/${file}`]) } } });
  }
});

test("a file whose layout the splice cannot follow is left as it was, and the answer names the line", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const mine = "# Mine.\nhistory: { hold: true,\n  step: 10 }\n";
  await writeFile(b.app.paths.globalConfig, mine);
  const refused = await settings<{ error: string }>(b, "PUT", "", { level: "global", key: "history.window", value: 25 });
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain('line 2 ("history: { hold: true,")');
  expect(refused.body.error).toContain("without losing your comments");
  expect(await readFile(b.app.paths.globalConfig, "utf8")).toBe(mine);
  // The Files page's switch writes the same file under the same rule.
  expect(await switchOff(b, "@shipped/.rules/owed.md", { level: "global", off: true })).toBe(200);
  expect((await readFile(b.app.paths.globalConfig, "utf8")).startsWith(mine.trimEnd())).toBe(true);
});

test("PUT at the chat level for a chat RPE has never played writes its RPE.yml, and its first turn plays under it", async () => {
  const b = await openTurnBed({ answers: [replying("The lamp catches.")] });
  beds.push(b);
  expect(await b.turns.chats.folders(USER, CHAT)).toBeNull();
  const set = await settings(b, "PUT", "", { level: "chat", chat: CHAT, key: "history.window", value: 5 });
  expect(set.status).toBe(200);
  expect(setting(set.body, "history.window")).toMatchObject({ value: 5, from: "chat", file: "RPE.yml" });
  const file = await chatFile(b);
  expect(Bun.YAML.parse(await readFile(file, "utf8"))).toEqual({ history: { window: 5 } });
  expect(await windowAtNextTurn(b)).toBe(5);

  // Its first turn finds the chat placed where the write put it, and plays under the chat's own level.
  b.host.send(CHAT, "I light the lamp.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);
  expect(await chatFile(b)).toBe(file);
  expect(await windowAtNextTurn(b)).toBe(5);

  // A chat Lumiverse does not have is not taken on: no row, no folder.
  const unknown = await settings<{ error: string }>(b, "PUT", "", { level: "chat", chat: "chat-nowhere", key: "history.window", value: 5 });
  expect(unknown).toEqual({ status: 404, body: { error: "Lumiverse has no such chat of yours, so RPE holds nothing of it." } });
  expect(await b.turns.chats.folders(USER, "chat-nowhere")).toBeNull();
  expect(await b.turns.store.user(USER).chat("chat-nowhere")).toBeNull();
});

/** The agents in force for the chat, as the Agents page reads them. */
async function agentsOf(b: TurnBed): Promise<ListedDefinition[]> {
  return (await b.page<{ agents: ListedDefinition[] }>("GET", `/api/v1/agents?chat=${CHAT}`)).body.agents;
}

/** What an agent runs on, as the table says it. */
function runOf(a: ListedDefinition): [string | null, string | null, string | null] {
  return [a.runsOn.connection?.name ?? null, a.runsOn.model, a.runsOn.effort];
}

test("PUT /api/v1/settings/many writes the connection, model and effort of three agents in one write of the level's file, or nothing where one value is refused", async () => {
  const b = await playedBed("");
  const made = await b.page<{ id: string; error?: string }>("POST", "/api/v1/connections", { connection: { name: "Floor model", provider: "deepseek", auth: "key", model: "deepseek-v4-flash" }, key: "sk-invented-0000-1111" });
  expect(made.body.error).toBeUndefined();
  const three = (await agentsOf(b)).slice(0, 3).map((a) => a.name);
  expect(three.length).toBe(3);
  const writes = three.flatMap((name) => [
    { key: `agents.${name}.connection`, value: "Floor model" },
    { key: `agents.${name}.model`, value: "model-x" },
    { key: `agents.${name}.effort`, value: "low" },
  ]);
  const put = await settings(b, "PUT", "/many", { level: "chat", chat: CHAT, writes });
  expect(put.status).toBe(200);
  expect(setting(put.body, `agents.${three[0]}.effort`)).toMatchObject({ value: "low", from: "chat" });
  // Per-agent keys are written to each agent's folder (`agents/<name>/config.yml`), never legacy `RPE.yml` `agents:`.
  const chatCfgText = await readFile(await chatFile(b), "utf8").catch(() => "");
  expect(chatCfgText).not.toContain("agents:");
  const folders = (await b.turns.chats.folders(USER, CHAT))!;
  const chatAgentsDir = join(b.app.paths.files, CHATS_FOLDER, folders.character, folders.chat, "agents");
  for (const name of three) {
    const written = Bun.YAML.parse(await readFile(join(chatAgentsDir, name, "config.yml"), "utf8")) as Record<string, unknown>;
    expect(written).toEqual({ connection: "Floor model", model: "model-x", effort: "low" });
  }
  for (const a of (await agentsOf(b)).filter((d) => three.includes(d.name))) {
    expect(runOf(a)).toEqual(["Floor model", "model-x", "low"]);
    expect(a.runsOn.from.connection).toMatchObject({ by: "key", ours: false });
    expect(a.runsOn.from.model).toMatchObject({ by: "key", ours: false });
    expect(a.runsOn.from.effort).toMatchObject({ by: "key", ours: false });
  }

  // One value it does not take: nothing of the batch is written, and the answer names that key.
  const before = await readFile(join(chatAgentsDir, three[0]!, "config.yml"), "utf8");
  const refused = await settings<{ error: string }>(b, "PUT", "/many", { level: "chat", chat: CHAT, writes: [{ key: `agents.${three[0]}.effort`, value: "high" }, { key: `agents.${three[1]}.effort`, value: "loud" }] });
  expect(refused.status).toBe(400);
  expect(refused.body.error).toContain(`agents.${three[1]}.effort`);
  expect(await readFile(join(chatAgentsDir, three[0]!, "config.yml"), "utf8")).toBe(before);
});

test("a profile saved from the table runs every agent as the table did once it is in force and their own settings are gone; renamed, every level that named it names the new one, a chat not open among them", async () => {
  const b = await playedBed("");
  const made = await b.page<{ id: string; error?: string }>("POST", "/api/v1/connections", { connection: { name: "Floor model", provider: "deepseek", auth: "key", model: "deepseek-v4-flash" }, key: "sk-invented-0000-1111" });
  expect(made.body.error).toBeUndefined();
  const three = (await agentsOf(b)).slice(0, 3).map((a) => a.name);
  expect((await settings(b, "PUT", "/many", { level: "chat", chat: CHAT, writes: chosenWrites(three, { connection: { do: "set", value: "Floor model" }, model: { do: "set", value: "model-x" }, effort: { do: "set", value: "high" } }) })).status).toBe(200);
  const table = await agentsOf(b);

  // Saved as a profile folder (`.profiles/quick/`), then their own settings taken away and the profile put in force for the chat.
  expect((await settings(b, "PUT", "/many", { level: "global", chat: CHAT, writes: savedWrites("quick", table) })).status).toBe(200);
  expect(await readFile(join(b.app.paths.files, GLOBAL_CONFIG), "utf8")).not.toContain("profiles:");
  expect(await Bun.file(join(b.app.paths.files, ".profiles", "quick", "profile.yml")).exists()).toBe(true);
  expect((await settings(b, "PUT", "/many", { level: "chat", chat: CHAT, writes: [...backWrites(three), { key: "profile", value: "quick" }] })).status).toBe(200);
  const profiled = await agentsOf(b);
  expect(profiled.map(runOf)).toEqual(table.map(runOf));
  for (const a of profiled.filter((d) => three.includes(d.name))) expect(a.runsOn.from.connection).toMatchObject({ by: "profile", profile: "quick", selector: a.name });
  expect(profiled.every((a) => a.runsOn.profile === "quick")).toBe(true);

  // Another chat, not open in any request below, names the profile in its own file too.
  b.host.addChat({ id: "chat-quay", user: USER, name: "The quay", character: CHARACTER, messages: [] });
  expect((await settings(b, "PUT", "/many", { level: "chat", chat: "chat-quay", writes: [{ key: "profile", value: "quick" }] })).status).toBe(200);
  const naming = await b.page<{ levels: { level: string; where: string }[] }>("GET", "/api/v1/settings/profile/naming?profile=quick");
  expect(naming.body.levels.map((l) => l.level)).toEqual(["chat", "chat"]);

  // A name with a dot is refused in plain words, and nothing moves.
  const dotted = await b.page<{ error: string }>("PUT", "/api/v1/settings/profile", { profile: "quick", to: "quick.2" });
  expect(dotted.status).toBe(400);
  expect(dotted.body.error).toContain("holds no dot");

  // Renamed on the server: the rows move, and both chats' `profile` names the new name.
  const renamed = await b.page<{ levels: { level: string; where: string }[] }>("PUT", "/api/v1/settings/profile", { profile: "quick", to: "brisk" });
  expect(renamed.status).toBe(200);
  expect(renamed.body.levels.length).toBe(2);
  const after = (await settings(b, "GET", `?chat=${CHAT}`)).body;
  expect([...profilesOf(after.settings).keys()]).toEqual(["brisk"]);
  expect(setting(after, "profile")).toMatchObject({ value: "brisk", from: "chat" });
  expect(setting((await settings(b, "GET", "?chat=chat-quay")).body, "profile")).toMatchObject({ value: "brisk", from: "chat" });
  const moved = await agentsOf(b);
  expect(moved.map(runOf)).toEqual(table.map(runOf));
  expect(moved.every((a) => a.runsOn.profile === "brisk")).toBe(true);

  // Removed: both chats are taken back to no profile on the same press.
  const removed = await b.page<{ levels: unknown[] }>("PUT", "/api/v1/settings/profile", { profile: "brisk", to: null });
  expect(removed.body.levels.length).toBe(2);
  const gone = (await settings(b, "GET", "?chat=chat-quay")).body;
  expect(profilesOf(gone.settings).size).toBe(0);
  expect(setting(gone, "profile").from).toBeNull();
});
