// End-to-end and route tests for picture configuration, binary serving, chat reply attachment,
// and paid-and-lost Turn reporting (`4.107`). Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelsApi, TraceRecord } from "rp-harness/contract";
import { connectionRoutes } from "../../src/app/connections";
import { pageRoad } from "../../src/ext/page";
import type { AgentsReply, AgentToolsReply, RepliesReply, TurnReply } from "../../src/shared/api";
import { drawRightOf } from "../../src/shared/picture-failures";
import { createClient, extensionConnector } from "../../src/ui/client";
import { browserDeps } from "../../src/ui/roads";
import { createStore } from "../../src/ui/store";
import { surface as replyLineSurface } from "../../src/ui/chat/surfaces/reply-line";
import { makeBed, makeKey, NO_TAG_CHECKS, OWNER, testModelLayer } from "../app/helpers";
import { openPage } from "../ui/kept/dom";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, USER, type TurnBed } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

// Minimal valid 1x1 PNG file bytes.
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe("connections picture model listing and test wording", () => {
  test("GET /api/v1/connections/:id/models?of=picture lists drawing models and POST /pictures/test words DrawFailure codes", async () => {
    const bed = await makeBed();
    let nextDraw: Awaited<ReturnType<ModelsApi["draw"]>> = { status: "none" };
    const app = await bed.open({
      areas: [
        {
          name: "connections",
          mount: (a) => {
            const base = testModelLayer(a.models);
            const api = {
              ...base,
              models: async (_user: string, _conn: string | null, of?: "chat" | "picture" | "classifier") =>
                of === "picture" ? [{ id: "painter-pro", name: "Painter Pro" }] : [{ id: "chat-1", name: "Chat 1" }],
              draw: async () => nextDraw,
            };
            a.routes.add("connections", connectionRoutes(api, NO_TAG_CHECKS, () => OWNER, a.log));
          },
        },
      ],
    });
    const server = await app.start();
    try {
      const token = await makeKey(app, "web");
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

      const modelsRes = await fetch(`${server.url}/api/v1/connections/c1/models?of=picture`, { headers });
      expect(modelsRes.status).toBe(200);
      expect(await modelsRes.json()).toEqual({ connection: "c1", models: [{ id: "painter-pro", name: "Painter Pro" }] });

      const testCall = async () => {
        let res = await fetch(`${server.url}/api/v1/connections/pictures/test`, { method: "POST", headers, body: "{}" });
        let json = (await res.json()) as Record<string, unknown> & { answer?: string; ok?: boolean; status?: string; code?: string; error?: string };
        while (res.status === 202 && json.answer !== undefined) {
          await Bun.sleep(5);
          res = await fetch(`${server.url}/api/v1/answers/${encodeURIComponent(json.answer)}`, { headers: { authorization: `Bearer ${token}` } });
          json = (await res.json()) as typeof json;
        }
        return { status: res.status, body: json };
      };

      const noneRes = await testCall();
      expect(noneRes.status).toBe(200);
      expect(noneRes.body).toMatchObject({ ok: false, status: "none" });

      nextDraw = { status: "failed", failure: { code: "unknown_model", connection: "Art", model: "missing-img", apis: ["openai-images"] } };
      const unknownRes = await testCall();
      expect(unknownRes.body).toMatchObject({ ok: false, status: "failed", code: "unknown_model" });
      expect(unknownRes.body.error).toContain("openai-images");

      nextDraw = { status: "failed", failure: { code: "no_picture", connection: "Art", model: "painter-pro", said: "Blocked", tries: 1 } };
      const noPicRes = await testCall();
      expect(noPicRes.body).toMatchObject({ ok: false, status: "failed", code: "no_picture" });
      expect(noPicRes.body.error).toContain("Blocked");

      nextDraw = {
        status: "drawn",
        connection: "Art",
        model: "painter-pro",
        pictures: [{ data: PNG_BYTES, mimeType: "image/png" }],
        usage: { calls: 1, input: 5, cacheRead: 0, cacheWrite: 0, output: 10 },
      };
      const okRes = await testCall();
      expect(okRes.body).toEqual({ ok: true, status: "drawn", connection: "Art", model: "painter-pro", count: 1, mimeType: "image/png" });
    } finally {
      await server.stop();
      await bed.remove();
    }
  });
});

describe("turn pictures, authenticated serving, Lumiverse chat surface, and paid-and-lost reporting", () => {
  test("agent draw right (no, yes, reply) propagates through /api/v1/agents and gates picture_draw", async () => {
    const b = await openTurnBed({ answers: [replying("Ready.")] });
    beds.push(b);

    await b.page("PUT", "/api/v1/settings", { level: "global", chat: null, key: "pictures.connection", value: "art-conn", none: false });
    await b.page("PUT", "/api/v1/settings", { level: "global", chat: null, key: "pictures.model", value: "painter-hd", none: false });

    for (const [name, drawValue] of [
      ["plain", "no"],
      ["sketcher", "yes"],
      ["illustrator", "reply"],
    ] as const) {
      const dir = join(b.app.paths.files, ".agents", name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "agent.yml"), `description: "${name} agent."\ntier: "staff"\nlane: "reply"\nstanding: false\nenabled: true\n`, "utf8");
      await writeFile(join(dir, "config.yml"), 'model: "default"\n', "utf8");
      await writeFile(join(dir, "tools.yml"), 'tools:\n  picture_draw: "held"\n', "utf8");
      await writeFile(join(dir, "permissions.yml"), `speak:\n  "*": "yes"\nstart:\n  "*": "yes"\nwindows:\n  "*": "write"\ndraw: "${drawValue}"\n`, "utf8");
      await writeFile(join(dir, "system-prompt.md"), `You are ${name}.\n`, "utf8");
    }

    const agentsRes = await b.page<AgentsReply>("GET", `/api/v1/agents?chat=${encodeURIComponent(CHAT)}`);
    expect(agentsRes.status).toBe(200);
    expect(drawRightOf(agentsRes.body.agents.find((a) => a.name === "plain")!).value).toBe("no");
    expect(drawRightOf(agentsRes.body.agents.find((a) => a.name === "sketcher")!).value).toBe("yes");
    expect(drawRightOf(agentsRes.body.agents.find((a) => a.name === "illustrator")!).value).toBe("reply");

    const plainTools = await b.page<AgentToolsReply>("GET", `/api/v1/agents/plain/tools?chat=${encodeURIComponent(CHAT)}`);
    expect(plainTools.body.registered.some((t) => t.name === "picture_draw")).toBe(true);
    expect(plainTools.body.declared.some((t) => t.name === "picture_draw")).toBe(false);

    const illustratorTools = await b.page<AgentToolsReply>("GET", `/api/v1/agents/illustrator/tools?chat=${encodeURIComponent(CHAT)}`);
    expect(illustratorTools.body.declared.some((t) => t.name === "picture_draw")).toBe(true);
  });

  test("reply pictures serve safely over direct & relay pipe, render on reply, and leave plain replies unchanged", async () => {
    const b = await openTurnBed({ answers: [replying("First plain reply."), replying("Second reply with artwork.")] });
    beds.push(b);

    // 1. Play Turn 1 (plain text reply, no pictures) -> reply and turn remain unchanged.
    b.host.send(CHAT, "Tell me about the rock.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn1 = await settledTurn(b, gen1.generationId!);

    const detail1 = await b.page<TurnReply>("GET", `/api/v1/chats/${encodeURIComponent(CHAT)}/turns/${encodeURIComponent(turn1.id)}`);
    expect(detail1.status).toBe(200);
    expect(detail1.body.pictures).toEqual({ kept: [], lost: [] });

    // 2. Play Turn 2 and attach one reply picture + one non-reply picture through TurnEvents + trace + turn output folder.
    b.host.send(CHAT, "Paint the lighthouse.");
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn2 = await settledTurn(b, gen2.generationId!);

    const runRecord2 = b.turns.runs.record(USER, turn2.id)!;
    const scope2 = { user: USER, chat: CHAT, session: runRecord2.session, turn: turn2.id };
    const places2 = await b.turns.files.places(scope2);
    expect(places2.turn).toBeDefined();
    const replyPicPath = `${places2.turn!}output/pictures/lighthouse.png`;
    const sidePicPath = `${places2.turn!}output/pictures/notes-sketch.png`;
    await b.turns.files.write(scope2, replyPicPath, { op: "bytes", data: PNG_BYTES }, "harness");
    await b.turns.files.write(scope2, sidePicPath, { op: "bytes", data: PNG_BYTES }, "harness");

    const now = Date.now();
    const run2 = `${runRecord2.traceRun!}-synthetic-miss`;
    const agentRef = { id: "agent-author", definition: "author" };
    b.turns.trace.event({ seq: 901, run: run2, at: now, agent: agentRef, scope: scope2, event: { kind: "picture_drawn", callId: "call-pic-1", connection: "Art", model: "painter-hd", pictures: 2, usage: { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 100, imageOutput: 100 }, ms: 500, said: "Beacon at dusk", tries: 1 } } as TraceRecord);
    b.turns.trace.event({ seq: 902, run: run2, at: now + 10, agent: agentRef, scope: scope2, event: { kind: "picture_kept", callId: "call-pic-1", kept: [{ path: replyPicPath, mimeType: "image/png", bytes: PNG_BYTES.byteLength, width: 1, height: 1, reply: true }, { path: sidePicPath, mimeType: "image/png", bytes: PNG_BYTES.byteLength, width: 1, height: 1, reply: false }] } } as TraceRecord);
    await b.turns.trace.flush();
    await b.turns.env.events.picture?.(scope2, { by: agentRef, callId: "call-pic-1", path: replyPicPath, mimeType: "image/png", bytes: PNG_BYTES.byteLength, width: 1, height: 1, connection: "Art", model: "painter-hd", prompt: "A red lighthouse at dusk", reply: true });
    await b.turns.env.events.picture?.(scope2, { by: agentRef, callId: "call-pic-1", path: sidePicPath, mimeType: "image/png", bytes: PNG_BYTES.byteLength, width: 1, height: 1, connection: "Art", model: "painter-hd", prompt: "Rough margin sketch", reply: false });
    await b.turns.env.events.released(scope2, { by: agentRef, form: "tags", length: 28, pictures: [replyPicPath] });

    const detail2 = await b.page<TurnReply>("GET", `/api/v1/chats/${encodeURIComponent(CHAT)}/turns/${encodeURIComponent(turn2.id)}`);
    expect(detail2.status).toBe(200);
    expect(detail2.body.pictures.lost).toEqual([]);
    expect(detail2.body.pictures.kept).toHaveLength(2);
    const keptReply = detail2.body.pictures.kept.find((k) => k.path === replyPicPath)!;
    const keptSide = detail2.body.pictures.kept.find((k) => k.path === sidePicPath)!;
    expect(keptReply.forReply).toBe(true);
    expect(keptReply.missing).toBe(false);
    expect(keptReply.prompt).toBe("A red lighthouse at dusk");
    expect(keptSide.forReply).toBe(false);

    // Authenticated serving & strict security checks:
    const pageToken = (await b.app.auth.mintPageToken(USER, "extension")).token;
    const unauth = await fetch(`${b.listening.url}${keptReply.route}`);
    expect(unauth.status).toBe(401);

    const rawTraverse = await fetch(`${b.listening.url}/api/v1/chats/${encodeURIComponent(CHAT)}/turns/${encodeURIComponent(turn2.id)}/pictures/..%2F..%2Fturn.json`, { headers: { authorization: `Bearer ${pageToken}` } });
    expect(rawTraverse.status).toBe(400);

    const nonPictureFile = await fetch(`${b.listening.url}/api/v1/chats/${encodeURIComponent(CHAT)}/turns/${encodeURIComponent(turn2.id)}/pictures/turn.json`, { headers: { authorization: `Bearer ${pageToken}` } });
    expect(nonPictureFile.status).toBe(404);

    const picRes = await fetch(`${b.listening.url}${keptReply.route}`, { headers: { authorization: `Bearer ${pageToken}` } });
    expect(picRes.status).toBe(200);
    expect(picRes.headers.get("content-type")).toBe("image/png");
    expect(picRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await picRes.arrayBuffer())).toEqual(PNG_BYTES);

    // 3. Verify GET /api/v1/chats/:chat/replies marks Turn 2's reply picture and leaves Turn 1 empty, AND works through relay pipe + Lumiverse chat surface DOM decorator.
    const msg1 = turn1.message!;
    const msg2 = turn2.message!;
    const repliesRes = await b.page<RepliesReply>("GET", `/api/v1/chats/${encodeURIComponent(CHAT)}/replies?ids=${encodeURIComponent(`${msg1},${msg2}`)}`);
    expect(repliesRes.status).toBe(200);
    const line1 = repliesRes.body.replies.find((r) => r.message === msg1)!;
    const line2 = repliesRes.body.replies.find((r) => r.message === msg2)!;
    expect(line1.pictures).toEqual([]);
    expect(line2.pictures).toEqual([{ path: replyPicPath, route: keptReply.route, mimeType: "image/png", width: 1, height: 1 }]);

    // Binary transport via Lumiverse extension pipe (relayRoad + startPipe + StandIn host binary cors):
    const pageSess = "page-pic-test";
    const toPageQueue: unknown[] = [];
    const extId = b.host.spindle.list({ userId: USER, role: "user" })[0]!.id;
    const worker = b.host.spindle.workerFor({ userId: USER, role: "user" }, extId)!;
    const prevFrontends = b.host.frontends;
    b.host.frontends = (m) => {
      if (m.session === pageSess) {
        toPageQueue.push(m.payload);
        return true;
      }
      return prevFrontends?.(m) ?? false;
    };
    const relay = pageRoad({
      sendToBackend: (payload) => worker.fromFrontend(payload, USER, pageSess),
      onBackendMessage: (handler) => {
        const timer = setInterval(() => {
          while (toPageQueue.length > 0) handler(toPageQueue.shift());
        }, 2);
        return () => clearInterval(timer);
      },
    });
    const deps = browserDeps();
    const client = createClient(
      extensionConnector(relay, {
        ...deps,
        fetch: () => Promise.reject(new Error("test forces relay")),
      }),
    );
    client.connect();

    try {
      const gotBytes = await client.rawBytes(keptReply.route);
      expect(gotBytes.contentType).toBe("image/png");
      expect(gotBytes.bytes).toEqual(PNG_BYTES);

      // Render reply-line surface for msg1 (no pictures) and msg2 (attached picture) inside DOM:
      const dom = openPage();
      try {
        const root1 = dom.document.createElement("div");
        const root2 = dom.document.createElement("div");
        const surface = replyLineSurface.surfaces({
          client,
          chat: createStore<string | null>(CHAT),
          shell: { ready: createStore(true) },
          host: {} as never,
          open: () => undefined,
          toast: () => undefined,
        } as never)[0]!;
        if (surface.placement === "dom-decorator" && surface.options.render !== undefined) {
          const clean1 = surface.options.render(root1 as unknown as HTMLElement, { scope: `message:${msg1}:bubble:body-after` } as never);
          const clean2 = surface.options.render(root2 as unknown as HTMLElement, { scope: `message:${msg2}:bubble:body-after` } as never);
          await b.until("chat reply surface mounts picture", () => root2.querySelectorAll("img").length === 1);
          expect(root1.querySelectorAll("[data-rpe-pictures]").length).toBe(0);
          expect(root1.querySelectorAll("img").length).toBe(0);
          const img = root2.querySelector("img")!;
          expect(img.getAttribute("data-picture-route")).toBe(keptReply.route);
          expect(img.getAttribute("src")!.length).toBeGreaterThan(0);
          if (typeof clean1 === "function") clean1();
          if (typeof clean2 === "function") clean2();
        }
      } finally {
        dom.close();
      }
    } finally {
      client.close();
      b.host.frontends = prevFrontends;
    }
  }, { timeout: 15_000 });

  test("Turn page explicitly reports picture_drawn with no picture_kept and missing kept picture files as paid and lost", async () => {
    const b = await openTurnBed({ answers: [replying("Lost picture turn."), replying("Deleted picture turn.")] });
    beds.push(b);

    // 1. picture_drawn with no picture_kept after it
    b.host.send(CHAT, "Draw something that gets lost.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn1 = await settledTurn(b, gen1.generationId!);
    const runRecord1 = b.turns.runs.record(USER, turn1.id)!;
    const scope1 = { user: USER, chat: CHAT, session: runRecord1.session, turn: turn1.id };
    const run1 = `${runRecord1.traceRun!}-synthetic-lost`;
    const now = Date.now();
    const agentRef = { id: "agent-author", definition: "author" };
    const disk1 = (await b.turns.files.turnDisk(scope1))!;
    const lostRec = { seq: 901, run: run1, at: now, agent: agentRef, scope: scope1, event: { kind: "picture_drawn", callId: "call-lost-1", connection: "Art", model: "painter-hd", pictures: 1, usage: { calls: 1, input: 5, cacheRead: 0, cacheWrite: 0, output: 50, imageOutput: 50 }, ms: 400, tries: 1 } } as TraceRecord;
    await appendFile(join(disk1, "trace.jsonl"), `${JSON.stringify(lostRec)}\n`, "utf8");
    await b.turns.trace.flush();

    const detail1 = await b.page<TurnReply>("GET", `/api/v1/chats/${encodeURIComponent(CHAT)}/turns/${encodeURIComponent(turn1.id)}`);
    expect(detail1.status).toBe(200);
    expect(detail1.body.pictures.lost.some((l) => l.callId === "call-lost-1" && l.reason === "not_kept")).toBe(true);

    // 2. picture_drawn + picture_kept where the kept PNG file is removed from storage -> missing: true & missing_file in lost
    b.host.send(CHAT, "Draw a file that disappears.");
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn2 = await settledTurn(b, gen2.generationId!);
    const runRecord2 = b.turns.runs.record(USER, turn2.id)!;
    const scope2 = { user: USER, chat: CHAT, session: runRecord2.session, turn: turn2.id };
    const places2 = await b.turns.files.places(scope2);
    const picPath = `${places2.turn!}output/pictures/gone.png`;
    await b.turns.files.write(scope2, picPath, { op: "bytes", data: PNG_BYTES }, "harness");
    const run2 = `${runRecord2.traceRun!}-synthetic-miss`;
    const disk2 = (await b.turns.files.turnDisk(scope2))!;
    const drawnRec2 = { seq: 901, run: run2, at: now, agent: agentRef, scope: scope2, event: { kind: "picture_drawn", callId: "call-miss-1", connection: "Art", model: "painter-hd", pictures: 1, usage: { calls: 1, input: 5, cacheRead: 0, cacheWrite: 0, output: 50, imageOutput: 50 }, ms: 400, tries: 1 } } as TraceRecord;
    const keptRec2 = { seq: 902, run: run2, at: now + 10, agent: agentRef, scope: scope2, event: { kind: "picture_kept", callId: "call-miss-1", kept: [{ path: picPath, mimeType: "image/png", bytes: PNG_BYTES.byteLength, reply: false }] } } as TraceRecord;
    await appendFile(join(disk2, "trace.jsonl"), `${JSON.stringify(drawnRec2)}\n${JSON.stringify(keptRec2)}\n`, "utf8");
    await b.turns.trace.flush();

    await rm(join((await b.turns.files.turnDisk(scope2))!, "output", "pictures", "gone.png"), { force: true });
    const detail2 = await b.page<TurnReply>("GET", `/api/v1/chats/${encodeURIComponent(CHAT)}/turns/${encodeURIComponent(turn2.id)}`);
    expect(detail2.status).toBe(200);
    const missingKept = detail2.body.pictures.kept.find((k) => k.path === picPath)!;
    expect(missingKept.missing).toBe(true);
    expect(detail2.body.pictures.lost.some((l) => l.reason === "missing_file" && l.path === picPath)).toBe(true);
  }, { timeout: 15_000 });
});
