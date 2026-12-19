// PLAN §§1–3, W5. Exercise actual worker ownership, visibility and revisions.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRphDaemon } from "rp-harness";
import { branchCompany, companyId, COMPANY, openCompany, type Company } from "../../src/turn/rooms/company";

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

test("a branched company retains agent, actor, room and provenance documents", () =>
  play(["A light."], async (company, host) => {
    const stage = await company.stage("quay", ["author", "gm"]);
    await company.say(stage, "gm", "High tide.", "author");
    await stretch(company, { actor: "author", text: "Look.", requestId: "look", signal: AbortSignal.timeout(30000) });
    const child = { ...place, chat: "child" };
    const { sql } = host.daemon.catalog;
    const read = (id: string) => sql`SELECT d.kind, d.id, r.seq, r.content FROM rph_documents d JOIN rph_document_revisions r
      ON r.session_id = d.session_id AND r.document_id = d.id WHERE d.session_id = ${id}
      AND d.kind IN ('pi.agent','rph.actors','rph.rooms','rph.provenance') ORDER BY d.id, r.seq`;
    // The worker commits assistant provenance after the reply event.
    let source = await read(companyId(place));
    for (let i = 0; i < 100 && !source.some(r => r.kind === "rph.provenance"); i++) {
      await Bun.sleep(20);
      source = await read(companyId(place));
    }
    expect([...new Set(source.map(r => r.kind))].sort()).toEqual(["pi.agent", "rph.actors", "rph.provenance", "rph.rooms"]);
    await branchCompany(host, child, place.chat);
    expect([...(await read(companyId(child)))]).toEqual([...source]);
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
