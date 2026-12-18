// The Settings page's routes in the preview: a few invented settings, in the shape RPE's route answers,
// kept in memory while the preview runs. A write sets the value at its level, `~` sets none there, and taking
// a key away leaves its default (the stand-in keeps no farther level's value under it). A value a
// setting does not take is refused, as RPE refuses it. Every chat is served the same settings.

import type { SettingsReply, SettingsWrite, SettingView } from "../../../src/shared/api";
import type { JsonValue } from "../../../src/shared/json";

const answer = (status: number, body: unknown): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** One invented setting, its value its default, set at no level. */
function setting(key: string, name: string, about: string, section: string, group: string, value: JsonValue, takes: SettingView["takes"], takesWords: string, levels: SettingView["levels"]): SettingView {
  return { key, pattern: key, name, about, section, group, unit: null, effect: "turn", effectWords: "from the next turn", row: null, value, default: value, from: null, file: null, set: [], joined: false, takes, takesWords, none: null, unset: null, orNone: false, levels, advice: [], passed: null };
}

let reply: SettingsReply = {
  chat: null,
  sections: [
    { title: "Turns", about: "How far a turn's agents may go." },
    { title: "Updates", about: "How RPE takes a new build." },
  ],
  files: [
    { level: "global", file: "settings/global.yml", problem: null },
    { level: "chat", file: "settings/chat.yml", problem: null },
  ],
  settings: [
    setting("engine.maxEditOps", "Operations per edit", "How many changes one edit takes.", "Turns", "Limits", 64, { type: "whole", least: 1 }, "a positive integer", ["global", "chat"]),
    setting("taps.maxThingsPerFix", "Things per move", "How many things to move together.", "Turns", "Limits", 50, { type: "whole", least: 1 }, "a positive integer", ["global", "chat"]),
    setting("things.maxTidyFindings", "Tidy findings", "How many findings a run shows.", "Turns", "Limits", 20, { type: "whole", least: 1 }, "a positive integer", ["global", "chat"]),
    setting("limits.turn.calls", "Calls in a turn across all agents", "How many model calls a turn's agents make in all.", "Turns", "Limits", 200, { type: "whole", least: 0 }, "a whole number, 0 or more", ["global", "chat"]),
    setting("reply.streamAnyway", "Stream the reply anyway", "Shows the reply as it is written, even where the chat's connection holds it back.", "Turns", "The reply", false, { type: "yesNo" }, "yes or no", ["global", "chat"]),
    setting("update.restart", "Restart onto a new build", "RPE restarts by itself onto a new app file the extension brings, once no turn or job runs.", "Updates", "Restart", true, { type: "yesNo" }, "yes or no", ["global"]),
  ],
  facts: [],
  unread: [],
};

/** Whether `setting` takes `value`. */
function takes(setting: SettingView, value: JsonValue): boolean {
  const t = setting.takes;
  if (t.type === "whole") return typeof value === "number" && Number.isInteger(value) && value >= t.least && value <= (t.most ?? Infinity);
  if (t.type === "number") return typeof value === "number" && value >= (t.least ?? -Infinity) && value <= (t.most ?? Infinity);
  if (t.type === "oneOf") return typeof value === "string" && t.values.includes(value);
  if (t.type === "yesNo") return typeof value === "boolean";
  if (t.type === "texts") return Array.isArray(value) && value.every((v) => typeof v === "string");
  return typeof value === "string" && value.trim() !== "";
}

/** The stand-in's answer to `/api/v1/settings`. */
export async function settingsAnswer(request: Request, url: URL): Promise<Response> {
  if (request.method === "GET") return answer(200, { ...reply, chat: url.searchParams.get("chat") || null });
  if (request.method !== "PUT") return answer(405, { error: `RPE has no ${request.method} ${url.pathname}.` });
  const body = await request.json().then((sent: SettingsWrite | null) => (sent === null ? null : { ...sent, chat: sent.chat ?? null, value: sent.value ?? null }), () => null);
  if (body === null || typeof body.key !== "string") return answer(400, { error: 'Send {"level": "global" or "chat", "chat": "<its id>", "key": "<the setting>", "value": …}: null takes the key away at that level, and "none": true sets ~.' });
  const setting = reply.settings.find((s) => s.key === body.key);
  if (setting === undefined) return answer(400, { error: `RPE reads no setting "${body.key}".` });
  if (body.level === "shipped") return answer(400, { error: "The shipped file is never written: set the value at the global level, or a chat's." });
  if (!setting.levels.includes(body.level)) return answer(400, { error: `${body.key} is read from the ${setting.levels.join(" and ")} level alone.` });
  if (body.none && !setting.orNone) return answer(400, { error: `${body.key} takes no ~: it takes ${setting.takesWords}.` });
  if (!body.none && body.value !== null && !takes(setting, body.value)) return answer(400, { error: `${body.key} takes ${setting.takesWords}.` });
  const file = reply.files.find((f) => f.level === body.level)?.file ?? null;
  const next: SettingView = body.none ? { ...setting, value: null, from: body.level, file } : body.value === null ? { ...setting, value: setting.default, from: null, file: null } : { ...setting, value: body.value, from: body.level, file };
  reply = { ...reply, settings: reply.settings.map((s) => (s.key === body.key ? { ...next, passed: null } : s)) };
  return answer(200, { ...reply, chat: body.chat });
}
