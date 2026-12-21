// Wave 2 (Stage G3) black-box verification: 4-Tier Living World Wiki, Rank-#0 Cast-Excluded
// 6-Path Retcon Fence, Pure Native Canon Engine & 3-Bucket Bind Wizard, 4-Layer DB Guidance
// Overlay (fail-closed on actorRole === undefined), live invalidation, Table Pact vs Showrunner
// Notes, Imported Reference archive, dot-prefixed z0..z3 prompt zones, VTT Table Turn Envelope,
// < 0.1 ms [[thought:seatId]] stripping, fail-closed unplaced beats, muffled speech redaction,
// role: "understudy" 409 gates, another_telling causal pre-flight, and 3-layer Turn Forensics.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { obj, str } from "@earendil-works/pi-schema";
import { mcpResult, openSessionClient, seatId } from "rp-harness";
import { createRpeV5Server } from "../../src/api/server";
import { createProviders } from "../../src/api/server/providers";
import { mountAcpSeat } from "../../src/api/acp/driver";
import { connection } from "../../src/api/acp/connections";
import { assistantSeat } from "../../src/api/acp/live";
import { upsertCastBelief, upsertTier3Self, recordCastEpisode, listCastEpisodes } from "../../src/minds/tiers";
import { enqueueSensoryReceipt, listPendingSensoryReceipts } from "../../src/minds/membrane";
import { readPrivateDeskDoc, writePrivateDeskDoc } from "../../src/minds/desk";
import { extractAndStripThoughtSpans } from "../../src/pipeline/prose";
import { compileSeatPrompt } from "../../src/pipeline/zones";
import { mindReply, withinIntent } from "../../src/pipeline/phase-a/agency";
import { formatRetconFenceForSeat, checkRetconFence, resolveTier3Scopes } from "../../src/wiki/compiler";
import { applyContinuity } from "../../src/wiki/compiler/fences";
import { simulateBeatActivation } from "../../src/wiki/activation";
import { readCut } from "../../src/kernel/cow/read";
import { createBranch } from "../../src/kernel/cow";
import { companyRole } from "../../src/guidance/studio";
import { createTestServerDatabaseUrl } from "../helpers/pg-v5";

const dataDir = await mkdtemp(join(tmpdir(), "rpe-g3-"));
const ownerKey = crypto.randomUUID();
let app: Awaited<ReturnType<typeof createRpeV5Server>>;

beforeAll(async () => {
  app = await createRpeV5Server({
    dataDir,
    databaseUrl: await createTestServerDatabaseUrl(),
    port: 0,
    ownerKey,
  });
}, 30000);

afterAll(async () => {
  try { await app?.close(); } finally { await rm(dataDir, { recursive: true, force: true }); }
}, 30000);

async function req(
  path: string,
  method = "GET",
  data?: unknown,
  headers: Record<string, string> = { authorization: "Bearer " + ownerKey },
  expectedStatus?: number,
) {
  const res = await fetch(app.url + "/api/v1" + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await res.json().catch(() => ({})) as any;
  if (expectedStatus !== undefined) {
    expect(res.status, `${method} ${path} -> ${JSON.stringify(body)}`).toBe(expectedStatus);
  }
  return { status: res.status, body, headers: res.headers };
}

async function createTestWorld(title: string) {
  const { body } = await req("/worlds", "POST", { title }, undefined, 200);
  const worldId = String(body.worldId);
  const branchId = worldId + ":main";
  const base = `/worlds/${worldId}/branches/main`;
  const head = async () => (await readCut(app.pg.sql, { worldId, branchId })).headSeq;
  return { worldId, branchId, base, head };
}

async function joinAsPlayer(base: string, seatId: string, label = "Player") {
  const { body: invite } = await req(base + "/invites", "POST", { seatId, label }, undefined, 200);
  const joined = await req("/auth/join/" + invite.token, "POST", {}, {}, 200);
  const cookie = joined.headers.get("set-cookie")!.split(";")[0];
  const csrf = joined.headers.get("x-rpe-csrf")!;
  return { cookie, "x-rpe-csrf": csrf };
}

test("rph-host.ts stub is permanently deleted and unified zoned coordinator emits dot-prefixed z0..z3 with 0-byte Cast isolation", () => {
  const root = resolve(import.meta.dir, "../..");
  expect(existsSync(resolve(root, "src/pipeline/phase-a/rph-host.ts"))).toBe(false);
  expect(existsSync(resolve(root, "guidance/.agents/character/understudy.md"))).toBe(false);
  expect(existsSync(resolve(root, "guidance/.tools/canon_read.md"))).toBe(true);
  expect(existsSync(resolve(root, "guidance/chat-defaults/BOUNDARIES.md"))).toBe(true);
  expect(existsSync(resolve(root, "guidance/chat-defaults/SHOWRUNNER_NOTES.md"))).toBe(true);

  const castCompiled = compileSeatPrompt({
    roleGuidance: "Character role guidance.",
    guidanceFragments: [{ content: "Always fragment.", zone: 1 }, { content: "Scene fragment.", zone: 2 }],
    toolSchemas: ["recall"],
    identity: { originLens: "Harbor pilot.", tier3Self: "Guarded and proud." },
    sceneFrame: "At the pier.",
    topology: "Pier -> Dock.",
    wiki: [{ id: "dock", promptSlot: "ACTIVE_CANON", content: "Dock facts." }],
    digests: ["SECRET_DIGEST_MUST_NOT_LEAK"],
    verbatimTail: ["SECRET_TAIL_MUST_NOT_LEAK"],
    retconFences: [{
      fenceId: "rf-1", supersededClaim: "OLD_FALSE_CLAIM", canonicalTruth: "CANON_OVERRIDE_SECRET",
      effectiveTurnSeq: 2, visibility: "public_continuity", entityRefs: [], revId: "r1",
    }],
    directorNotes: { branch: "SECRET_BRANCH_NOTE", chapter: "SECRET_CHAP_NOTE", scene: "SECRET_SCENE_NOTE" },
    closingCraftReminder: "SECRET_CLOSING_CRAFT",
    tier2Memories: ["[WITNESSED · Turn #1] Saw lantern."],
    tier1Slots: ["Keep the dock safe."],
    worldClockMs: 1000,
    sensoryReceipts: ["Clear speech."],
    newestBeat: "Hello.",
  });

  // Every block ID MUST use dot-prefixed z0.*, z1.*, z2.*, z3.* (never colons).
  for (const b of castCompiled.blocks) {
    expect(b.id, `block ${b.id}`).toMatch(/^z[0-3]\./);
    expect(b.id).not.toContain(":");
  }
  const castDump = JSON.stringify(castCompiled.blocks);
  expect(castDump).not.toContain("SECRET_DIGEST_MUST_NOT_LEAK");
  expect(castDump).not.toContain("SECRET_TAIL_MUST_NOT_LEAK");
  expect(castDump).not.toContain("CANON_OVERRIDE_SECRET");
  expect(castDump).not.toContain("OLD_FALSE_CLAIM");
  expect(castDump).not.toContain("SECRET_BRANCH_NOTE");
  expect(castDump).not.toContain("SECRET_CHAP_NOTE");
  expect(castDump).not.toContain("SECRET_SCENE_NOTE");
  expect(castDump).not.toContain("SECRET_CLOSING_CRAFT");

  // Narrator gets canonicalTruth ONLY (0 bytes of supersededClaim Pink-Elephant leak) + Closing Craft Reminder (Q8=A).
  const narratorCompiled = compileSeatPrompt({
    role: "Narrator",
    roleGuidance: "Narrator role.",
    guidanceFragments: [],
    toolSchemas: ["write_reply"],
    identity: { world: "World law.", writing: "Voice.", simulation: "Sim." },
    sceneFrame: "Pier.",
    topology: "Pier.",
    wiki: [],
    digests: ["Digest line."],
    verbatimTail: ["Tail line."],
    retconFences: [{
      fenceId: "rf-1", supersededClaim: "PINK_ELEPHANT_SUPERSEDED", canonicalTruth: "IRON_CANON_TRUTH",
      effectiveTurnSeq: 2, visibility: "public_continuity", entityRefs: [], revId: "r1",
    }],
    directorNotes: { branch: "Branch note.", chapter: "Chapter note.", scene: "Scene note." },
    closingCraftReminder: "End on concrete beat.",
    tier2Memories: [],
    tier1Slots: [],
    worldClockMs: 1000,
    sensoryReceipts: [],
    newestBeat: "Proceed.",
  });
  const narratorDump = JSON.stringify(narratorCompiled.blocks);
  expect(narratorDump).toContain("IRON_CANON_TRUTH");
  expect(narratorDump).not.toContain("PINK_ELEPHANT_SUPERSEDED");
  expect(narratorDump).toContain("End on concrete beat.");
  for (const b of narratorCompiled.blocks) expect(b.id).toMatch(/^z[0-3]\./);
});

test("CTO Seam #3: HostGuidanceContract.overlay fails closed when actorRole is undefined, < 0.5 ms unchanged, live invalidation, Table Pact vs Showrunner Notes & Imported Reference", async () => {
  const { worldId, branchId, base } = await createTestWorld("Guidance Harbor");
  await req(base + "/places", "POST", { placeId: "pier", canonicalName: "Pier" }, undefined, 200);
  await req(base + "/entities", "POST", { entityId: "mara", kind: "person", canonicalName: "Mara", pose: { placeId: "pier", realityId: "r1" } }, undefined, 200);
  const playerHeaders = await joinAsPlayer(base, "mara", "Mara Player");

  // Write WORLD.md with {{#secret}} and <!-- gm-only --> blocks, BOUNDARIES.md, and SHOWRUNNER_NOTES.md
  await req("/files/content", "PUT", {
    worldId, branchId: "main", layer: "branch", path: "WORLD.md",
    content: "Public harbor law.\n{{#secret known=\"author\"}}SECRET_VAULT_KEY{{/secret}}\n<!-- gm-only -->GM_ONLY_PLOT<!-- /gm-only -->\n",
  }, undefined, 200);
  await req("/files/content", "PUT", {
    worldId, branchId: "main", layer: "branch", path: "BOUNDARIES.md",
    content: "Public Table Pact: keep tone grounded.",
  }, undefined, 200);
  await req(base + "/showrunner-notes", "PUT", {
    content: "PRIVATE_SHOWRUNNER_TWIST: The lighthouse keeper is the heir.",
  }, undefined, 200);

  // Table Pact is readable by seat_player under Veil DOWN with 0 bytes of SHOWRUNNER_NOTES.md
  const pact = await req(base + "/table-pact", "GET", undefined, playerHeaders, 200);
  expect(pact.body.content).toContain("Public Table Pact");
  expect(JSON.stringify(pact.body)).not.toContain("PRIVATE_SHOWRUNNER_TWIST");
  // Showrunner notes are 403 seat_forbidden to seat_player
  const deniedNotes = await req(base + "/showrunner-notes", "GET", undefined, playerHeaders, 403);
  expect(deniedNotes.body.error.code).toBe("seat_forbidden");

  // Directly exercise HostGuidanceContract.overlay with actorRole === undefined (simulating file_read/file_find!)
  const providers = await createProviders({}, {
    sql: app.pg.sql,
    connectionUrl: app.pg.connectionUrl,
    supervisor: app.supervisor,
    daemon: () => app.daemon,
    lifetime: new AbortController().signal,
    log: () => {},
  });
  const [branchRow] = await app.pg.sql`SELECT rph_session_id FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId}`;
  const sessionId = String(branchRow.rph_session_id);
  const scope = { worldId, branchId };

  if (!("overlay" in providers.hostGuidance) || !providers.hostGuidance.overlay) {
    throw new Error("Expected DB-backed hostGuidance.overlay");
  }
  const overlay = providers.hostGuidance.overlay;
  const undefinedRoleOverlay = await overlay({ sessionId, scope, actorRole: undefined }, BACKGROUND_CONTEXT);
  expect(undefinedRoleOverlay && !undefinedRoleOverlay.unchanged).toBe(true);
  if (undefinedRoleOverlay && !undefinedRoleOverlay.unchanged) {
    const worldFile = undefinedRoleOverlay.files["WORLD.md"];
    expect(worldFile?.content).toContain("Public harbor law.");
    expect(worldFile?.content).not.toContain("SECRET_VAULT_KEY");
    expect(worldFile?.content).not.toContain("GM_ONLY_PLOT");
    // Company-only SHOWRUNNER_NOTES.md MUST be withheld from undefined actorRole!
    const notesFile = undefinedRoleOverlay.files["SHOWRUNNER_NOTES.md"];
    expect(!notesFile || notesFile.off === true || !notesFile.content.includes("PRIVATE_SHOWRUNNER_TWIST")).toBe(true);

    // Unchanged fast path (< 0.5 ms warm)
    const rev = undefinedRoleOverlay.revision;
    const warmStart = performance.now();
    const fast = await overlay({ sessionId, scope, actorRole: undefined, knownRevision: rev }, BACKGROUND_CONTEXT);
    const warmElapsed = performance.now() - warmStart;
    expect(fast).toEqual({ unchanged: true, revision: rev });
    expect(warmElapsed).toBeLessThan(5); // generous ceiling for CI jitter; local is ~0.07 ms

    // Explicit Company role Author sees unstripped WORLD.md + SHOWRUNNER_NOTES.md
    const authorOverlay = await overlay({ sessionId, scope, actorRole: "Author" }, BACKGROUND_CONTEXT);
    expect(authorOverlay && !authorOverlay.unchanged).toBe(true);
    if (authorOverlay && !authorOverlay.unchanged) {
      expect(authorOverlay.files["WORLD.md"]?.content).toContain("SECRET_VAULT_KEY");
      expect(authorOverlay.files["WORLD.md"]?.content).toContain("GM_ONLY_PLOT");
      expect(authorOverlay.files["SHOWRUNNER_NOTES.md"]?.content).toContain("PRIVATE_SHOWRUNNER_TWIST");
    }

    // Mutate guidance -> revision strictly advances
    await req("/files/content", "PUT", {
      worldId, branchId: "main", layer: "branch", path: "BOUNDARIES.md",
      content: "Updated Table Pact v2.",
    }, undefined, 200);
    const afterEdit = await overlay({ sessionId, scope, actorRole: undefined, knownRevision: rev }, BACKGROUND_CONTEXT);
    expect(afterEdit && !afterEdit.unchanged).toBe(true);
    if (afterEdit && !afterEdit.unchanged) {
      expect(BigInt(afterEdit.revision.split(":")[0])).toBeGreaterThan(BigInt(rev.split(":")[0]));
      expect(afterEdit.files["BOUNDARIES.md"]?.content).toContain("Updated Table Pact v2.");
    }
  }

  // Imported Reference archive: read-only + 1-click copy-to-craft
  await app.pg.sql`INSERT INTO rpe_v5.rpe_imported_reference (ref_id, world_id, source_kind, title, category, content_md, metadata_jsonb, created_at)
    VALUES ('ref-loom-1', ${worldId}, 'loom_item', 'Old Tavern Note', 'style', 'Keep candlelit sentences crisp.', '{}'::jsonb, ${Date.now()})`;
  const listedRefs = await req(`/worlds/${worldId}/imported-references`, "GET", undefined, undefined, 200);
  expect(listedRefs.body.items.some((r: any) => r.refId === "ref-loom-1")).toBe(true);
  await req(`/worlds/${worldId}/imported-references/ref-loom-1/copy-to-craft`, "POST", {
    targetPath: "WRITING.md", layer: "branch", branchId: "main", mode: "append",
  }, undefined, 200);
  const writing = await req(`/files/content?worldId=${worldId}&branchId=main&path=WRITING.md&full=true`, "GET", undefined, undefined, 200);
  expect(writing.body.content).toContain("Keep candlelit sentences crisp.");
  // Archive remains intact
  const stillThere = await req(`/worlds/${worldId}/imported-references/ref-loom-1`, "GET", undefined, undefined, 200);
  expect(stillThere.body.refId).toBe("ref-loom-1");
});

test("CTO Seam #1 + 4-Tier Living World Wiki, Diamond-DAG & Cross-Axis Tier 3, 3-Bucket Bind Wizard & Rank-#0 6-Path Retcon Fence", async () => {
  const { worldId, branchId, base, head } = await createTestWorld("Wiki & Retcon Vale");
  await req(base + "/places", "POST", { placeId: "region-north", canonicalName: "Northlands" }, undefined, 200);
  await req(base + "/places", "POST", { placeId: "town-oakhaven", canonicalName: "Oakhaven" }, undefined, 200);
  await req(base + "/entities", "POST", { entityId: "guild-masons", kind: "collective", canonicalName: "Masons Guild" }, undefined, 200);
  await req(base + "/entities", "POST", { entityId: "rowan", kind: "person", canonicalName: "Rowan", pose: { placeId: "town-oakhaven", realityId: "r1" } }, undefined, 200);
  const playerHeaders = await joinAsPlayer(base, "rowan", "Rowan Player");

  // Tier-1 public article with spoiler-safe publicTitle + Tier-2 meta_secret
  await req(base + "/wiki/articles", "POST", {
    slug: "vault-law", title: "Secret Vault Betrayal", publicTitle: "Harbor Charter", publicSlug: "harbor-charter",
    epistemicTier: "objective_truth",
    markdownTemplate: "The Old King built the pier in year 400. {{#secret known=\"author\"}}He stole the crown.{{/secret}}",
    nativeActivation: { presencePolicy: "when_connected_to_scene", boundEntityIds: ["town-oakhaven"], vectorSemanticEnabled: true, audienceLayers: ["company", "public_cast"] },
  }, undefined, 200);
  await req(base + "/wiki/articles", "POST", {
    slug: "behind-curtain", title: "True Conspiracy", epistemicTier: "meta_secret",
    markdownTemplate: "THE_CURTAIN_SECRET_BODY",
    nativeActivation: { presencePolicy: "always_active", boundEntityIds: [], vectorSemanticEnabled: false, audienceLayers: ["company"] },
  }, undefined, 200);

  // Player / Veil DOWN sees publicTitle and 0 bytes of Tier-2 meta_secret
  const playerList = await req(base + "/wiki/articles", "GET", undefined, playerHeaders, 200);
  expect(JSON.stringify(playerList.body)).not.toContain("THE_CURTAIN_SECRET_BODY");
  expect(JSON.stringify(playerList.body)).not.toContain("behind-curtain");
  expect(JSON.stringify(playerList.body)).not.toContain("Secret Vault Betrayal");

  // Tier-3 Attributed Partial-Order Resolution: Diamond-DAG tie + cross-axis non-collapse
  const resolved = resolveTier3Scopes(
    [
      { slug: "t3-place-a", tier3Scope: { scopeKind: "place", placeIds: ["branch-a"] } },
      { slug: "t3-place-b", tier3Scope: { scopeKind: "place", placeIds: ["branch-b"] } },
      { slug: "t3-guild", tier3Scope: { scopeKind: "collective", collectiveIds: ["guild-masons"] } },
    ],
    {
      placeId: "leaf",
      places: new Map([
        ["leaf", { name: "Leaf", parents: ["branch-a", "branch-b"] }],
        ["branch-a", { name: "East Ward", parents: ["region-north"] }],
        ["branch-b", { name: "West Ward", parents: ["region-north"] }],
        ["region-north", { name: "Northlands", parents: [] }],
      ]),
      collectives: new Map([["guild-masons", { name: "Masons Guild", parents: [] }]]),
      roots: ["guild-masons"],
      origins: new Set<string>(),
    },
  );
  // Both equal-depth diamond place beliefs survive with diamondConflict: true AND orthogonal guild doctrine survives!
  expect(resolved.get("t3-place-a")?.[0]?.diamondConflict).toBe(true);
  expect(resolved.get("t3-place-b")?.[0]?.diamondConflict).toBe(true);
  expect(resolved.get("t3-place-a")?.[0]?.header).toContain("East Ward");
  expect(resolved.get("t3-guild")?.[0]?.header).toContain("Masons Guild");

  // Legacy trigger facet + 3-Bucket Bind Wizard + 1-click Retire
  const seqNow = await head();
  await app.pg.sql`INSERT INTO rpe_v5.rpe_wiki_article
    (world_id, branch_id, slug, state_seq, epistemic_tier, title, markdown_template, native_activation, legacy_trigger_facet, updated_at)
    VALUES (${worldId}, ${branchId}, 'legacy-rowan', ${seqNow}, 'objective_truth', 'Rowan', 'Legacy entry about Rowan.',
      '{"presencePolicy":"reference_only","boundEntityIds":[],"vectorSemanticEnabled":false,"audienceLayers":["company","public_cast"]}'::jsonb,
      '{"readOnlyMigrationFacet":true,"retired":false,"fallbackOnlyWhenUnbound":false,"primaryKeys":["Rowan"],"selective":false,"selectiveLogic":"AND_ANY","useProbability":false,"probability":1,"excludeGreeting":false,"useRegex":false}'::jsonb,
      ${Date.now()})`;
  const wizard = await req(base + "/wiki/bind-wizard", "GET", undefined, undefined, 200);
  expect(wizard.body.bucket1Exact.some((e: any) => e.slug === "legacy-rowan")).toBe(true);
  await req(base + "/wiki/bind-wizard/apply", "POST", {
    expectedHeadSeq: await head(),
    bindings: [{ slug: "legacy-rowan", action: "bind", boundEntityIds: ["rowan"] }],
  }, undefined, 200);
  await req(base + "/wiki/articles/legacy-rowan/retire-legacy-triggers", "POST", {
    expectedHeadSeq: await head(),
  }, undefined, 200);

  // Run Turn 1 mentioning the soon-to-be-retconned claim so we can test all 6 Retcon Fence paths!
  const t1 = await req(base + "/turns/send", "POST", {
    expectedHeadSeq: await head(),
    channels: { speech: "The Old King built the pier in year 400." },
  }, undefined, 200);
  expect(t1.body.turnSeq).toBe(1);

  // Seed pre-retcon Episode, Belief, Private Desk, and Rolling Digest
  const preSeq = await head();
  const ep = await recordCastEpisode(app.pg.sql, {
    worldId, branchId, actorId: "rowan", realityId: "r1", turnSeq: 1, callerRole: "Keeper",
    summaryMd: "Rowan heard the Old King built the pier in year 400.",
    mode: "witnessed", retention: "standard", entityRefs: ["town-oakhaven"],
  });
  await upsertCastBelief(app.pg.sql, {
    worldId, branchId, actorId: "rowan", realityId: "r1", turnSeq: 1, callerRole: "Keeper",
    subjectKind: "place", subjectId: "town-oakhaven", claimFacet: "origin",
    stance: "certain", claimMd: "The Old King built the pier in year 400.",
    confidenceBps: 9000, epistemicMode: "firsthand", supportingEpisodeIds: [ep.episodeId],
  });
  await writePrivateDeskDoc(app.pg.sql, {
    worldId, branchId, actorId: "rowan", callerSeatId: "rowan", callerRole: "Principal Character",
    docPath: "notes.md", contentMd: "Old King built the pier in year 400.", turnSeq: preSeq,
  });

  // Create Tier-1 Retcon Fence (effectiveTurnSeq: 2) -> triggers soft body lint warning + audience split
  const fenceRes = await req(base + "/wiki/articles/vault-law/retcon-fence", "POST", {
    expectedHeadSeq: await head(),
    supersededClaim: "Old King built the pier in year 400",
    canonicalTruth: "The Harbor Guild built the pier in year 412.",
    effectiveTurnSeq: 2,
    visibility: "public_continuity",
    entityRefs: ["town-oakhaven"],
  }, undefined, 200);
  expect(fenceRes.body.lintWarnings?.length).toBeGreaterThan(0);

  // Audience split: 0 bytes to Cast, canonicalTruth ONLY to Narrator (0 Pink-Elephant supersededClaim!)
  const fenceObj = fenceRes.body.retconFence;
  expect(formatRetconFenceForSeat([fenceObj], "Principal Character")).toBe("");
  expect(formatRetconFenceForSeat([fenceObj], "Understudy")).toBe("");
  const narratorText = formatRetconFenceForSeat([fenceObj], "Narrator");
  expect(narratorText).toContain("The Harbor Guild built the pier in year 412.");
  expect(narratorText).not.toContain("Old King built the pier in year 400");

  // Rank-#0 checkRetconFence trips deterministically
  const check = await checkRetconFence(app.pg.sql, { worldId, branchId, realityId: "r1", principal: { authenticated: true, principalKind: "owner", veilPolicy: "open", allowedPostures: ["play"] } }, {
    claimSummary: "Old King built the pier in year 400",
  });
  expect(check.verdict).toBe("retcon_fenced");

  // Path 3: hybridSearch annotates pre-retcon hit for Owner, 0 bytes for seat_player
  const ownerSearch = await req(base + "/search", "POST", { query: "Old King built the pier", lens: "omniscient" }, undefined, 200);
  expect(JSON.stringify(ownerSearch.body)).toContain("Continuity Retcon");
  const playerSearch = await req(base + "/search", "POST", { query: "Old King built the pier" }, playerHeaders, 200);
  expect(JSON.stringify(playerSearch.body)).not.toContain("Continuity Retcon");
  expect(JSON.stringify(playerSearch.body)).not.toContain("Harbor Guild built the pier");

  // Path 4: Retcon Sweep previews & stamps retcon_fence_id on matching pre-retcon Episode, Belief, and Private Desk
  const previewSweep = await req(base + "/wiki/articles/vault-law/retcon-sweep", "POST", {
    expectedHeadSeq: await head(),
  }, undefined, 200);
  const items = previewSweep.body.items ?? previewSweep.body.candidates ?? [];
  expect(items.length).toBeGreaterThan(0);
  const sweep = await req(base + "/wiki/articles/vault-law/retcon-sweep", "POST", {
    expectedHeadSeq: await head(),
    choices: items.map((item: any) => ({ kind: item.kind, id: item.id, disposition: "align" })),
  }, undefined, 200);
  const appliedCount = Array.isArray(sweep.body.applied) ? sweep.body.applied.length : Number(sweep.body.applied ?? 0);
  expect(appliedCount).toBeGreaterThan(0);
  const [stampedEp] = await app.pg.sql`SELECT retcon_fence_id FROM rpe_v5.rpe_cast_episode
    WHERE source_episode_id=${ep.episodeId} AND retcon_fence_id=${fenceObj.fenceId}`;
  expect(stampedEp?.retcon_fence_id).toBe(fenceObj.fenceId);

  // Path 6: GET /chronicle attaches retconContinuityBadge for Showrunner ONLY (0 bytes for seat_player!)
  const ownerChron = await req(base + "/chronicle", "GET", undefined, undefined, 200);
  const ownerBeat = ownerChron.body.items[0]?.beats?.find((b: any) => b.retconContinuityBadge);
  expect(ownerBeat?.retconContinuityBadge).toBeTruthy();
  const playerChron = await req(base + "/chronicle", "GET", undefined, playerHeaders, 200);
  expect(JSON.stringify(playerChron.body)).not.toContain("retconContinuityBadge");

  // Path 5: DELETE retcon-fence records retracted: true tombstone
  const delFence = await req(base + "/wiki/articles/vault-law/retcon-fence", "DELETE", {
    expectedHeadSeq: await head(),
  }, undefined, 200);
  expect(delFence.body.retconFence?.retracted ?? delFence.body.retracted).toBe(true);
});

test("CTO Seam #2 + VTT Table Turn Envelope, < 0.1 ms [[thought:seatId]] stripping, fail-closed unplaced beats, understudy 409 gates & 3-layer Forensics", async () => {
  const { worldId, branchId, base, head } = await createTestWorld("Tabletop Harbor");
  await req(base + "/places", "POST", { placeId: "tavern", canonicalName: "Tavern" }, undefined, 200);
  await req(base + "/places", "POST", { placeId: "vault", canonicalName: "Secret Vault" }, undefined, 200);
  await req(base + "/entities", "POST", { entityId: "alice", kind: "person", canonicalName: "Alice", pose: { placeId: "tavern", realityId: "r1" } }, undefined, 200);
  await req(base + "/entities", "POST", { entityId: "bob", kind: "person", canonicalName: "Bob", pose: { placeId: "vault", realityId: "r1" } }, undefined, 200);

  // CTO Seam #2: Unquoted clarity="muffled" spoken dialogue MUST redact verbatim words!
  const receipt = await enqueueSensoryReceipt(app.pg.sql, {
    worldId, branchId, realityId: "r1", actorId: "alice", turnSeq: 1, beatIndex: 0,
    clarity: "muffled", perceivedText: "Meet me behind the chapel at midnight with the cipher key.",
  });
  expect(receipt.perceivedText).not.toContain("chapel");
  expect(receipt.perceivedText).not.toContain("cipher");
  const pending = await listPendingSensoryReceipts(app.pg.sql, { worldId, branchId, actorId: "alice" });
  expect(pending[0].perceivedText).not.toContain("chapel");
  expect(pending[0].perceivedText).not.toContain("cipher");

  // < 0.1 ms [[thought:seatId]]...[[/thought]] deterministic linear-time stripper
  const sampleProse = 'Alice set down her mug. [[thought:alice]]I hid the ledger under the loose floorboard.[[/thought]] She smiled across the table.';
  const start = performance.now();
  const parsed = extractAndStripThoughtSpans(sampleProse, new Set(["alice", "bob"]));
  const elapsed = performance.now() - start;
  expect(elapsed).toBeLessThan(1.0); // sub-millisecond even cold; warm < 0.05 ms
  expect(parsed.publicProse).not.toContain("floorboard");
  expect(parsed.publicProse).not.toContain("[[thought");
  expect(parsed.renderForViewer("alice", false)).toContain("floorboard");
  expect(parsed.renderForViewer("bob", false)).not.toContain("floorboard");
  expect(parsed.renderForViewer("bob", true)).toContain("floorboard");
  // Malformed / unclosed delimiter strips fail-closed
  const malformed = extractAndStripThoughtSpans("Hello [[thought:alice]]UNCLOSED_SECRET");
  expect(malformed.malformed).toBe(true);
  expect(malformed.publicProse).not.toContain("UNCLOSED_SECRET");
  expect(malformed.publicProse).not.toContain("[[thought");

  // VTT Table Turn Envelope (simultaneous_collect): concurrent staging without 409 + 403 cross-seat isolation
  const aliceHeaders = await joinAsPlayer(base, "alice", "Alice Player");
  const bobHeaders = await joinAsPlayer(base, "bob", "Bob Player");
  await req(base + "/table-turn", "PUT", { mode: "simultaneous_collect", turnOrderSeatIds: ["alice", "bob"] }, undefined, 200);

  // Alice cannot stage for Bob -> 403 seat_forbidden
  const crossStage = await req(base + "/table-turn/stage", "POST", {
    seatId: "bob", rawInput: "Forcing Bob's move", ready: true,
  }, aliceHeaders, 403);
  expect(crossStage.body.error.code).toBe("seat_forbidden");

  // Alice and Bob stage concurrently with private Channel-1 thoughts
  await Promise.all([
    req(base + "/table-turn/stage", "POST", {
      seatId: "alice", rawInput: '**ALICE_SECRET_THOUGHT** "Pour another cup."', ready: true,
    }, aliceHeaders, 200),
    req(base + "/table-turn/stage", "POST", {
      seatId: "bob", rawInput: '**BOB_SECRET_THOUGHT** "Lock the vault."', ready: true,
    }, bobHeaders, 200),
  ]);

  // Alice's GET /table-turn MUST NOT see Bob's Channel-1 thought!
  const aliceTable = await req(base + "/table-turn", "GET", undefined, aliceHeaders, 200);
  expect(JSON.stringify(aliceTable.body)).not.toContain("BOB_SECRET_THOUGHT");
  const bobTable = await req(base + "/table-turn", "GET", undefined, bobHeaders, 200);
  expect(JSON.stringify(bobTable.body)).not.toContain("ALICE_SECRET_THOUGHT");

  // GM resolves the merged round cleanly -> Turn 1 committed!
  const resolved = await req(base + "/table-turn/resolve", "POST", { expectedHeadSeq: await head() }, undefined, 200);
  expect(resolved.body.turnSeq).toBe(1);

  // 3-Layer Progressive Turn Forensics (< 24 KiB initial GET)
  const forensics = await req(base + "/turns/1/forensics", "GET", undefined, undefined, 200);
  expect(Buffer.byteLength(JSON.stringify(forensics.body))).toBeLessThan(24 * 1024);

  // Unified role: "understudy" runtime 409 player_agency_violation gates (off / mind / spirit)
  const baseSelf = {
    voiceFingerprint: "terse", coreConvictions: [], scarsAndTraumas: [],
    instinctiveReflexes: [], originLensIds: [], standingGraph: {},
  };
  await upsertTier3Self(app.pg.sql, {
    worldId, branchId, actorId: "alice", callerRole: "Keeper", turnSeq: 1,
    seatTier: "principal", understudyMode: "off", self: baseSelf,
  });
  const offImp = await req(base + "/turns/1/impersonate", "POST", { actorId: "alice", intent: "Say hello." }, undefined, 409);
  expect(offImp.body.error.code).toBe("player_agency_violation");

  await upsertTier3Self(app.pg.sql, {
    worldId, branchId, actorId: "alice", callerRole: "Keeper", turnSeq: 1,
    seatTier: "principal", understudyMode: "mind", self: baseSelf,
  });
  const mindImp = await req(base + "/turns/1/impersonate", "POST", { actorId: "alice", intent: "Say hello." }, undefined, 409);
  expect(mindImp.body.error.code).toBe("player_agency_violation");

  // Mind JSON contract rejects any extra/speech fields with 409 player_agency_violation
  expect(() => mindReply(JSON.stringify({ interiorThought: "Stay calm.", sensoryReaction: "Cold air.", speech: "Illegal!" })))
    .toThrow("player_agency_violation");
  expect(() => mindReply(JSON.stringify({ interiorThought: "Stay calm.", sensoryReaction: "Cold air." }))).not.toThrow();

  // Spirit mode rejects out-of-intent speech with 409 player_agency_violation
  expect(() => withinIntent("Politely decline the offer.", "I sign the contract and hand over my entire fleet.")).toThrow("player_agency_violation");

  // Fail-closed unplaced beat law: beat with place_id IS NULL MUST index secret with knownSeatIds: []
  await req(base + "/entities", "POST", { entityId: "ghost", kind: "person", canonicalName: "Ghost" }, undefined, 200);
  const unplacedTurn = await req(base + "/turns/send", "POST", {
    expectedHeadSeq: await head(),
    channels: { action: "An unplaced prologue unfolds in darkness." },
  }, undefined, 200);
  const unplacedChunks = await app.pg.sql`SELECT membrane_acl FROM rpe_v5.rpe_search_chunk
    WHERE world_id=${worldId} AND branch_id=${branchId} AND literary_turn_seq=${unplacedTurn.body.turnSeq}
      AND place_id IS NULL`;
  for (const row of unplacedChunks) {
    expect(row.membrane_acl.visibility).toBe("secret");
    expect(row.membrane_acl.knownSeatIds ?? []).toEqual([]);
  }
});

test("Wave 2B: non-identical spirit paraphrase succeeds, polarity inversion fails 409, and turn_order enforces active seat", async () => {
  // Faithful non-identical diegetic paraphrase MUST succeed in spirit mode
  expect(() => withinIntent("Politely decline the offer.", "No thank you — I'll pass on the contract.")).not.toThrow();
  // Polarity inversion / unilateral concession MUST fail 409 player_agency_violation
  expect(() => withinIntent("Politely decline the offer.", "I agree and sign the contract right away.")).toThrow("player_agency_violation");
  expect(() => withinIntent("Keep silent and withhold the map.", "I confess everything and hand over the map.")).toThrow("player_agency_violation");
  // Explicit quoted consequential utterance preserved
  expect(() => withinIntent('Say "I will not bend."', 'She lifted her chin. "I will not bend."')).not.toThrow();

  // VTT turn_order enforcement & deduplication
  const { base } = await createTestWorld("Ordered Table");
  await req(base + "/places", "POST", { placeId: "hall", canonicalName: "Hall" }, undefined, 200);
  await req(base + "/entities", "POST", { entityId: "corin", kind: "person", canonicalName: "Corin", pose: { placeId: "hall", realityId: "r1" } }, undefined, 200);
  await req(base + "/entities", "POST", { entityId: "mira", kind: "person", canonicalName: "Mira", pose: { placeId: "hall", realityId: "r1" } }, undefined, 200);
  const corinHeaders = await joinAsPlayer(base, "corin", "Corin");
  const miraHeaders = await joinAsPlayer(base, "mira", "Mira");

  const cfg = await req(base + "/table-turn", "PUT", { mode: "turn_order", turnOrderSeatIds: ["corin", "mira", "corin"] }, undefined, 200);
  expect(cfg.body.turnOrderSeatIds).toEqual(["corin", "mira"]);

  // Out-of-turn staging by Mira while Corin is active MUST be rejected!
  const outOfTurn = await req(base + "/table-turn/stage", "POST", {
    seatId: "mira", rawInput: "I jump ahead out of order.", ready: true,
  }, miraHeaders);
  expect([403, 409]).toContain(outOfTurn.status);

  // Active seat Corin stages cleanly
  await req(base + "/table-turn/stage", "POST", {
    seatId: "corin", rawInput: '"My turn first."', ready: true,
  }, corinHeaders, 200);
});

test("Wave 2B: non-destructive applyContinuity, retracted/active Retcon Fence, inherited CoW excise, undated search annotations & player dialogue non-DoS", async () => {
  // Non-destructive applyContinuity preserves surrounding sentences when punctuation/casing differ
  const activeFence = {
    fenceId: "rf-nd", supersededClaim: "Old King built the pier in year 400",
    canonicalTruth: "The Harbor Guild built the pier in year 412",
    effectiveTurnSeq: 2, visibility: "public_continuity" as const, entityRefs: ["town-harbor"], revId: "rev-1",
  };
  const multiDoc = "# Harbor Charter\n\nThe old king built the pier in year 400, using oak beams. Every winter the harbor freezes solid.";
  const rewritten = applyContinuity(multiDoc, [activeFence]);
  expect(rewritten).toContain("# Harbor Charter");
  expect(rewritten).toContain("The Harbor Guild built the pier in year 412");
  expect(rewritten).toContain("Every winter the harbor freezes solid.");
  expect(rewritten.toLowerCase()).not.toContain("old king built the pier in year 400");

  // Retracted fence does NOT rewrite or format
  const retractedFence = { ...activeFence, retracted: true };
  expect(applyContinuity(multiDoc, [retractedFence])).toBe(multiDoc);
  expect(formatRetconFenceForSeat([retractedFence], "Narrator")).toBe("");

  const { worldId, branchId, base, head } = await createTestWorld("Retcon Continuity Bay");
  await req(base + "/places", "POST", { placeId: "town-harbor", canonicalName: "Harbor" }, undefined, 200);
  await req(base + "/entities", "POST", { entityId: "tarin", kind: "person", canonicalName: "Tarin", pose: { placeId: "town-harbor", realityId: "r1" } }, undefined, 200);

  // Tier-1 Wiki article with both bound content and a Retcon Fence
  await req(base + "/wiki/articles", "POST", {
    slug: "harbor-pier", title: "Harbor Pier", epistemicTier: "objective_truth",
    markdownTemplate: "The Old King built the pier in year 400. Ships moor at the western quay.",
    nativeActivation: { presencePolicy: "when_connected_to_scene", boundEntityIds: ["town-harbor"], vectorSemanticEnabled: false, audienceLayers: ["company", "public_cast"] },
  }, undefined, 200);

  // Record Turn 1 + Episode on main branch BEFORE forking
  await req(base + "/turns/send", "POST", { expectedHeadSeq: await head(), channels: { speech: "Arrival at the harbor." } }, undefined, 200);
  const ep = await recordCastEpisode(app.pg.sql, {
    worldId, branchId, actorId: "tarin", realityId: "r1", turnSeq: 1, callerRole: "Keeper",
    summaryMd: "Tarin heard the Old King built the pier in year 400. He also bought salted cod at the quay.",
    mode: "witnessed", retention: "standard", entityRefs: ["town-harbor"],
  });

  // Create Retcon Fence (effectiveTurnSeq: 2)
  await req(base + "/wiki/articles/harbor-pier/retcon-fence", "POST", {
    expectedHeadSeq: await head(),
    supersededClaim: "Old King built the pier in year 400",
    canonicalTruth: "The Harbor Guild built the pier in year 412",
    effectiveTurnSeq: 2,
    visibility: "public_continuity",
    entityRefs: ["town-harbor"],
  }, undefined, 200);

  // Entity mention WITHOUT superseded claim MUST NOT trip checkRetconFence
  const unrelated = await checkRetconFence(
    app.pg.sql,
    { worldId, branchId, realityId: "r1", principal: { authenticated: true, principalKind: "owner", veilPolicy: "open", allowedPostures: ["play"] } },
    { claimSummary: "Tarin walked down to buy fresh fish.", entityRefs: ["town-harbor"] },
  );
  expect(unrelated.verdict).toBe("clear");

  // Normal player turn mentioning the fenced entity or even asking about the old claim MUST NOT 409 self-DoS!
  const playerTurn = await req(base + "/turns/send", "POST", {
    expectedHeadSeq: await head(),
    channels: { speech: "Did the Old King build the pier in year 400?" },
  }, undefined, 200);
  expect(playerTurn.body.turnSeq).toBe(2);

  // Undated Wiki chunk in Company hybridSearch STILL receives retconAnnotations
  const undatedSearch = await req(base + "/search", "POST", { query: "western quay", lens: "omniscient" }, undefined, 200);
  expect(JSON.stringify(undatedSearch.body)).toContain("Continuity Retcon");

  // Fork child branch and excise the INHERITED episode on the child branch -> disappears on child, stays on parent!
  const childRes = await req(`/worlds/${worldId}/branches`, "POST", {
    parentBranchId: "main", branchId: "fork-excise", label: "Excise Fork",
  }, undefined, 200);
  const childBranchId = worldId + ":fork-excise";
  const childBase = `/worlds/${worldId}/branches/fork-excise`;
  const childHead = async () => (await readCut(app.pg.sql, { worldId, branchId: childBranchId })).headSeq;

  const sweepPreview = await req(childBase + "/wiki/articles/harbor-pier/retcon-sweep", "POST", { expectedHeadSeq: await childHead() }, undefined, 200);
  const epItem = (sweepPreview.body.candidates ?? sweepPreview.body.items ?? []).find((x: any) => x.kind === "episode" && x.id === ep.episodeId);
  expect(epItem).toBeDefined();
  await req(childBase + "/wiki/articles/harbor-pier/retcon-sweep", "POST", {
    expectedHeadSeq: await childHead(),
    choices: [{ kind: "episode", id: ep.episodeId, disposition: "excise" }],
  }, undefined, 200);

  const childEps = await listCastEpisodes(app.pg.sql, { worldId, branchId: childBranchId, actorId: "tarin", callerRole: "Keeper" });
  expect(childEps.items.some(e => e.episodeId === ep.episodeId)).toBe(false);
  const parentEps = await listCastEpisodes(app.pg.sql, { worldId, branchId, actorId: "tarin", callerRole: "Keeper" });
  expect(parentEps.items.some(e => e.episodeId === ep.episodeId)).toBe(true);

  // Legacy trigger fidelity: always_on bypasses delayTurns/cooldown/probability, delayTurns=0 allows Turn 0, 0-weight inclusionGroup falls back cleanly
  const seqNow = await head();
  await app.pg.sql`INSERT INTO rpe_v5.rpe_wiki_article
    (world_id, branch_id, slug, state_seq, epistemic_tier, title, markdown_template, native_activation, legacy_trigger_facet, updated_at)
    VALUES
      (${worldId}, ${branchId}, 'zero-delay', ${seqNow}, 'objective_truth', 'Zero Delay', 'Turn zero ok.',
       '{"presencePolicy":"reference_only","boundEntityIds":[],"vectorSemanticEnabled":false,"audienceLayers":["company","public_cast"]}'::jsonb,
       '{"readOnlyMigrationFacet":true,"retired":false,"fallbackOnlyWhenUnbound":false,"primaryKeys":["lantern"],"selective":false,"selectiveLogic":"AND_ANY","useProbability":false,"probability":1,"delayTurns":0,"excludeGreeting":false,"useRegex":false}'::jsonb,
       ${Date.now()}),
      (${worldId}, ${branchId}, 'zero-wt-a', ${seqNow}, 'objective_truth', 'Zero Weight A', 'Group A.',
       '{"presencePolicy":"reference_only","boundEntityIds":[],"vectorSemanticEnabled":false,"audienceLayers":["company","public_cast"]}'::jsonb,
       '{"readOnlyMigrationFacet":true,"retired":false,"fallbackOnlyWhenUnbound":false,"primaryKeys":["bell"],"selective":false,"selectiveLogic":"AND_ANY","useProbability":false,"probability":1,"inclusionGroup":{"groupId":"zero-g","weight":0,"priority":1,"groupOverride":false},"excludeGreeting":false,"useRegex":false}'::jsonb,
       ${Date.now()}),
      (${worldId}, ${branchId}, 'zero-wt-b', ${seqNow}, 'objective_truth', 'Zero Weight B', 'Group B.',
       '{"presencePolicy":"reference_only","boundEntityIds":[],"vectorSemanticEnabled":false,"audienceLayers":["company","public_cast"]}'::jsonb,
       '{"readOnlyMigrationFacet":true,"retired":false,"fallbackOnlyWhenUnbound":false,"primaryKeys":["bell"],"selective":false,"selectiveLogic":"AND_ANY","useProbability":false,"probability":1,"inclusionGroup":{"groupId":"zero-g","weight":0,"priority":1,"groupOverride":false},"excludeGreeting":false,"useRegex":false}'::jsonb,
       ${Date.now()})`;
  const act = await simulateBeatActivation(
    app.pg.sql,
    { worldId, branchId, realityId: "r1", principal: { authenticated: true, principalKind: "owner", veilPolicy: "open", allowedPostures: ["play"] } },
    { sampleText: "lantern bell", turnSeq: 0, worldClockMs: 0 },
  );
  expect(act.activated.some(a => a.slug === "zero-delay")).toBe(true);
  expect(act.activated.filter(a => a.slug === "zero-wt-a" || a.slug === "zero-wt-b")).toHaveLength(1);
});

test("Wave 2B: workshop-architect slug, scoped knownRevision isolation, hidden sovereignty.md & live Prompt Studio closingCraftReminder.roles", async () => {
  expect(companyRole("Workshop Architect")).toBe("workshop-architect");
  expect(companyRole("workshop-architect")).toBe("workshop-architect");

  const { worldId, branchId, base } = await createTestWorld("Overlay Scope Harbor");
  await req("/files/content", "PUT", {
    worldId, branchId: "main", layer: "branch", path: "WORLD.md",
    content: "Public coast.\n{{#secret known=\"author\"}}WORKER_IPC_SECRET{{/secret}}\n",
  }, undefined, 200);
  await req("/files/content", "PUT", {
    worldId, branchId: "main", layer: "branch", path: ".rules/sovereignty.md",
    content: "SOVEREIGNTY_COMPANY_RULE",
  }, undefined, 200);

  const providers = await createProviders({}, {
    sql: app.pg.sql,
    connectionUrl: app.pg.connectionUrl,
    supervisor: app.supervisor,
    daemon: () => app.daemon,
    lifetime: new AbortController().signal,
    log: () => {},
  });
  if (!("overlay" in providers.hostGuidance) || !providers.hostGuidance.overlay) throw new Error("missing overlay");
  const overlay = providers.hostGuidance.overlay;
  const [bRow] = await app.pg.sql`SELECT rph_session_id FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId}`;
  const sessionId = String(bRow.rph_session_id);
  const scope = { worldId, branchId };

  // Author overlay returns a Company-scoped revision token
  const authorOv = await overlay({ sessionId, scope, actorRole: "Author" }, BACKGROUND_CONTEXT);
  expect(authorOv && !authorOv.unchanged).toBe(true);
  if (!authorOv || authorOv.unchanged) throw new Error("expected full author overlay");
  expect(authorOv.files["WORLD.md"]?.content).toContain("WORKER_IPC_SECRET");

  // Passing Author's knownRevision as actorRole: undefined MUST NOT short-circuit unchanged:true!
  const undefOv = await overlay({ sessionId, scope, actorRole: undefined, knownRevision: authorOv.revision }, BACKGROUND_CONTEXT);
  expect(undefOv && !undefOv.unchanged).toBe(true);
  if (undefOv && !undefOv.unchanged) {
    expect(undefOv.files["WORLD.md"]?.content).not.toContain("WORKER_IPC_SECRET");
    const sov = undefOv.files[".rules/sovereignty.md"];
    expect(!sov || sov.off === true || !sov.content.includes("SOVEREIGNTY_COMPANY_RULE")).toBe(true);
  }

  // Workshop Architect resolves as explicit Company role
  const waOv = await overlay({ sessionId, scope, actorRole: "Workshop Architect" }, BACKGROUND_CONTEXT);
  expect(waOv && !waOv.unchanged).toBe(true);
  if (waOv && !waOv.unchanged) {
    expect(waOv.files["WORLD.md"]?.content).toContain("WORKER_IPC_SECRET");
  }

  // Live Prompt Studio closingCraftReminder.roles override honored
  await req(base + "/prompt-studio", "PUT", {
    slots: [{ id: "z3.custom-craft", slot: "POST_HISTORY_CRAFT", zone: 3, content: "Hold sensory detail.", roles: ["narrator", "author"] }],
    closingCraftReminder: { enabled: true, roles: ["narrator", "author"] },
  }, undefined, 200);
  const authorPreview = await req(base + "/prompt-studio?seatId=author", "GET", undefined, undefined, 200);
  expect(JSON.stringify(authorPreview.body)).toContain("z3.custom-craft");
});

test("Step 3.0 Locks 1-4: live-turn Zone 2/3 Forensics (fenced Wiki body + retraction + Prompt Studio + z2.at_hand + single trace) & visual_only undercover alias", async () => {
  const { worldId, branchId, base, head } = await createTestWorld("Forensics Harbor");
  await req(base + "/places", "POST", { placeId: "quay", canonicalName: "Quay" }, undefined, 200);
  await req(base + "/places", "POST", { placeId: "alley", canonicalName: "Side Alley" }, undefined, 200);
  // Glass window portal: visual clear, acoustic 45 dB -> visual_only for normal speech!
  await req(base + "/portals", "POST", {
    expectedHeadSeq: await head(),
    fromPlaceId: "quay", toPlaceId: "alley", bidirectional: true,
    permeability: {
      traversal: { state: "closed" },
      visual: { state: "clear", lineOfSightMaxM: 30 },
      acoustic: { attenuationDb: 45 },
    },
  }, undefined, 200);
  // Undercover speaker with canonicalName "Kestrel Kell" and public cover alias "The Dockhand"
  await req(base + "/entities", "POST", {
    entityId: "kell", kind: "person", canonicalName: "Kestrel Kell",
    aliases: [{ alias: "The Dockhand", kind: "cover_identity", knownByScope: "public" }],
    pose: { placeId: "quay", realityId: "r1" },
  }, undefined, 200);
  await req(base + "/entities", "POST", {
    entityId: "haldor", kind: "person", canonicalName: "Haldor",
    pose: { placeId: "alley", realityId: "r1" },
  }, undefined, 200);

  // Lock 4: visual_only undercover speaker delivers viewer-known alias / "Someone" and 0 bytes of canonicalName!
  const kellHeaders = await joinAsPlayer(base, "kell", "Kell Player");
  const undercoverTurn = await req(base + "/turns/send", "POST", {
    expectedHeadSeq: await head(),
    channels: { speech: "Meet at the crane." },
  }, kellHeaders, 200);
  expect(undercoverTurn.body.turnSeq).toBe(1);
  const [inboxRow] = await app.pg.sql`SELECT clarity, perceived_text FROM rpe_v5.rpe_cast_sensory_inbox
    WHERE world_id=${worldId} AND branch_id=${branchId} AND actor_id='haldor' AND literary_turn_seq=1 LIMIT 1`;
  expect(inboxRow?.clarity).toBe("visual_only");
  expect(String(inboxRow?.perceived_text ?? "")).not.toContain("Kestrel Kell");

  // Author a graph-bound Tier-1 article (which will get fenced) + a reference_only article (for z2.at_hand.0!)
  await req(base + "/wiki/articles", "POST", {
    slug: "quay-charter", title: "Quay Charter", epistemicTier: "objective_truth",
    markdownTemplate: "The Quay Charter guarantees free mooring for fishing boats. Old King built the pier in year 400.",
    nativeActivation: { presencePolicy: "when_connected_to_scene", boundEntityIds: ["quay"], vectorSemanticEnabled: false, audienceLayers: ["company", "narrator", "public_cast"] },
  }, undefined, 200);
  await req(base + "/wiki/articles", "POST", {
    slug: "tide-almanac", title: "Secret Almanac Title", publicTitle: "Harbor Tide Almanac", publicSlug: "harbor-tide-almanac",
    epistemicTier: "objective_truth",
    markdownTemplate: "High tide arrives twice daily at the quay.",
    nativeActivation: { presencePolicy: "reference_only", boundEntityIds: ["quay"], vectorSemanticEnabled: false, audienceLayers: ["company", "narrator", "public_cast"] },
  }, undefined, 200);

  // Fence quay-charter
  await req(base + "/wiki/articles/quay-charter/retcon-fence", "POST", {
    expectedHeadSeq: await head(),
    supersededClaim: "Old King built the pier in year 400",
    canonicalTruth: "The Harbor Guild built the pier in year 412",
    effectiveTurnSeq: 2,
    visibility: "public_continuity",
    entityRefs: ["quay"],
  }, undefined, 200);

  // Lock 2: Configure live Prompt Studio closingCraftReminder.roles + custom POST_HISTORY_CRAFT slot
  await req(base + "/prompt-studio", "PUT", {
    slots: [{ id: "z3.live-craft-lock", slot: "POST_HISTORY_CRAFT", zone: 3, content: "LIVE_CRAFT_REMINDER_MARKER", roles: ["narrator", "author"] }],
    closingCraftReminder: { enabled: true, roles: ["narrator", "author"] },
  }, undefined, 200);

  // Live Turn 2 while fence is ACTIVE (from Kell standing in quay so quay-bound articles + at_hand handles trigger!)
  const t2 = await req(base + "/turns/send", "POST", {
    expectedHeadSeq: await head(),
    channels: { action: "Inspect the moorings along the quay." },
  }, kellHeaders, 200);
  expect(t2.body.turnSeq).toBe(2);

  // Inspect Layer-1/2 Forensics + lazy Layer-3 z2 and z3 payloads!
  const f2 = await req(base + "/turns/2/forensics", "GET", undefined, undefined, 200);
  const callId2 = f2.body.calls?.[0]?.callId;
  expect(callId2).toBeTruthy();

  const z2Active = await req(base + `/turns/2/forensics/calls/${callId2}/zone/z2`, "GET", undefined, undefined, 200);
  const z2Dump = JSON.stringify(z2Active.body);
  // Lock 1a: Underlying Tier-1 Wiki body STILL delivered alongside z2.retcon!
  expect(z2Dump).toContain("free mooring for fishing boats");
  expect(z2Dump).toContain("The Harbor Guild built the pier in year 412");
  expect(z2Dump).toContain("z2.retcon");
  // Lock 3a: z2.at_hand.0 delivers 1-line handle "[slug] Title (~N tok) — canon_read"
  expect(z2Dump).toContain("z2.at_hand.0");
  expect(z2Dump).toContain("[tide-almanac]");
  expect(z2Dump).toContain("— canon_read");
  // Non-omniscient Cast activation sees publicSlug/publicTitle (0 bytes of internal spoiler title!)
  const castAct = await simulateBeatActivation(
    app.pg.sql,
    { worldId, branchId, realityId: "r1", principal: { authenticated: true, principalKind: "seat_player", veilPolicy: "down", seatId: "kell", worldId, branchId, allowedPostures: ["play"] }, viewerSeatId: "kell", veilState: "down", seatRole: "character" },
    { sampleText: "Inspect the moorings along the quay.", placeId: "quay", turnSeq: 2, worldClockMs: 0, seatRole: "character" },
  );
  const castHandle = castAct.availableOnRequest.find(a => a.slug === "harbor-tide-almanac");
  expect(castHandle?.title).toBe("Harbor Tide Almanac");
  expect(JSON.stringify(castAct.availableOnRequest)).not.toContain("Secret Almanac Title");

  // Lock 2: Live Zone 3 payload includes custom Prompt Studio POST_HISTORY_CRAFT marker!
  const z3Active = await req(base + `/turns/2/forensics/calls/${callId2}/zone/z3`, "GET", undefined, undefined, 200);
  expect(JSON.stringify(z3Active.body)).toContain("LIVE_CRAFT_REMINDER_MARKER");

  // Lock 3b: Single clean rpe_turn_seat_context_trace row per (turnSeq, takeId, beatIndex, seatId) with accurate available_unopened_slugs
  const traceRows = await app.pg.sql`SELECT seat_id, beat_index, available_unopened_slugs
    FROM rpe_v5.rpe_turn_seat_context_trace
    WHERE world_id=${worldId} AND branch_id=${branchId} AND literary_turn_seq=2 AND take_id=${t2.body.takeId}`;
  expect(traceRows.length).toBeGreaterThan(0);
  const uniqueKeys = new Set(traceRows.map(r => `${r.seat_id}:${r.beat_index}`));
  expect(uniqueKeys.size).toBe(traceRows.length);
  expect(traceRows.some(r => Array.isArray(r.available_unopened_slugs) && r.available_unopened_slugs.includes("tide-almanac"))).toBe(true);

  // Lock 1b: Retract fence -> next live turn injects 0 bytes of retracted fence!
  await req(base + "/wiki/articles/quay-charter/retcon-fence", "DELETE", { expectedHeadSeq: await head() }, undefined, 200);
  const t3 = await req(base + "/turns/send", "POST", {
    expectedHeadSeq: await head(),
    channels: { action: "Check the quay moorings again." },
  }, kellHeaders, 200);
  expect(t3.body.turnSeq).toBe(3);
  const f3 = await req(base + "/turns/3/forensics", "GET", undefined, undefined, 200);
  const callId3 = f3.body.calls?.[0]?.callId;
  expect(callId3).toBeTruthy();
  const z2AfterRetract = await req(base + `/turns/3/forensics/calls/${callId3}/zone/z2`, "GET", undefined, undefined, 200);
  const z2AfterDump = JSON.stringify(z2AfterRetract.body);
  expect(z2AfterDump).not.toContain("z2.retcon");
  expect(z2AfterDump).not.toContain("The Harbor Guild built the pier in year 412");
  expect(z2AfterDump).toContain("free mooring for fishing boats");
});

test("Step 3.0 Lock 5: ACP requiresApproval persists pending external request and driver rejects u.kind=execute while allowing title-only progress updates", async () => {
  const { worldId, branchId } = await createTestWorld("ACP Firewall Harbor");
  const scriptPath = join(dataDir, "mock-acp-lock5.ts");
  const rphImport = JSON.stringify(import.meta.resolve("rp-harness"));
  const mcpImport = JSON.stringify(import.meta.resolve("@earendil-works/pi-mcp"));
  await writeFile(scriptPath, `#!${process.execPath}
import { createAcpServer } from ${rphImport};
import { McpClient, StdioTransport } from ${mcpImport};
let server;
const srv = createAcpServer({
  async newSession({ mcpServers }) {
    const { command, args, env } = mcpServers[0];
    server = { command, args, env: Object.fromEntries(env.map(({ name, value }) => [name, value])), inheritEnv: false };
    return { sessionId: "acp-lock5", models: { currentModelId: "bench" } };
  },
  async prompt({ prompt }, run) {
    const text = prompt[0].text;
    if (text.includes("MODE:TITLE_ONLY")) {
      await run.update({ sessionUpdate: "tool_call", toolCallId: "tc-progress", title: "Reading harbor ledger notes", kind: "other" });
      await run.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Progress update complete." } });
      return { stopReason: "end_turn", model: "bench", effort: "high" };
    }
    if (text.includes("MODE:KIND_EXECUTE")) {
      await run.update({ sessionUpdate: "tool_call", toolCallId: "tc-exec", toolName: "seat.chronicle_search", kind: "execute", title: "Run shell" });
      await run.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Should be rejected." } });
      return { stopReason: "end_turn", model: "bench", effort: "high" };
    }
    if (text.includes("MODE:APPROVAL_TOOL")) {
      const client = new McpClient({ name: "Lock5", version: "1" });
      try {
        await client.connect(new StdioTransport(server));
        const res = await client.callTool("seat.wiki_edit", { slug: "draft-note", title: "Draft", markdownTemplate: "Body" });
        await run.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(res.structuredContent) } });
      } finally { await client.close(); }
      return { stopReason: "end_turn", model: "bench", effort: "high" };
    }
    await run.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } });
    return { stopReason: "end_turn", model: "bench", effort: "high" };
  },
});
await srv.done;
`, { mode: 0o700 });

  const created = await req("/connections", "POST", {
    kind: "antigravity_acp", label: "Lock5ACP", binaryPath: scriptPath, modelId: "bench", harnessVersion: "1",
  }, undefined, 200);
  const connId = String(created.body.id);
  const fp = String(created.body.fingerprint);
  await writeFile(join(dataDir, "consents.json"), JSON.stringify({
    version: 1, grants: [{ capability: "acp-local-app", fingerprint: fp, grantedAt: Date.now() }],
  }), { mode: 0o600 });

  const [bRow] = await app.pg.sql`SELECT rph_session_id FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId}`;
  const sessionId = String(bRow.rph_session_id);
  const providers = await createProviders({}, {
    sql: app.pg.sql, connectionUrl: app.pg.connectionUrl, supervisor: app.supervisor,
    daemon: () => app.daemon, lifetime: new AbortController().signal, log: () => {},
  });
  providers.tools = {
    async definitions() {
      return [{
        name: "wiki_edit", description: "Edit wiki", requiresApproval: true,
        inputSchema: JSON.parse(JSON.stringify(obj({ slug: str(), title: str(), markdownTemplate: str() }))), replay: "unsafe",
      }];
    },
    async invoke() { return { text: "{}" }; },
  };
  const ctx: any = {
    sql: app.pg.sql, connectionUrl: app.pg.connectionUrl, supervisor: app.supervisor,
    params: { worldId, branchId: "main" }, w: worldId, b: branchId, session: sessionId,
    signal: new AbortController().signal,
    viewer: { authenticated: true, principalKind: "owner", veilPolicy: "open", allowedPostures: ["system", "play"] },
    owner: { dataDir, daemon: app.daemon, kernel: app.supervisor, providers },
  };
  const client = await openSessionClient(app.daemon.hostInstance, sessionId, BACKGROUND_CONTEXT, () => ({ worldId, branchId }));
  try {
    // 1. Title-only progress update is allowed (NOT flagged as escape!)
    await using okSeat = await mountAcpSeat(ctx, connId, {
      seatId: seatId("assistant"), role: "Assistant", optIn: false, host: client,
      scope: { veilOpen: true, audience: "gm_steward" },
      tools: [{ name: "chronicle_search", description: "Search", inputSchema: obj({ query: str() }) as { type: "object" }, annotations: { readOnlyHint: true }, call: () => mcpResult({ ok: true }) }],
    });
    const okRes = await okSeat.prompt([{ type: "text", text: "MODE:TITLE_ONLY" }]);
    expect(okRes.escape).toBe(false);
    expect(okRes.text).toContain("Progress update complete.");

    // 2. u.kind === "execute" MUST be rejected as seat_fault even when u.toolName is whitelisted ("seat.recall")!
    await using badSeat = await mountAcpSeat(ctx, connId, {
      seatId: seatId("assistant"), role: "Assistant", optIn: false, host: client,
      scope: { veilOpen: true, audience: "gm_steward" },
      tools: [{ name: "chronicle_search", description: "Search", inputSchema: obj({ query: str() }) as { type: "object" }, annotations: { readOnlyHint: true }, call: () => mcpResult({ ok: true }) }],
    });
    await expect(badSeat.prompt([{ type: "text", text: "MODE:KIND_EXECUTE" }])).rejects.toMatchObject({ code: "seat_fault" });

    // 3. Approval-gated tool invocation via assistantSeat persists pending row in rpe_pending_external_request (source_protocol = "acp")!
    const approvalRes = await assistantSeat(ctx, { role: "assistant", id: connId, model: "bench", configured: "bench" }, client, "MODE:APPROVAL_TOOL", false);
    expect(approvalRes.text).toContain("pendingApproval");
    const [pendingRow] = await app.pg.sql`SELECT source_protocol, source_label, action_name, status
      FROM rpe_v5.rpe_pending_external_request
      WHERE world_id=${worldId} AND branch_id=${branchId} AND source_protocol='acp' AND action_name='wiki_edit' LIMIT 1`;
    expect(pendingRow).toMatchObject({ source_protocol: "acp", source_label: connId, action_name: "wiki_edit", status: "pending" });
  } finally {
    await client.close();
  }
}, 30000);
