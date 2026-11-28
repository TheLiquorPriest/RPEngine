// What the two files of the Assistant's `yourfiles` family share (`yourfiles.ts`, `yourfiles-standing.ts`): the service the Files page's
// routes call, reached through the app's hooks; how a refusal of that service is said; and small readers of a call's arguments. It
// is no family of its own (it exports no `family`).

import { createHash } from "node:crypto";
import type { JsonObject } from "rp-harness/contract";
import { RouteError } from "../../app";
import type { Reply } from "../../iface/kit";
import type { TreeFileEntry } from "../../tree/catalog";
import type { YourFiles } from "../../tree/service";
import type { AssistantCall } from "../kit";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The Files page's work as functions (`src/tree/service.ts`), which the tree area gives once its routes are made; throws before then. */
    yourfiles: () => YourFiles;
  }
}

/** The text an argument holds; none where it is not text. */
export function textOf(args: JsonObject, name: string): string | undefined {
  const value = args[name];
  return typeof value === "string" ? value : undefined;
}

/** The whole number an argument holds; none where it is not one. */
export function wholeOf(args: JsonObject, name: string): number | undefined {
  const value = args[name];
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** Whether an argument is true. */
export function flagOf(args: JsonObject, name: string): boolean {
  return args[name] === true;
}

/** What a refusal of the service says, as the family's lines say it: a file that changed underneath (or is gone) with the hash it has now, any other in RPE's words. */
function refused(call: AssistantCall, error: RouteError): Reply {
  const reply = call.reply();
  if (error.status === 409 && Object.hasOwn(error.fields, "hash")) {
    const hash = error.fields.hash;
    if (typeof hash === "string") return reply.line("file_changed", { words: error.message, hash }).data({ hash }).fail();
    return reply.line("file_gone", { words: error.message }).data({ hash: null }).fail();
  }
  return reply.line("refused", { words: error.message, status: error.status }).fail();
}

/**
 * Runs a tool's work on the service the Files page's routes call. The service refuses in words (a `RouteError`: a stale hash, a file
 * that is there, a folder that holds files), and those are said to the model as the answer; any other throw is a fault, which the kit
 * answers and logs.
 */
export async function acting(call: AssistantCall, work: (files: YourFiles) => Promise<Reply>): Promise<Reply> {
  const files = call.deps.services.yourfiles?.();
  if (files === undefined) return call.reply().line("unavailable").fail();
  try {
    return await work(files);
  } catch (error) {
    if (!(error instanceof RouteError)) throw error;
    return refused(call, error);
  }
}

/** What RPH found wrong in a file, each with its line where it has one. */
export function problemsOf(entry: TreeFileEntry | null): JsonObject[] {
  return (entry?.problems ?? []).map((p): JsonObject => (p.line === undefined ? { message: p.message } : { line: p.line, message: p.message }));
}

/** A file as a list gives it: what the model needs of its entry, without the rest. */
export function slimEntry(entry: TreeFileEntry): JsonObject {
  return {
    kind: entry.kind,
    bytes: entry.bytes,
    applies: entry.applies,
    editable: entry.editable,
    off: entry.off,
    ...(entry.item === null ? {} : { item: entry.item }),
    ...(entry.replacedBy === null ? {} : { replacedBy: entry.replacedBy }),
    ...(entry.shipped === null ? {} : { shipped: entry.shipped }),
    ...(entry.defaultChanged === null ? {} : { defaultChanged: entry.defaultChanged }),
    ...(entry.held === undefined || entry.held === null ? {} : { held: entry.held }),
    ...(problemsOf(entry).length === 0 ? {} : { problems: problemsOf(entry) }),
    ...(entry.pinnedFor === undefined || entry.pinnedFor.length === 0 ? {} : { pinnedFor: entry.pinnedFor.map((p) => ({ agent: p.agent, level: p.level })) }),
  };
}

/** The hash a file has once `text` is written whole: the SHA-256 of its bytes, as a read gives it. */
export function hashOfText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
