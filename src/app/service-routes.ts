// The `service` group's routes of the application's own (plan §4.4): how RPE's service stands. Those a page
// reads and the status anyone may ask are the app's (`appRoutes`); here are the Runtime page's: how RPE runs and since when, where it
// listens, a restart for what holds only at a restart, its own log lines, and how long turns and their parts take; and the owner's
// command line's, answered on its socket alone, and the extension's. What the Runtime page's routes read is held in `serviceOps`
// (how RPE runs, its log, its timings, and what the data folder and the database hold), which the Assistant's tools call as the routes do.

import { stat } from "node:fs/promises";
import { walk } from "./archive";
import type { App } from "./app";
import { buildsStatus, restartState } from "./app";
import { COMMAND_PATHS } from "./command-routes";
import { appliedMigrations } from "./migrations";
import { type Infer, route, shape } from "./routes";
import { freeNow, type MemoryFigures, memoryHeld } from "./service-memory";
import { acrossTurns, type TurnTimes } from "./service-timings";
import { type BuildsStatus, updateRoom } from "./update";

/** Where the extension says a new app file has arrived (the extension's road, open to the extension's key alone). */
export const ARRIVED_PATH = "/api/v1/ext/arrived";

/** What the composition gives the service routes of the turn lane: the latest turns' moments of a chat, or of all chats, newest first. */
export type TurnsTimed = (user: string, chat: string | null, limit: number) => Promise<TurnTimes[]>;

const T = shape.text();
const N = shape.number();
const level = shape.oneOf("debug", "info", "warn", "error");

const figures = {
  holds: shape.field(N, "The process's resident size now: what it holds in the machine's memory."),
  heap: shape.field(shape.object({ used: N, total: N }), "The engine's heap: what its objects take, and the heap's whole size with its free room."),
  outside: shape.field(N, "What the heap's objects own outside it: the text of long strings and the bytes of buffers."),
  buffers: shape.field(N, "Of what is outside the heap, the bytes of buffers."),
  allocator: shape.field(N, "What the allocator outside the heap holds from the system, freed memory it has not given back yet among it."),
};

const memoryFiguresShape = shape.named("MemoryFigures", "The process's own memory figures, in bytes: its resident size, the engine's heap, what the heap's objects own outside it, and what the allocator holds.", shape.object(figures));

const memory = shape.named(
  "ServiceMemory",
  "What RPE holds now, in bytes: the process's own figures, its highest resident size, its worker threads, what RPE and its harness keep that can grow with play, by name, and what the kernel counts against its service's limit with that limit.",
  shape.object({
    ...figures,
    peak: shape.field(N, "The most it has held since it started."),
    threads: shape.field(N, "Worker threads running now, each a runtime of its own (about 40 MB in the built app); one with nothing to do ends after workers.idleSeconds."),
    kept: shape.field(
      shape.list(shape.named("KeptCount", "A thing RPE or its harness keeps in memory: its name, how many, and the characters of text they hold where that is counted.", shape.object({ name: T, count: N, chars: shape.nullable(N) }))),
      "What RPE and its harness keep in memory that can grow with play, each by its name: how many, and the characters of text they hold where that is counted (null where it is not).",
    ),
    service: shape.field(
      shape.nullable(shape.object({ holds: N, peak: shape.nullable(N), limit: shape.nullable(N) })),
      "What the kernel counts against the service's limit now and at its highest (it takes in the pages of the files RPE wrote that the system keeps in memory, which it gives back before the limit is reached), and the limit, the unit's MemoryMax (null: none); null where RPE does not run as a service, or the count cannot be read.",
    ),
  }),
);

const howRuns = shape.named(
  "ServiceHow",
  "How RPE runs now: under its service (the unit's name) or started by hand, since when, the addresses it listens on, the build it runs, whether its service put the known-good copy back, where a restart stands, the memory it holds, and the room an update needs.",
  shape.object({
    runs: shape.field(shape.oneOf("service", "by hand"), "Under RPE's own service unit, which starts it again when it exits, or started by hand, which nothing starts again."),
    unit: shape.field(shape.nullable(T), "The service unit's name, where it runs as one."),
    since: shape.field(N, "When this process started, in milliseconds since 1970."),
    listens: shape.field(shape.list(T), "The addresses it answers on: the one set for it, and this machine's loopback, which its extension reaches it by."),
    build: shape.field(T, "The build this process runs."),
    fellBack: shape.field(shape.nullable(T), "What the service's pre-start step did when a build swapped in did not come up, in words; null where it did nothing."),
    restart: restartState,
    memory,
    room: shape.field(
      shape.named("UpdateRoom", "The room an update needs, in bytes: one copy of the database with its log (its check starts the new build on one, and the start after the swap takes one before its migrations, never both at once), and what the data folder's disk has free.", shape.object({ needed: N, free: N })),
      "The room an update needs on the data folder's disk, and what it has free now.",
    ),
  }),
);

const logLine = shape.object({
  at: shape.field(N, "When it was said, in milliseconds since 1970."),
  level,
  message: T,
  area: shape.field(shape.nullable(T), "The area that said it, where it named one."),
  chat: shape.nullable(T),
  turn: shape.nullable(T),
  job: shape.nullable(T),
  fields: shape.field(shape.json(), "Every field it carried, with each secret hidden."),
});

const partTime = shape.object({
  part: T,
  turns: shape.field(N, "How many of the turns taken in it was seen in."),
  median: shape.field(N, "The middle time, in milliseconds."),
  slowest: N,
  latest: shape.field(N, "The newest turn's, in milliseconds."),
});

const serviceLogReply = shape.named("ServiceLog", "RPE's own newest log lines.", shape.object({ lines: shape.list(logLine), kept: shape.field(N, "How many lines RPE keeps at most (`service.logLines`).") }));
const serviceTimingsReply = shape.named("ServiceTimings", "Each part of a turn and how long it took across the latest turns.", shape.object({ turns: shape.field(N, "How many turns were taken in."), parts: shape.list(partTime) }));

/** What narrows the log: a line must meet every one that is given; `level` is that level and the worse. */
export interface ServiceLogAsk {
  area?: string | undefined;
  chat?: string | undefined;
  turn?: string | undefined;
  job?: string | undefined;
  level?: "debug" | "info" | "warn" | "error" | undefined;
  /** At most this many; every one kept when left out. */
  limit?: number | undefined;
}

/** What the app's own files hold of how it stands, beyond how it runs: no route answers it whole (the command line's `rpe status` prints it). */
export interface ServiceStanding {
  /** What RPE's data folder holds, links not followed: how many files and how many bytes. */
  data: { folder: string; files: number; bytes: number };
  database: {
    file: string;
    /** The database file and its log, in bytes; 0 where it is not there. */
    bytes: number;
    /** Each area's tables, at the newest migration applied. */
    tables: { area: string; version: number }[];
    /** What the migrations did when RPE started, in order. */
    ranAtStart: { area: string; version: number; name: string | null }[];
    /** The copy of the database taken before them; null where none was needed. */
    copy: string | null;
  };
  /** The Lumiverse and the user RPE is set to. */
  lumiverse: { url: string | null; user: string | null };
}

/** How RPE runs, its log and its timings as the Runtime page's routes answer them, and what the app's folders hold of how it stands. */
export interface ServiceOps {
  how(): Promise<Infer<typeof howRuns>>;
  log(ask: ServiceLogAsk): Infer<typeof serviceLogReply>;
  timings(user: string, ask: { chat?: string | undefined; limit?: number | undefined }): Promise<Infer<typeof serviceTimingsReply>>;
  /** The builds that meet at RPE as it knows them now: no file is read, so nothing is restarted onto. */
  builds(): BuildsStatus;
  standing(): Promise<ServiceStanding>;
  /** "Free what can be freed now": a full collection of the engine's heap, with the memory outside it freed too, and the process's figures before and after. */
  free(): { before: MemoryFigures; after: MemoryFigures; ms: number };
}

export function serviceOps(at: Pick<App, "builds" | "version" | "config" | "listening" | "serviceLog" | "now" | "workers" | "index" | "kept" | "paths" | "pg" | "db" | "migrated">, turns?: TurnsTimed): ServiceOps {
  const { builds } = at;
  const started = at.now() - process.uptime() * 1000;
  const size = async (file: string): Promise<number> => await stat(file).then((s) => s.size, () => 0);
  return {
    async how() {
      const runs = await builds.runs();
      const listening = at.listening();
      return {
        runs: runs.service ? ("service" as const) : ("by hand" as const),
        unit: runs.unit,
        since: started,
        listens: listening === null ? [] : [...new Set([listening.url, listening.loopback])],
        build: at.version,
        fellBack: runs.fellBack,
        restart: builds.status().restart,
        memory: await memoryHeld(at.workers.running + at.index.threads, runs.service, at.kept.read()),
        room: await updateRoom(at.paths.root),
      };
    },
    log: (ask) => ({ lines: at.serviceLog.lines({ ...ask, limit: Math.min(ask.limit ?? at.config.service.logLines, at.config.service.logLines) }), kept: at.config.service.logLines }),
    async timings(user, ask) {
      const most = at.config.service.timingsTurns;
      const taken = turns === undefined ? [] : await turns(user, ask.chat ?? null, Math.min(ask.limit ?? most, most));
      return { turns: taken.length, parts: acrossTurns(taken) };
    },
    builds: () => builds.status(),
    async standing() {
      const found = await walk(at.paths.root);
      const tables = [...(await appliedMigrations(at.db))].map(([area, versions]) => ({ area, version: Math.max(...versions) }));
      const pgSize = await at.db.get<{ bytes: number }>("SELECT pg_database_size(current_database()) AS bytes").catch(() => null);
      return {
        data: { folder: at.paths.root, files: found.length, bytes: found.reduce((n, f) => n + f.bytes, 0) },
        database: {
          file: at.pg.status().transport === "unix-socket" ? (at.pg.handle.socketDir ?? at.paths.database) : at.pg.handle.database,
          bytes: pgSize?.bytes ?? ((await size(at.paths.database)) + (await size(`${at.paths.database}-wal`))),
          tables,
          ranAtStart: at.migrated.applied.map((a) => ({ area: a.area, version: a.version, name: a.name })),
          copy: at.migrated.backup,
        },
        lumiverse: { url: at.config.lumiverse.url, user: at.config.lumiverse.user },
      };
    },
    free: freeNow,
  };
}

export function serviceRoutes(at: Pick<App, "builds" | "version" | "config" | "listening" | "serviceLog" | "now" | "workers" | "index" | "kept" | "paths" | "db" | "pg" | "migrated">, turns?: TurnsTimed, ops: ServiceOps = serviceOps(at, turns)) {
  const { builds } = at;
  return [
    route({
      method: "POST",
      path: ARRIVED_PATH,
      access: "extension",
      group: "service",
      does: "The extension's word that a new app file has arrived, with the hash stated for it, answered at once: after the answer RPE reads the source it was set up from, takes the build only when every file matches, starts it for real on a scratch copy of its data, and swaps onto it once no turn or job runs; the Runtime page shows each stage.",
      body: shape.object({ hash: shape.optional(shape.text(), "The hash stated for the new app file, as the build states it (the hash of its statement of its files).") }),
      reply: shape.named("Arrived", "Whether RPE took the word in hand, and what it does, in words.", shape.object({ taken: shape.field(shape.yesNo(), "Whether RPE took the word in hand: it runs as its installed copy and a hash was stated, so it checks the build after this answer."), words: shape.field(T, "What RPE does, or why it takes nothing.") })),
      handle: ({ body }) => builds.receive(body.hash ?? null),
    }),
    route({
      method: "GET",
      path: COMMAND_PATHS.busy,
      access: "command",
      group: "service",
      does: "How many turns and jobs run now: what a later `rpe up` waits to be none before it restarts RPE's service.",
      reply: shape.named("Busy", "The turns and jobs running now.", shape.object({ busy: shape.field(shape.number(), "How many turns and jobs run now.") })),
      handle: async () => ({ busy: await builds.busy() }),
    }),
    route({
      method: "GET",
      path: "/api/v1/service",
      access: "page",
      group: "service",
      does: "How RPE runs: under its service or by hand, since when, where it listens, its build, whether its service put the known-good copy back, and the memory it holds now against its service's limit.",
      reply: howRuns,
      handle: () => ops.how(),
    }),
    route({
      method: "POST",
      path: "/api/v1/service/memory/free",
      access: "page",
      group: "service",
      does: "\"Free what can be freed now\": a full collection of the engine's heap, with the memory outside it freed too, and the process's figures before and after. Where they fall far, the engine was slow to collect; where they do not, something holds the memory.",
      reply: shape.named("MemoryFreed", "The process's figures before and after a full collection, and how long it took in milliseconds.", shape.object({ before: memoryFiguresShape, after: memoryFiguresShape, ms: N })),
      handle: () => ops.free(),
    }),
    route({
      method: "POST",
      path: "/api/v1/service/restart",
      access: "page",
      group: "service",
      does: "Restarts RPE for the values that hold only at a restart, once no turn and no job runs, as \"Update now\" restarts; says it waits while they run, and, run by hand, that it cannot.",
      reply: buildsStatus,
      handle: ({ auth }) => builds.restartHere(auth.credential?.madeBy === "extension"),
    }),
    route({
      method: "GET",
      path: "/api/v1/service/log",
      access: "page",
      group: "service",
      does: "RPE's own newest log lines, newest first, each with its level, time, area and the chat, turn or job it names, no secret in any; those of one area, chat, turn or job, or of one level and worse, when asked.",
      query: {
        area: shape.optional(T, "Only the lines of this area."),
        chat: shape.optional(T, "Only the lines that name this chat."),
        turn: shape.optional(T, "Only the lines that name this turn."),
        job: shape.optional(T, "Only the lines that name this job."),
        level: shape.optional(level, "Only this level and the worse."),
        limit: shape.optional(shape.whole({ least: 1 }), "At most this many; every one kept (`service.logLines`) when left out."),
      },
      reply: serviceLogReply,
      handle: ({ query }) => ops.log(query),
    }),
    route({
      method: "GET",
      path: "/api/v1/service/timings",
      access: "page",
      group: "service",
      does: "How long the parts of a turn took across the latest turns of a chat, or of all chats: for each part, how many turns it was seen in, the middle time, the slowest and the latest.",
      query: { chat: shape.optional(T, "Only this chat's turns; every chat's when left out."), limit: shape.optional(shape.whole({ least: 1 }), "How many of the latest turns; `service.timingsTurns` when left out, and at most that.") },
      reply: serviceTimingsReply,
      handle: ({ user, query }) => ops.timings(user, query),
    }),
  ] as const;
}
