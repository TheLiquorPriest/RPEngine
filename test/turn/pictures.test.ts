// End-to-end and route tests for picture configuration, binary serving, chat reply attachment,
// and paid-and-lost Turn reporting (`4.107`). Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectionsApi as ModelsApi } from "../../src/app/connections";
import { connectionRoutes } from "../../src/app/connections";
import type { AgentsReply, AgentToolsReply } from "../../src/shared/api";
import { drawRightOf } from "../../src/shared/picture-failures";
import { makeBed, makeKey, NO_TAG_CHECKS, OWNER, testModelLayer } from "../app/helpers";
import { CHAT, openTurnBed, replying, type TurnBed } from "./bed";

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
});
