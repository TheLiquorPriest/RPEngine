// Patch 4.13 #57: an interrupted Assistant write has exactly one outcome, even when its
// answer never reached the thread. Exercise the real queue, tool calls, restart and record reads.

import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import type { JsonObject } from "rp-harness/contract";
import type { Answer } from "rp-harness/testing/rig";
import type { ApiRoutes } from "../../src/shared/api";
import { storyAt } from "../../src/story/path";
import { StoryRecord } from "../../src/story/record";
import { world } from "../iface/rig";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "./bed";

type Talk = ApiRoutes["POST /api/v1/talks"]["reply"];
type Read = ApiRoutes["GET /api/v1/talks/:talk"]["reply"];
const beat = "Wren crossed the ferry bridge.";
const use = (name: string, args: JsonObject, id: string): Exclude<Answer, Function> => ({ pieces: [{ call: "tool_use", args: { name, args }, id }] });
const say = (text: string): Exclude<Answer, Function> => ({ pieces: [{ text }], end: "stop" });

async function answered(b: TurnBed, id: string, text: string): Promise<Read> {
  return b.until(text, async () => {
    const { body } = await b.page<Read>("GET", `/api/v1/talks/${id}`);
    return body.talk.run === null && body.entries.some((e) => e.kind === "agent" && e.text.includes(text)) ? body : null;
  });
}

for (const tool of ["story_record", "world_apply"] as const) {
  for (const cut of ["before commit", "before acknowledgement", "after acknowledgement"] as const) {
    test(`${tool}: ${cut}, recover twice and continue after restart`, async () => {
      const b = await openTurnBed({ answers: [], off: ["rules/unsourced"] });
      try {
        await playsWorld(b, world());
        const posting = tool === "world_apply";
        const initial = b.turns.store.user(USER).headState(CHAT).state.world.accounts.acct_wren;
        const operation: JsonObject = posting
          ? { op: "pay", who: "wren", to: "bram", amount: 3, for: "ferry", source: { from: "player" } }
          : { op: "beat", text: beat, source: { from: "player" } };
        const write = (id: string) => use(tool, { operations: [operation] }, id);
        const queue = b.app.writes;
        const run = queue.run.bind(queue);
        let inTransaction: number[] = [];
        queue.run = async <T>(work: (db: Database) => T, label?: string): Promise<T> => {
          if (label !== tool) return run(work, label);
          queue.run = run;
          const result = await run((db) => {
            const value = work(db);
            inTransaction = db.query<{ change: number }, []>("SELECT change FROM talk_change ORDER BY change").all().map((r) => r.change);
            if (cut === "before commit") throw new Error("Interrupted inside transaction");
            return value;
          }, label);
          if (cut === "before acknowledgement") throw new Error("Interrupted after COMMIT");
          return result;
        };
        const hold = b.model.gate();
        b.model.add(write("first"), { pieces: [{ hold }, { text: "Not sent." }] });
        const opened = await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: "Settle the crossing." });
        const id = opened.body.talk.id;
        await b.until("the request after the interrupted write", () => b.model.requests.length >= 2);
        const firstResult = b.model.requests[1]!.messages.findLast((m) => m.role === "toolResult");
        expect(firstResult?.isError).toBe(cut !== "after acknowledgement");
        expect(inTransaction.length).toBeGreaterThan(0);
        expect((await b.page("POST", `/api/v1/talks/${id}/stop`)).status).toBe(200);
        const linked = () => [...b.turns.talks.changes(USER, id).values()].flat();
        const check = (count: number) => {
          const u = b.turns.store.user(USER);
          const accounts = u.headState(CHAT).state.world.accounts;
          expect(accounts.acct_wren).toBe(posting && count > 0 ? 1200 - 300 * count : initial);
          expect(accounts["economy.external:bram"] ?? 0).toBe(posting ? 300 * count : 0);
          const beats = StoryRecord.read(b.turns.store, USER, storyAt(u, CHAT, null)).of("beat");
          expect(beats.map((item) => item.fields.text)).toEqual(!posting && count === 1 ? [beat] : []);
          const rows = b.app.db.query<{ id: number; op: string }, [string, string]>("SELECT id, op FROM change WHERE user = ? AND chat = ? AND applied = 1 ORDER BY id").all(USER, CHAT);
          expect(rows.filter((r) => r.op === (posting ? "post" : "story.write"))).toHaveLength(count);
          expect(linked()).toEqual(rows.map((r) => r.id));
        };
        const committed = cut !== "before commit";
        expect(linked()).toEqual(committed ? inTransaction : []);
        check(committed ? 1 : 0);

        if (posting && cut === "before acknowledgement") {
          // The first lookup cannot identify the account. The charge stays in doubt;
          // there is no second posting even though neither call returned a receipt.
          const original = linked();
          b.model.add(use("money_journal", { account: "missing-account" }, "uncertain"), say("Account unresolved."));
          await b.page("POST", `/api/v1/talks/${id}/messages`, { message: "Check my old account first." });
          const view = await answered(b, id, "Account unresolved.");
          const lookup = view.entries.findLast((e) => e.kind === "tool");
          expect(lookup?.answer).toContain("missing-account");
          expect(linked()).toEqual(original);
          check(1);
        }

        // A missing tool receipt is not evidence of absence. Ask the record again. Only a
        // conclusive empty answer in this isolated account/story authorizes completing it.
        for (const attempt of [1, 2]) {
          if (attempt === 2) await b.restart();
          const previous = linked();
          const answer = `Checked crossing ${attempt}.`;
          let observed = "";
          const read: Answer = posting ? use("money_journal", { account: "acct_wren" }, `read-${attempt}`) : { pieces: [{ call: "story_query", args: { part: "beat" }, id: `read-${attempt}` }] };
          b.model.add(read, (request) => {
            const result = request.messages.findLast((m) => m.role === "toolResult");
            observed = JSON.stringify(result?.content);
            const empty = observed.includes(posting ? "has no posting" : "Nothing in the story record matches");
            if (!empty) return say(answer);
            b.model.add(say(answer));
            return write(`complete-${attempt}`);
          });
          await b.page("POST", `/api/v1/talks/${id}/messages`, { message: attempt === 1 ? "Check the last instruction and finish it." : "Check it again for the next leg." });
          const view = await answered(b, id, answer);
          if (previous.length > 0) {
            expect(observed).toContain(posting ? "$3.00" : beat);
            expect(linked()).toEqual(previous);
          }
          check(1);
          expect(view.entries.flatMap((e) => e.kind === "tool" ? e.changes : [])).toEqual(linked());
        }
        // A genuinely new instruction is not a retry, even for identical payment text.
        if (posting && cut === "before acknowledgement") {
          b.model.add(write("return-ferry"), say("Paid for the return."));
          await b.page("POST", `/api/v1/talks/${id}/messages`, { message: "Pay for a second crossing." });
          await answered(b, id, "Paid for the return.");
          check(2);
        }
      } finally {
        await b.close();
      }
    }, 20_000);
  }
}
