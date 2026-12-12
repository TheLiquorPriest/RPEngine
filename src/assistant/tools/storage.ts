// The Assistant's `storage` family: what the Storage page does, as tools that call the very functions the page's routes call: what RPE
// keeps by kind, by chat and by note (`StorageService`, `src/tree/storage-service.ts`, which the tree area gives); what a prune would
// take, said first as a plan that stands for exactly those places, and then taken on that plan alone (the same function, with the plan);
// and the backups folder, what a backup made now would hold, and making one (`BackupOps`, `src/app/backups-route.ts`, which the app
// area gives). A tool that takes something away or takes room says in its text that the user is asked first; the plan is the route's own,
// so a tree that has changed since it was made is refused in RPE's words and nothing is taken. Putting a backup back is not a tool.

import type { BackupOps } from "../../app";
import { oneOf, type Reply, TEXT, WHOLE } from "../../iface/kit";
import type { PruneItem, PruneWhat } from "../../tree/prune";
import type { StorageService } from "../../tree/storage-service";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { plain } from "../plain";
import { refusing } from "../refused";
import { textOf, wholeOf } from "./yourfiles-support";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The Storage page's work as functions (`src/tree/storage-service.ts`), which the tree area gives once its routes are made; throws before then. */
    storage: () => StorageService;
    /** The backups folder's and the backups' work as functions (`src/app/backups-route.ts`), which the app area gives once its routes are made; throws before then. */
    backups: () => BackupOps;
  }
}

const BY = ["kinds", "chats", "notes"] as const;

/** What a prune may take, as the page's route names it. */
const PRUNE_WHATS: readonly PruneWhat[] = ["turns", "sessions", "chat", "rows", "derived", "suggestions", "versions", "backup", "closed-sessions", "workspace", "job-sessions", "empty-folders", "tidy"];
const PRUNE_ONLY: readonly PruneWhat[] = PRUNE_WHATS.filter((w) => w !== "tidy");

/** A moment in milliseconds since 1970, as the time it is; none where there was none. */
const timeOf = (ms: number | null): string => (ms === null ? "" : new Date(ms).toISOString());

/** Runs a tool's work on the Storage page's service; where RPE gave none, that is said, and a refusal of the service is said in its words. */
async function storing(call: AssistantCall, work: (storage: StorageService) => Promise<Reply>): Promise<Reply> {
  const storage = call.deps.services.storage?.();
  if (storage === undefined) return call.reply().line("unavailable").fail();
  return await refusing(call, () => work(storage));
}

/** Runs a tool's work on the backups' service. */
async function backing(call: AssistantCall, work: (backups: BackupOps) => Promise<Reply>): Promise<Reply> {
  const backups = call.deps.services.backups?.();
  if (backups === undefined) return call.reply().line("unavailable").fail();
  return await refusing(call, () => work(backups));
}

/** What a prune took, by the kind of place, as a receipt names it. */
function tookOf(items: readonly PruneItem[]): string[] {
  const by = new Map<string, number>();
  for (const item of items) by.set(item.kind, (by.get(item.kind) ?? 0) + 1);
  return [...by].map(([kind, n]) => `${kind}:${n}`);
}

/** How many closed sessions Closed sessions kept keeps, where the plan goes by it, as the fields of the family's lines. */
function keptOf(answer: { sessionsKept: number | null }): { keptSaid: boolean; kept: number; oneKept: boolean } {
  return { keptSaid: answer.sessionsKept !== null, kept: answer.sessionsKept ?? 0, oneKept: answer.sessionsKept === 1 };
}

/** What a plan or a prune names, as the fields of the family's lines. */
function countsOf(answer: { items: readonly PruneItem[]; files: number; bytes: number; sessionsKept: number | null }): { n: number; one: boolean; files: number; oneFile: boolean; bytes: number; keptSaid: boolean; kept: number; oneKept: boolean } {
  return { n: answer.items.length, one: answer.items.length === 1, files: answer.files, oneFile: answer.files === 1, bytes: answer.bytes, ...keptOf(answer) };
}

export const family: AssistantFamily = {
  name: "storage",
  tools: [
    {
      name: "storage_read",
      tier: "read",
      replay: "safe",
      properties: { by: oneOf(BY), chat: TEXT, limit: WHOLE, after: TEXT },
      required: [],
      example: { by: "kinds" },
      async run(args, call) {
        return await storing(call, async (storage) => {
          const by = BY.find((b) => b === args.by) ?? "kinds";
          const reply = call.reply();
          const user = call.scope.user;
          if (by === "kinds") {
            const read = await storage.kinds(user);
            return reply.line("storage_kinds", { n: read.kinds.length, pruned: timeOf(read.lastPrune), tidied: timeOf(read.lastTidy?.at ?? null) }).data(plain(read));
          }
          if (by === "chats") {
            const page = await storage.chats(user, { limit: wholeOf(args, "limit"), after: textOf(args, "after") });
            const n = page.chats.length;
            return reply.line(n === 0 ? "storage_chats_none" : "storage_chats", { n, one: n === 1, more: page.next !== null && page.next !== undefined }).data(plain(page));
          }
          const chat = textOf(args, "chat") ?? call.scope.chat;
          if (chat === undefined || chat.trim() === "") return reply.line("storage_chat_needed").fail();
          const notes = await storage.notes(user, { chat, limit: wholeOf(args, "limit") });
          const largest = notes.largest.length;
          const rewritten = notes.rewritten.length;
          if (largest === 0 && rewritten === 0) return reply.line("storage_notes_none", { chat }).data(plain({ chat, ...notes }));
          return reply.line("storage_notes", { chat, largest, oneLargest: largest === 1, rewritten, oneRewritten: rewritten === 1 }).data(plain({ chat, ...notes }));
        });
      },
    },
    {
      name: "storage_plan",
      tier: "read",
      replay: "safe",
      properties: { what: oneOf(PRUNE_WHATS), chat: TEXT, name: TEXT },
      required: ["what"],
      example: { what: "tidy" },
      async run(args, call) {
        return await storing(call, async (storage) => {
          const reply = call.reply();
          const what = PRUNE_WHATS.find((w) => w === args.what);
          if (what === undefined) return reply.line("storage_what_needed", { whats: PRUNE_WHATS.join(", ") }).fail();
          const answer = await storage.prune(call.scope.user, { what, chat: textOf(args, "chat"), name: textOf(args, "name") });
          if (answer.items.length === 0) return reply.line("storage_planned_empty", { what, ...keptOf(answer) }).data(plain(answer));
          return reply.line("storage_planned", { what, ...countsOf(answer), plan: answer.plan, tidy: what === "tidy" }).data(plain(answer));
        });
      },
    },
    {
      name: "storage_tidy",
      tier: "write",
      properties: { plan: TEXT },
      required: ["plan"],
      example: { plan: "a-plan-from-storage_plan" },
      async run(args, call) {
        return await storing(call, async (storage) => {
          const reply = call.reply();
          const plan = textOf(args, "plan");
          if (plan === undefined || plan.trim() === "") return reply.line("storage_plan_needed", { tidy: true }).fail();
          const answer = await storage.prune(call.scope.user, { what: "tidy", plan });
          return receipt(reply.line("storage_tidied", countsOf(answer)).data(plain(answer)), { changed: tookOf(answer.items), changes: [] });
        });
      },
    },
    {
      name: "storage_prune",
      asks: true,
      tier: "write",
      properties: { what: oneOf(PRUNE_ONLY), chat: TEXT, name: TEXT, plan: TEXT },
      required: ["what", "plan"],
      example: { what: "turns", chat: "a-chat-id", plan: "a-plan-from-storage_plan" },
      async run(args, call) {
        return await storing(call, async (storage) => {
          const reply = call.reply();
          const what = PRUNE_ONLY.find((w) => w === args.what);
          if (what === undefined) return reply.line("storage_what_needed", { whats: PRUNE_ONLY.join(", ") }).fail();
          const plan = textOf(args, "plan");
          if (plan === undefined || plan.trim() === "") return reply.line("storage_plan_needed", { tidy: false }).fail();
          const answer = await storage.prune(call.scope.user, { what, chat: textOf(args, "chat"), name: textOf(args, "name"), plan });
          return receipt(reply.line("storage_pruned", { what, ...countsOf(answer) }).data(plain(answer)), { changed: tookOf(answer.items), changes: [] });
        });
      },
    },
    {
      name: "backups_list",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await backing(call, async (backups) => {
          const [listed, next] = await Promise.all([backups.list(), backups.plan()]);
          const n = listed.items.length;
          const fields = { n, one: n === 1, name: next.name, database: next.database, files: next.files, oneFile: next.files === 1, bytes: next.bytes, skipped: next.skipped.length };
          return call.reply().line(n === 0 ? "backups_none" : "backups_listed", fields).data(plain({ ...listed, next }));
        });
      },
    },
    {
      name: "backup_make",
      tier: "write",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await backing(call, async (backups) => {
          const made = await backups.make();
          const reply = call.reply().line("backup_made", { name: made.name, bytes: made.bytes, files: made.files, oneFile: made.files === 1, skipped: made.skipped.length }).data(plain(made));
          return receipt(reply, { changed: [`backup:${made.name}`], changes: [] });
        });
      },
    },
  ],
};
