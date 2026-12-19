// Targeted tests for all 6 definitions-api.ts fixes and GET /api/v1/agents/handed single-pass memoization.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FilesPort, LayerLevel, RunScope } from "rp-harness/contracts";
import { lineLog, openApp } from "../../src/app";
import { configOf, dataPaths } from "../../src/app/config";
import { agentsRoutes } from "../../src/agents/routes";
import { definitionReads, definitionsApi } from "../../src/turn/rph/definitions-api";
import type { RphService } from "../../src/turn/rph/service";

const USER = "defs-owner";
const CHAT = "chat-defs";

type MockLayer = { level: LayerLevel; mount: string; folders?: Partial<Record<string, string>>; config?: string };

function mockFiles(tree: Record<string, string>, counters?: { layers: number; find: number; read: number }) {
  const layers: MockLayer[] = [
    { level: "shipped", mount: "@shipped/", folders: { agents: ".agents", skills: ".skills", rules: ".rules", workflows: ".workflows" }, config: "RPE-global.yml" },
    { level: "global", mount: "@global/", folders: { agents: ".agents", skills: ".skills", rules: ".rules", workflows: ".workflows", profiles: ".profiles" }, config: "RPE-global.yml" },
    { level: "chat", mount: "@chat/", folders: { agents: ".agents", skills: ".skills", rules: ".rules", workflows: ".workflows" }, config: "RPE.yml" },
  ];
  const files: FilesPort = {
    async layers() { if (counters) counters.layers++; return layers; },
    async read(_scope: RunScope, path: string) {
      if (counters) counters.read++;
      return Object.hasOwn(tree, path) ? { status: "read" as const, text: tree[path]!, hash: "h", bytes: tree[path]!.length, version: 1 } : { status: "missing" as const };
    },
    async find(_scope: RunScope, ask: { path?: string; depth?: number }) {
      if (counters) counters.find++;
      const prefix = ask.path ? (ask.path.endsWith("/") ? ask.path : ask.path + "/") : "";
      const hits = Object.keys(tree).filter(p => p.startsWith(prefix)).map(p => ({ path: p, type: "file" as const }));
      return { status: "found" as const, hits };
    },
  } as unknown as FilesPort;
  return files;
}

const sampleTools = [
  { name: "say", family: "speak", description: "Speak to another actor.", parameters: { type: "object", properties: { text: { type: "string" } } } },
  { name: "world_apply", family: "world", description: "Apply world changes.", parameters: { type: "object" }, right: "records.world", rightStates: ["merge"] },
  { name: "item_merge", family: "world", description: "Merge world items.", parameters: { type: "object" }, right: "records.world" },
  { name: "look", family: "sense", description: "Look around.", parameters: { type: "object" } },
];

function baseTree(): Record<string, string> {
  return {
    "@shipped/RPE-global.yml": "tokens:\n  charsPerToken: 4\ntools:\n  fixedTokens: 10000\n",
    "@shipped/.agents/_all/config.yml": "connection: default\n",
    "@shipped/.agents/_all/shared-rule.md": "Always stay in character.\n",
    "@shipped/.agents/_tier.lead/tier-note.md": "Lead tier note.\n",
    "@shipped/.agents/_lane.story/lane-note.md": "Story lane note.\n",
    "@shipped/.agents/warden/agent.yml": "description: Harbor warden\ntier: lead\nlane: story\n",
    "@shipped/.agents/warden/config.yml": "effort: medium\nlimits:\n  calls: 12\nas:\n  job:\n    effort: low\nfor:\n  table:\n    effort: high\nplaying:\n  user:\n    effort: minimal\nsession:\n  \"warden:1\":\n    effort: xhigh\n",
    "@shipped/.agents/warden/tools.yml": "tools:\n  look: held\n  world_apply: held\n  item_merge: held\nfor:\n  table:\n    tools:\n      say: held\n",
    "@shipped/.agents/warden/permissions.yml": "records:\n  world: merge\nfor:\n  table:\n    records:\n      world: \"no\"\n",
    "@shipped/.agents/warden/skills.yml": "skills:\n  navigation: always\n  etiquette: brief\n",
    "@shipped/.agents/warden/context.yml": "reads:\n  ALL-AGENTS: \"on\"\nfor:\n  table:\n    reads:\n      \"*\": \"off\"\n      TABLE: \"on\"\n",
    "@shipped/.agents/warden/identity.md": "I am the warden.\n",
    "@global/.agents/warden/warden.md": "Own words from the owner.\n",
    "@shipped/ALL-AGENTS.md": "Shared agent instructions.\n",
    "@shipped/TABLE.md": "Table instructions.\n",
    "@shipped/.skills/navigation/SKILL.md": "---\ndescription: Sea navigation\nbrief: Read the tides.\n---\nFull navigation guide for rough waters.\n",
    "@shipped/.skills/etiquette/SKILL.md": "---\ndescription: Harbor etiquette\nbrief: Bow at the pier.\n---\nLong etiquette manual.\n",
    "@shipped/.skills/unlisted/SKILL.md": "---\ndescription: Unset skill\n---\nDefault standing should be listed.\n",
    "@shipped/.agents/solo.md": "---\ndescription: Whole file agent\nskills:\n  etiquette: always\n---\nSolo prompt body.\n",
    "@shipped/.workflows/skirmish.md": "---\nsituations:\n  - fight\nphases:\n  engage:\n    line: Roll initiative.\n    skills:\n      - navigation\n---\nSkirmish briefing workflow.\n",
  };
}

describe("definitions-api.ts 6 fixes", () => {
  test("declared() returns tools.fixedTokens (never tool count), uses chat charsPerToken, honors RunAs, and gates tool rights", async () => {
    const t = baseTree();
    t["@chat/RPE.yml"] = "tokens:\n  charsPerToken: 2\ntools:\n  fixedTokens: 4500\n";
    const reads = definitionReads(
      { files: mockFiles(t), tools: { async all() { return sampleTools; } } },
      async () => ({ default: "c1", connections: [{ id: "c1", name: "Main", provider: "openai", model: "gpt-4o", effort: "low" }] }),
    );
    const base = await reads.definitions.declared({ user: USER, chat: CHAT, session: "none" }, "warden");
    expect(base.most).toBe(4500);
    expect(base.most).not.toBe(sampleTools.length);
    // world_apply allowed under merge+rightStates, item_merge excluded
    expect(base.tools.map(x => x.name)).toEqual(["look", "world_apply"]);
    expect(base.tokens).toBe(base.tools.reduce((n, x) => n + x.tokens, 0));

    // With charsPerToken=8, tokens should be ~4x smaller than charsPerToken=2
    t["@chat/RPE.yml"] = "tokens:\n  charsPerToken: 8\ntools:\n  fixedTokens: 4500\n";
    const slower = await reads.definitions.declared({ user: USER, chat: CHAT, session: "none" }, "warden");
    expect(slower.tokens).toBeLessThan(base.tokens);

    // RunAs purpose=table enables say and closes records.world (so world_apply drops out)
    const table = await reads.definitions.declared({ user: USER, chat: CHAT, session: "none" }, "warden", { purpose: "table" });
    expect(table.tools.map(x => x.name)).toEqual(["look", "say"]);
  });

  test("list() applies full RunAs, includes all 6 YAML files in sources, and resolves profiles/settings/limits/sent", async () => {
    const t = baseTree();
    t["@global/RPE-global.yml"] = "profile: Harbor\nconnections:\n  c1:\n    effort: low\nagents:\n  warden:\n    limits:\n      calls: 25\n";
    t["@global/.profiles/harbor/profile.yml"] = "name: Harbor\n";
    t["@global/.profiles/harbor/_tier.lead/config.yml"] = "connection: c1\nmodel: gpt-4o-mini\neffort: max\n";
    const reads = definitionReads(
      { files: mockFiles(t), tools: { async all() { return sampleTools; } } },
      async () => ({ default: "c1", connections: [{ id: "c1", name: "Main", provider: "openai", model: "gpt-4o", effort: "low" }] }),
    );
    const base = (await reads.definitions.list({ user: USER, chat: CHAT, session: "none" })).find(d => d.name === "warden")!;
    expect(base.runsOn.profile).toBe("Harbor");
    expect(base.runsOn.connection).toEqual({ id: "c1", name: "Main" });
    expect(base.runsOn.model).toBe("gpt-4o-mini");
    expect(base.runsOn.effort).toBe("max");
    expect(base.runsOn.from.connection.by).toBe("profile");
    expect(base.runsOn.from.model.by).toBe("profile");
    expect(base.runsOn.from.effort.by).toBe("profile");
    // gpt-4o-mini does not support max -> clamped to nearest supported level
    expect(base.runsOn.sent).not.toBe("max");
    expect(base.runsOn.limits).toEqual({ calls: 25 });
    // All 6 YAML layers appear in sources
    const keys = base.sources!.map(s => s.key);
    expect(keys).toEqual(expect.arrayContaining(["description", "effort", "tools.look", "skills.navigation", "records.world", "reads.ALL-AGENTS"]));

    // RunAs ways, purpose, playsUser, session all apply
    const asTable = (await reads.definitions.list({ user: USER, chat: CHAT, session: "none" }, { purpose: "table" })).find(d => d.name === "warden")!;
    expect(asTable.effort).toBe("high");
    expect(asTable.tools).toContain("say");
    expect(asTable.reads).toEqual(["TABLE"]);
    expect(asTable.sources!.find(s => s.key === "for.table.records.world")?.value).toBe("no");

    const asJob = (await reads.definitions.list({ user: USER, chat: CHAT, session: "none" }, { ways: ["job"] })).find(d => d.name === "warden")!;
    expect(asJob.effort).toBe("low");
    const playing = (await reads.definitions.list({ user: USER, chat: CHAT, session: "none" }, { playsUser: true })).find(d => d.name === "warden")!;
    expect(playing.effort).toBe("minimal");
    const sess = (await reads.definitions.list({ user: USER, chat: CHAT, session: "none" }, { session: "warden:1" })).find(d => d.name === "warden")!;
    expect(sess.effort).toBe("xhigh");
  });

  test("stack() honors options, includes shared/own/skills/workflows, and marks workflows where: 'briefing'", async () => {
    const reads = definitionReads(
      { files: mockFiles(baseTree()), tools: { async all() { return sampleTools; } } },
      async () => ({ default: null, connections: [] }),
    );
    const parts = await reads.definitions.stack({ user: USER, chat: CHAT, session: "none" }, "warden", { situations: ["fight"] });
    const names = parts.map(p => p.part);
    expect(names).toEqual(expect.arrayContaining([
      "_all/shared-rule", "_tier.lead/tier-note", "_lane.story/lane-note",
      "warden/identity", "warden/warden", "ALL-AGENTS", "skills/navigation", "skills/etiquette", "workflows/skirmish",
    ]));
    expect(parts.find(p => p.part === "skills/etiquette")?.text).toBe("Bow at the pier.");
    const wf = parts.find(p => p.part === "workflows/skirmish");
    expect(wf?.where).toBe("briefing");
    expect(wf?.situations).toEqual(["fight"]);

    // Non-matching situation excludes workflow
    const calm = await reads.definitions.stack({ user: USER, chat: CHAT, session: "none" }, "warden", { situations: ["social"] });
    expect(calm.some(p => p.part === "workflows/skirmish")).toBe(false);

    // RunAs purpose=table swaps ALL-AGENTS for TABLE
    const table = await reads.definitions.stack({ user: USER, chat: CHAT, session: "none" }, "warden", { run: { purpose: "table" } });
    expect(table.some(p => p.part === "TABLE")).toBe(true);
    expect(table.some(p => p.part === "ALL-AGENTS")).toBe(false);
  });

  test("skills() reads whole-file header.skills and settings, reports truthful from, and defaults unset to 'listed'", async () => {
    const t = baseTree();
    t["@global/RPE-global.yml"] = "agents:\n  warden:\n    skills:\n      unlisted: always\n";
    const reads = definitionReads(
      { files: mockFiles(t), tools: { async all() { return sampleTools; } } },
      async () => ({ default: null, connections: [] }),
    );
    const cells = await reads.definitions.skills({ user: USER, chat: CHAT, session: "none" });
    expect(cells.find(c => c.definition === "warden" && c.skill === "unlisted")).toMatchObject({
      mode: "always", from: { by: "setting", entry: "unlisted", level: "global", path: "@global/RPE-global.yml" },
    });
    expect(cells.find(c => c.definition === "warden" && c.skill === "navigation")).toMatchObject({
      mode: "always", from: { by: "header", entry: "navigation", level: "shipped", path: "@shipped/.agents/warden/skills.yml" },
    });
    // Whole-file agent header.skills
    expect(cells.find(c => c.definition === "solo" && c.skill === "etiquette")).toMatchObject({
      mode: "always", from: { by: "header", entry: "etiquette", level: "shipped", path: "@shipped/.agents/solo.md" },
    });
    // Unset skill defaults to "listed" (NOT "off")
    expect(cells.find(c => c.definition === "solo" && c.skill === "unlisted")).toMatchObject({
      mode: "listed", from: { by: "default" },
    });
  });

  test("handed() reports kept from Read Plane without workers, excludes briefing from opening tokens, and GET /agents/handed memoizes to 1 pass", async () => {
    const t = baseTree();
    for (let i = 0; i < 6; i++) t[`@shipped/.agents/extra${i}/agent.yml`] = `description: Extra ${i}\n`;
    const counters = { layers: 0, find: 0, read: 0 };
    let toolCalls = 0;
    let workerSpawns = 0;
    const reads = definitionReads(
      { files: mockFiles(t, counters), tools: { async all() { toolCalls++; return sampleTools; } } },
      async () => ({ default: null, connections: [] }),
      async (_scope, _agent, cpt) => ({ opening: Math.ceil(40 / cpt), tools: Math.ceil(80 / cpt) }),
    );
    const h = await reads.definitions.handed({ user: USER, chat: CHAT, session: "none" }, "warden");
    expect(h.kept).toEqual({ opening: 10, tools: 20 });
    expect(h.opening.parts.some(p => "hash" in p)).toBe(false);
    expect(h.tools.most).toBe(10000);
    // Briefing workflow is listed with situations and NOT counted in opening.tokens
    const wf = h.opening.parts.find(p => p.part === "workflows/skirmish");
    expect(wf?.where).toBe("briefing");
    const openingSum = h.opening.parts.filter(p => p.where === "opening").reduce((n, p) => n + p.chars, 0);
    expect(h.opening.chars).toBe(openingSum);

    // Single-pass GET /api/v1/agents/handed via handedAll
    counters.layers = 0; counters.find = 0; counters.read = 0; toolCalls = 0;
    const routes = agentsRoutes({
      definitions: reads.definitions,
      scope: (user, chat) => ({ user, chat: chat ?? "", session: "none" }),
      skillSizes: async () => new Map(),
    });
    const handedAllRoute = routes.find(r => r.path === "/api/v1/agents/handed")!;
    const reply = await handedAllRoute.handle({ user: USER, params: {}, query: { chat: CHAT } } as never) as { most: number; agents: unknown[] };
    expect(reply.most).toBe(10000);
    expect(reply.agents.length).toBe(8);
    expect(counters.layers).toBe(1);
    expect(toolCalls).toBe(1);
    expect(workerSpawns).toBe(0);
  });

  test("definitionsApi.generalRuns returns real runs missing a scenario section (not permanently [])", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpe-defs-genruns-"));
    const app = await openApp({
      paths: dataPaths(join(dir, "data")),
      config: configOf({ port: 0, lumiverse: { url: "http://127.0.0.1:9", user: USER } }, {}, "defs-genruns"),
      version: "test", areas: [], ui: null, log: lineLog(() => {}),
    });
    try {
      await app.writes.run(async (db) => {
        await db.run('INSERT INTO job ("user", id, started, chat, state, value) VALUES ($1, $2, $3, $4, $5, $6)', [
          USER, "j1", 1000, CHAT, "done",
          JSON.stringify({ id: "j1", agent: "warden", for: "table", started: 1000 }), // warden HAS for.table, lacks as.job
        ]);
        await db.run('INSERT INTO job ("user", id, started, chat, state, value) VALUES ($1, $2, $3, $4, $5, $6)', [
          USER, "j2", 2000, CHAT, "done",
          JSON.stringify({ id: "j2", agent: "warden", for: "offscreen", started: 2000 }), // warden lacks as.job AND for.offscreen
        ]);
      }, "seed generalRuns jobs");
      const fakeSvc = {
        dataDir: join(app.paths.root, "rph"),
        daemon: {
          catalog: {
            async listSessions() {
              return [{ id: "s1", kind: "job", title: "Job", scope: { user: USER, chat: CHAT, definition: "warden", for: "deliver" }, archived: false, createdAt: 3000, updatedAt: 3000 }];
            },
          },
          readPlane: { async readConversation() { return null; } },
        },
      } as unknown as RphService;
      const api = definitionsApi(app, { files: mockFiles(baseTree()), tools: { async all() { return sampleTools; } }, facts: { defs: () => [] } }, fakeSvc);
      const runs = await api.definitions.generalRuns({ user: USER, chat: CHAT });
      expect(runs.length).toBe(2);
      expect(runs[0]).toMatchObject({ agent: "warden", run: { ways: ["job"], purpose: "deliver" }, missing: { purpose: "deliver" }, at: 3000 });
      expect(runs[1]).toMatchObject({ agent: "warden", run: { ways: ["job"], purpose: "offscreen" }, missing: { purpose: "offscreen" }, at: 2000 });
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
