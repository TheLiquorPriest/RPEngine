// The Assistant's `service` family: how RPE runs, as the Runtime page and the `rpe status` command say it. The tools call the very
// functions the page's routes call (`ServiceOps`, `src/app/service-routes.ts`, which the app area gives once its routes are made):
// how it runs, its log, its timings, and the builds it knows of as it knows them now. What the data folder and the database hold, and
// the Lumiverse RPE is set to, are the same service's; how its extension in Lumiverse stands is the door's own. Every tool here but one
// only reads; memory_free frees what RPE's memory can give back now, as the page's press does, on the user's word. Restarting RPE,
// stopping it and the Update itself are not tools: a text sends the user to the page or the command.

import type { ExtensionStatus } from "../../adapter/lumiverse/pipe-wire";
import type { ServiceOps } from "../../app";
import { oneOf, TEXT, WHOLE } from "../../iface/kit";
import type { AssistantFamily } from "../kit";
import { plain } from "../plain";
import { textOf, wholeOf } from "./yourfiles-support";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** How RPE runs, its log, its timings and what its folders hold, as the Runtime page's routes read them: given by the app area once its routes are made, and throws before then. */
    service: () => ServiceOps;
    /** How RPE's extension in Lumiverse last said it stands with RPE, as the extension's status route answers it: given by the door to Lumiverse. */
    extension: () => ExtensionStatus;
  }
}

const LEVELS = ["debug", "info", "warn", "error"] as const;

/** A moment in milliseconds since 1970, as the time it is. */
const timeOf = (ms: number): string => new Date(ms).toISOString();

/** The words one of the log's lines can be found by: its message, its area and what it carried. */
const hayOf = (line: { message: string; area: string | null; fields: unknown }): string => `${line.message} ${line.area ?? ""} ${JSON.stringify(line.fields)}`.toLowerCase();

export const family: AssistantFamily = {
  name: "service",
  tools: [
    {
      name: "service_status",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const ops = call.deps.services.service?.();
        const reply = call.reply();
        if (ops === undefined) return reply.line("unavailable").fail();
        const [how, standing] = await Promise.all([ops.how(), ops.standing()]);
        const extension = call.deps.services.extension?.();
        return reply
          .line("service_status", {
            version: how.build,
            runs: how.runs,
            service: how.unit !== null,
            unit: how.unit ?? "",
            since: timeOf(how.since),
            restart: how.restart,
            files: standing.data.files,
            oneFile: standing.data.files === 1,
            bytes: standing.data.bytes,
            database: standing.database.bytes,
            lumiverse: standing.lumiverse.url ?? "",
            extension: extension !== undefined,
            registered: extension?.registered === true,
            why: extension?.why ?? "",
          })
          .data(plain({ ...how, sinceAt: timeOf(how.since), ...standing, extension: extension ?? null }));
      },
    },
    {
      name: "service_log",
      tier: "read",
      replay: "safe",
      properties: { level: oneOf(LEVELS), area: TEXT, chat: TEXT, turn: TEXT, job: TEXT, words: TEXT, limit: WHOLE },
      required: [],
      example: { level: "warn", words: "refused" },
      async run(args, call) {
        const ops = call.deps.services.service?.();
        const reply = call.reply();
        if (ops === undefined) return reply.line("unavailable").fail();
        const level = LEVELS.find((l) => l === args.level);
        const ask = { level, area: textOf(args, "area"), chat: textOf(args, "chat"), turn: textOf(args, "turn"), job: textOf(args, "job") };
        const words = (textOf(args, "words") ?? "").toLowerCase().split(/\s+/).filter((w) => w !== "");
        const limit = Math.max(1, wholeOf(args, "limit") ?? call.settings.logLines);
        // Every kept line that meets the narrowing, the newest first, so that what more matched than is given can be said.
        const read = ops.log(ask);
        const matched = words.length === 0 ? read.lines : read.lines.filter((l) => words.every((w) => hayOf(l).includes(w)));
        const lines = matched.slice(0, limit).map((l) => ({ ...l, time: timeOf(l.at) }));
        if (lines.length === 0) return reply.line("service_log_none", { kept: read.kept }).data({ lines: [], kept: read.kept });
        const narrowed = Object.values(ask).some((v) => v !== undefined) || words.length > 0;
        return reply.line("service_log_listed", { n: lines.length, one: lines.length === 1, narrowed, kept: read.kept, more: matched.length - lines.length }).data(plain({ lines, kept: read.kept, matched: matched.length }));
      },
    },
    {
      name: "service_diagnostics",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { limit: WHOLE },
      required: [],
      example: { chat: "a-chat-id" },
      async run(args, call) {
        const ops = call.deps.services.service?.();
        const reply = call.reply();
        if (ops === undefined) return reply.line("unavailable").fail();
        const chat = call.chat ?? "";
        const limit = Math.max(1, wholeOf(args, "limit") ?? call.settings.logLines);
        const read = ops.log({ chat, level: "warn" });
        const lines = read.lines.slice(0, limit).map((l) => ({ ...l, time: timeOf(l.at) }));
        const timings = await ops.timings(call.scope.user, { chat });
        const fields = { chat, turns: timings.turns, oneTurn: timings.turns === 1, timed: timings.turns > 0 };
        const answered = lines.length === 0 ? reply.line("service_diagnostics_clear", fields) : reply.line("service_diagnostics", { ...fields, n: lines.length, one: lines.length === 1, more: read.lines.length - lines.length });
        return answered.data(plain({ chat, name: await call.deps.chatName(chat), log: { lines, kept: read.kept, matched: read.lines.length }, timings }));
      },
    },
    {
      name: "update_check",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const ops = call.deps.services.service?.();
        const reply = call.reply();
        if (ops === undefined) return reply.line("unavailable").fail();
        const builds = ops.builds();
        const newer = (builds.disk !== null && builds.disk !== builds.running) || (builds.extension !== null && builds.extension !== builds.running);
        return reply.line(newer ? "update_newer" : "update_none", { running: builds.running, words: builds.words }).data(plain({ newer, ...builds }));
      },
    },
    {
      name: "memory_free",
      tier: "write",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const ops = call.deps.services.service?.();
        const reply = call.reply();
        if (ops === undefined) return reply.line("unavailable").fail();
        const freed = ops.free();
        return reply.line("memory_freed", { ms: freed.ms, before: freed.before.holds, after: freed.after.holds, heapBefore: freed.before.heap.used, heapAfter: freed.after.heap.used }).data(plain(freed));
      },
    },
  ],
};
