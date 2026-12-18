// PLAN §§1–3, W5. Exercise actual worker ownership, visibility and revisions.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRphDaemon } from "rp-harness";
import { COMPANY, openCompany, Offscreen, type Company } from "../../src/turn/rooms/company";

const place = { user: "test-owner", chat: "test-chat" };
type Faux = NonNullable<Parameters<typeof createRphDaemon>[0]>["faux"];
async function play(faux: Faux, exercise: (company: Company, host: Parameters<typeof openCompany>[0]) => Promise<void>) {
  const dataDir = await mkdtemp(join(tmpdir(), "company-"));
  try {
    const daemon = await createRphDaemon({ dataDir, listen: false, workerMode: "prebuilt",
      hostGuidance: { async roots() { return { shipped: resolve("dist/guidance-harness"), user: dataDir }; } },
      workerBundlePath: resolve("dist/workers/rph-worker.js"), faux });
    try {
      const company = await openCompany({ dataDir, daemon }, place);
      try { await exercise(company,{dataDir,daemon}); }
      finally { await company.close(); }
    } finally { await daemon.close(); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
}

test("only members of a knot can speak or read, even after leaving a shared stage", () => play(true, async company => {
  const first = "character:fisher", second = "ensemble:crew";
  await company.staff(new Map(COMPANY.map(id => [id, {}])));
  const stage = await company.stage("quay", [first, second, "gm"]);
  await company.say(stage, "gm", "High tide.");
  expect((await company.messages(stage, first, 5)).map(m => m.text)).toEqual(["High tide."]);
  const knot = await company.knot(first, second);
  await company.say(knot, first, "The map is under the boat.");
  expect((await company.messages(knot, second, 5)).map(m => m.actorId)).toEqual([first]);
  await expect(company.messages(knot, "gm", 5)).rejects.toThrow();
  await expect(company.say(knot, "author", "Intrusion")).rejects.toThrow();
  await expect(company.room(knot, room => room.addMember({ actorId: "gm" }))).rejects.toThrow();
  expect(await company.leave(knot, second)).toBeTrue();
  await expect(company.messages(knot, second, 5)).rejects.toThrow();
  const gm = await company.conversation("gm");
  try { expect(JSON.stringify(gm.getSnapshot().view)).not.toContain("under the boat"); }
  finally { await gm.close(); }
}), 60000);

test("outline and reply reject stale part edits", () => play(true, async company => {
  for (const draft of ["outline", "reply"] as const) {
    await company.draft(draft, ["author", "narrator"]);
    const revision = await company.room(draft, async r => r.getSnapshot().room.revision);
    expect(await company.revise(draft, "author", "opening", "Wind.", revision)).toBeTrue();
    expect(await company.revise(draft, "narrator", "opening", "Calm.", revision)).toBeFalse();
    expect(await company.room(draft, async r => r.getSnapshot().room.parts.opening)).toBe("Wind.");
  }
}), 60000);

import { stretch, obligations } from "../../src/turn/rooms/turn-engine";
import { YAML } from "bun";


test("a swipe rebinds the standing author, excision survives bring_back, and say reaches only the fork", () =>
  play(["Old.", "Superseded.", "Fresh."], async company => {
    const run = (text: string) => stretch(company, { actor: "author", text, requestId: text, signal: AbortSignal.timeout(30000) });
    const first = await run("First");
    const old = await run("Second");
    const branch = await company.fork("author", first);
    expect(branch.conversationId).not.toBe(old.conversationId);
    const stage = await company.stage("stage", ["author", "gm"]);
    await company.say(stage, "gm", "A new tide.", "author");
    const fresh = await run("Swipe");
    expect(fresh.text).toBe("Fresh.");
    expect(fresh.conversationId).toBe(branch.conversationId);
    const author = await company.conversation("author");
    try {
      const visible = JSON.stringify(author.getSnapshot().view.entries);
      expect(visible).toContain("A new tide.");
      expect(visible).not.toContain("Superseded.");
      const entryIds = [first.entryId, fresh.entryId];
      await company.prepare([], [{ actor: "author", operation: { action: "let_go", entryIds } }]);
      await company.prepare([], [{ actor: "author", operation: { action: "bring_back", entryIds } }]);
      await company.prepare([{ actor: "author", entryIds, replacement: "Corrected." }], []);
      await expect(company.prepare([], [{ actor: "author", operation: { action: "bring_back", entryIds } }]))
        .rejects.toThrow("entry_retracted");
    } finally { await author.close(); }
  }), 60000);

test("shipped production requires a locked plan and scene requires it only above one beat", async () => {
  async function required(name: string) {
    const source = await Bun.file("guidance/chat-defaults/workflows/" + name + ".md").text();
    return obligations(YAML.parse(source.split("---")[1]) as Record<string, unknown>);
  }
  const production = await required("production");
  expect(production[0]).toMatchObject({ id: "anchor", kind: "plan@1", mustLock: true });
  expect((await required("scene"))[0].when).toEqual({ field: "beatCount", op: "gt", value: 1 });
  expect(await required("ruling")).toEqual([]);
  expect(await required("line")).toEqual([]);
  await play(["Too soon.", { calls: [{ name: "artifact_create", args: { id: "anchor", kind: "plan@1", text: "Plan." } }] },
    { calls: [{ name: "artifact_lock", args: { id: "anchor", revision: 1 } }] }, "Locked."], async company => {
    const answer = await stretch(company, { actor: "author", requestId: "plan", text: "Begin.", signal: AbortSignal.timeout(30000),
      workflow: { turnId: "turn-a", workflow: "production", required: production } });
    expect(answer.text).toBe("Locked.");
  });
}, 60000);


test("concurrent workers consume their own scripted replies", () => play([
  { actor: "author", text: "Author." }, { actor: "gm", text: "GM." },
], async company => {
  const answers = await Promise.all((["gm", "author"] as const).map(actor =>
    stretch(company, { actor, text: "Hello", requestId: actor, signal: AbortSignal.timeout(30000) })));
  expect(answers.map(a => a.text)).toEqual(["GM.", "Author."]);
}), 60000);

test("a first-reply swipe can branch before any authored text", () => play(["A lost draft."], async company => {
  const signal = new AbortController().signal;
  const previous = await stretch(company,{actor:"author",requestId:"old",text:"Quay",signal});
  await company.branch(new Map());
  expect((await company.seat("author")).conversationId).not.toBe(previous.conversationId);
  const fresh = await company.conversation("author");
  try { expect(JSON.stringify(fresh.getSnapshot().view.entries)).not.toContain("A lost draft."); }
  finally { await fresh.close(); }
}), 60000);

test("the offscreen bound queues whole jobs and drops a cancelled waiter", () => play(true, async (_,host) => {
  const jobs = new Offscreen();
  const order:string[] = [];
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const run = (id:string, signal:AbortSignal) => jobs.run(host,place,{id,actor:"gm",title:id},1,signal,async company=>{
    order.push(id);
    expect((await host.daemon.catalog.getSession(company.session.getSnapshot().id))?.kind).toBe("job");
    if (id === "a") {
      entered.resolve();
      await release.promise;
    }
    order.push(id + "-done");
  });
  const signal = AbortSignal.timeout(30000);
  const first = run("a",signal);
  await Promise.race([first,entered.promise]);
  const stop = new AbortController();
  const waiting = run("b",stop.signal);
  const third = run("c",signal);
  try {
    stop.abort(new Error("cancelled"));
    await expect(waiting).rejects.toThrow("cancelled");
    expect(order).toEqual(["a"]);
  } finally { release.resolve(); await Promise.all([first,third]); }
  expect(order).toEqual(["a","a-done","c","c-done"]);
}), 60000);
