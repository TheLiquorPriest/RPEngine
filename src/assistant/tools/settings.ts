// The Assistant's `settings` family: the settings as the Settings page shows and writes them (`src/app/settings-routes.ts`). The
// tools call the page's own service (`SettingsService`: `settingsNow` and `writeSetting`), which the app area gives, so a setting
// is read and written here exactly as the page reads and writes it, at the global level, a character's or a chat's.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { SettingsService, SettingView } from "../../app";
import { NUMBER, OBJECT, TEXT, TEXTS, YES_NO } from "../../iface/kit";
import type { AssistantFamily } from "../kit";
import { receipt } from "../kit";
import { listSwitches } from "../../app/switches";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The Settings page's own reading and writing of settings, which the app area gives. */
    settings: SettingsService;
  }
}

/** Any value a setting may take: text, a number, yes or no, a list, a table, or none at all (which takes the key away). */
const ANY: JsonObject = { anyOf: [TEXT, NUMBER, YES_NO, TEXTS, { type: "array" }, OBJECT, { type: "null" }] };

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A setting as the tool tells it: the page's view without the shape its control is drawn from. */
function whole(s: SettingView): JsonObject {
  return {
    key: s.key,
    name: s.name,
    about: s.about,
    section: s.section,
    group: s.group,
    value: s.value,
    default: s.default,
    from: s.from,
    file: s.file,
    set: s.set.map((at) => ({ level: at.level, file: at.file, value: at.value })),
    joined: s.joined,
    takes: s.takesWords,
    effect: s.effectWords,
    unit: s.unit,
    none: s.none,
    unset: s.unset,
    orNone: s.orNone,
    levels: [...s.levels],
    ...(s.setFor === undefined ? {} : { setFor: { kind: s.setFor.kind, name: s.setFor.name, known: s.setFor.known } }),
    advice: s.advice.map((a) => a.says),
    passed: s.passed === null ? null : { value: s.passed.value, why: s.passed.why },
  };
}

/** The setting by its key and value alone, which is how the index lists them. */
function brief(s: SettingView): JsonObject {
  return { key: s.key, name: s.name, section: s.section, value: s.value };
}

export const family: AssistantFamily = {
  name: "settings",
  tools: [
    {
      name: "settings_read",
      tier: "read",
      replay: "safe",
      at: "level",
      properties: { key: TEXT, find: TEXT },
      required: [],
      example: { key: "docs.searchHits" },
      async run(args, call) {
        const service = call.deps.services.settings;
        const reply = call.reply();
        if (service === undefined) return reply.line("not_given").fail();
        // The levels of a chat are read with the chat; the global level is the levels every chat shares.
        const chat = call.level === "chat" || call.level === "character" ? call.chat : null;
        const read = await service.read(call.scope.user, chat);
        const key = text(args.key);
        const find = text(args.find);
        const words = find.toLowerCase().split(/\s+/).filter((w) => w !== "");
        const matched = read.settings.filter((s) => {
          if (key !== "" && !s.key.startsWith(key) && s.pattern !== key) return false;
          const hay = `${s.key} ${s.name} ${s.about} ${s.section} ${s.group}`.toLowerCase();
          return words.every((w) => hay.includes(w));
        });
        // A level's file that cannot be read has its settings passed over: said wherever the settings are read.
        const problems = read.files.flatMap((f) => (f.problem === null ? [] : [{ level: f.level, file: f.file, problem: f.problem }]));
        if (matched.length === 0) return reply.line("settings_none", { key, find }).data({ chat: read.chat, problems });
        if (key === "" && find === "") return reply.line("settings_index", { n: matched.length }).data({ chat: read.chat, sections: read.sections.map((s) => ({ title: s.title, about: s.about })), settings: matched.map(brief), problems });
        return reply.line("settings_listed", { n: matched.length, one: matched.length === 1 }).data({ chat: read.chat, settings: matched.map(whole), problems });
      },
    },
    {
      name: "settings_set",
      tier: "write",
      at: "level",
      properties: { key: TEXT, value: ANY, none: YES_NO },
      required: ["key"],
      example: { key: "docs.searchHits", value: 12, level: "global" },
      async run(args, call) {
        const service = call.deps.services.settings;
        if (service === undefined) return call.reply().line("not_given").fail();
        return await refusing(call, async () => {
          const level = call.level ?? "global";
          const chat = level === "chat" || level === "character" ? call.chat : null;
          const key = text(args.key);
          const before = (await service.read(call.scope.user, chat)).settings.find((s) => s.key === key);
          const after = await service.write(call.scope.user, { level, chat, key, ...(Object.hasOwn(args, "value") ? { value: args.value ?? null } : {}), ...(args.none === true ? { none: true } : {}) });
          const now = after.settings.find((s) => s.key === key);
          const reply = call.reply().line("setting_set", { key, level, was: JSON.stringify(before?.value ?? null), now: JSON.stringify(now?.value ?? null), decided: now?.from == null ? "the default" : `the ${now.from} level`, effect: now?.effectWords ?? "" });
          reply.data({ key, level, chat, before: before?.value ?? null, setAtLevelBefore: before?.set.find((s) => s.level === level)?.value ?? null, after: now?.value ?? null, from: now?.from ?? null, effect: now?.effectWords ?? null, passed: now?.passed ?? null });
          // The page has no Undo of a setting: setting the old value back at the level is its way back.
          return receipt(reply, { changed: [`${level}:${key}`], changes: [] });
        });
      },
    },
    {
      name: "switches_read",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const { app } = call.deps;
        // The files are looked at first, as the page's read does, so a thing written in one is listed before the answer.
        const switches = await listSwitches(app.db, call.scope.user, await app.hooks.listFiles());
        const waiting = switches.filter((s) => s.state === "waiting").length;
        return call.reply().line("switches_read", { n: switches.length, one: switches.length === 1, waiting, any_waiting: waiting > 0 }).data({ switches: plain(switches) });
      },
    },
  ],
};
