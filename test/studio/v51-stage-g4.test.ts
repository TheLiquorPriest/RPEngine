// Stage G4 / Wave 3 black-box verification: 4-pillar Studio APIs, federated Omnibar,
// ViewSpec v2 manifest/picker/inspector, Belongings Q6=A, Pending Decisions, seat_player
// Assistant membrane, scenario_world_card import, display styles, bulk book triage,
// 356px Companion HUD, Ed25519 anti-rollback updater, cross-schema rollback 409,
// restart-command consent, and rpe-monitor Standalone Emergency Recovery Shell.
import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRpeV5Server } from "../../src/api/server";
import { KernelSupervisor } from "../../src/supervisor";
import { checkInstallation, consent } from "../../src/api/cli/local";
import { checkUpdateOp, rollbackPlan, rollbackUpdateOp, stageAndApplyUpdateOp } from "../../src/kernel/update";
import { recoveryShell } from "../../src/kernel/update/recovery-shell";
import { guidanceOverlayOp } from "../../src/guidance/overlay";
import { offlineBackup, offlineRestore } from "../../src/api/cli/archive";

const BUILD_DIST = join(import.meta.dir, "../../dist");

async function tempDir(prefix: string) {
  return mkdtemp(join(tmpdir(), prefix));
}

function api(origin: string) {
  return async (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) => {
    const res = await fetch(origin + "/api/v1" + path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let data: any = undefined;
    try { data = text ? JSON.parse(text) : undefined; } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
}

describe("Stage G4 / Wave 3 end-to-end black-box suite", () => {
  test("Omnibar, seat_player Assistant membrane, ViewSpec v2 manifest/picker/inspector, Belongings Q6=A, Pending Decisions, HUD, Display Styles & scenario_world_card", async () => {
    const dataDir = await tempDir("rpe-g4-studio-");
    const server = await createRpeV5Server({ dataDir, port: 0, uiDir: join(BUILD_DIST, "ui") });
    try {
      const req = api(server.url);
      const ownerKey = (await Bun.file(join(dataDir, "owner-key.txt")).text()).trim();
      const signin = await req("/auth/signin", "POST", {}, { key: ownerKey });
      expect(signin.status).toBe(200);
      const ownerCookie = signin.headers.get("set-cookie")!.split(";")[0];
      const owner: Record<string, string> = {
        cookie: ownerCookie,
        "x-rpe-csrf": signin.data.csrfToken,
        "x-rpe-veil": "open",
      };

      // 1. Create starter world with defaultPostureMode + verify openings accept initialPovEntityIds & initialCastPlacements
      const created = await req("/worlds", "POST", owner, {
        starterId: "modern_slice_of_life",
        title: "Harbor Chronicle",
        defaultPostureMode: "solo_play",
      });
      expect(created.status).toBe(200);
      const worldId = created.data.worldId as string;
      const povId = created.data.povEntityId as string;
      const branch = `/worlds/${worldId}/branches/main`;

      const opening = await req(`/worlds/${worldId}/openings`, "POST", owner, {
        label: "Dawn on the Pier",
        modePreset: "solo_play",
        proseTemplate: "Fog curls along the oak pilings as the ferry bell rings.",
        initialPovEntityIds: [povId],
        initialCastPlacements: [{ entityId: povId, pose: { x: 2, y: 3 } }],
      });
      expect(opening.status).toBe(200);
      expect(opening.data.initialPovEntityIds).toEqual([povId]);
      const patchedOpening = await req(`/worlds/${worldId}/openings/${opening.data.openingId}`, "PATCH", owner, {
        modePreset: "book_showrun",
        initialPovEntityIds: [povId],
      });
      expect(patchedOpening.status).toBe(200);

      // 2. Create second person + stowed item + Tier-1 public Wiki + Tier-2 behind-the-curtain secret Wiki
      const place = await req(`${branch}/places`, "POST", owner, {
        canonicalName: "Harbor Study",
        level: "room",
      });
      expect(place.status).toBe(200);
      const ally = await req(`${branch}/entities`, "POST", owner, {
        kind: "person",
        canonicalName: "Rowan Mercer",
        pose: { realityId: "r1", placeId: place.data.entityId, posM: { x: 1, y: 1, z: 0 } },
      });
      expect(ally.status).toBe(200);

      const brassKey = await req(`${branch}/entities`, "POST", owner, {
        kind: "item",
        canonicalName: "Brass Pier Key",
        pose: { realityId: "r1", placeId: place.data.entityId, posM: { x: 1.5, y: 1, z: 0 } },
      });
      expect(brassKey.status).toBe(200);

      const pubWiki = await req(`${branch}/wiki/articles`, "POST", owner, {
        slug: "harbor-charter",
        title: "Harbor Charter",
        publicTitle: "Harbor Charter",
        epistemicTier: "objective_truth",
        markdownTemplate: "The Harbor Charter governs tolls along the oak dock.",
      });
      expect(pubWiki.status).toBe(200);

      const secretWiki = await req(`${branch}/wiki/articles`, "POST", owner, {
        slug: "vault-conspiracy",
        title: "Secret Vault Conspiracy of Kell",
        publicTitle: "Harbor Ledger Notice",
        epistemicTier: "meta_secret",
        markdownTemplate: "Kell hides the counterfeit seal beneath the boathouse.",
      });
      expect(secretWiki.status).toBe(200);

      // 3. Mint VTT seat_player invite & redeem
      const invite = await req(`${branch}/invites`, "POST", owner, {
        seatId: povId,
        label: "Rowan Table Seat",
      });
      expect(invite.status).toBe(200);
      const token = String(invite.data.joinUrl).split("/").at(-1)!;
      const joined = await req(`/auth/join/${token}`, "POST", {}, {});
      expect(joined.status).toBe(200);
      const playerCookie = joined.headers.get("set-cookie")!.split(";")[0];
      const player: Record<string, string> = {
        cookie: playerCookie,
        "x-rpe-csrf": joined.data.csrfToken,
      };

      // 4. Federated Omnibar: 5 grouped buckets + Veil DOWN / seat_player clamping (0 Tier-2 secret title leaks!)
      const ownerOmni = await req(`${branch}/omnibar`, "POST", owner, { q: "Harbor" });
      expect(ownerOmni.status).toBe(200);
      const omniBuckets = ownerOmni.data.buckets ?? ownerOmni.data;
      for (const bucketKey of ["workspacesAndActions", "peoplePlacesBelongings", "wiki", "worldSystemsRecords", "chronicleTurns"]) {
        expect(omniBuckets[bucketKey]).toBeDefined();
        expect(Array.isArray(omniBuckets[bucketKey].items)).toBe(true);
      }

      const playerOmni = await req(`${branch}/omnibar`, "POST", player, { q: "Conspiracy" });
      expect(playerOmni.status).toBe(200);
      expect(JSON.stringify(playerOmni.data)).not.toContain("Secret Vault Conspiracy");
      expect(JSON.stringify(playerOmni.data)).not.toContain("counterfeit seal");

      // 5. Top-level story-scoped Assistant for seat_player (own story allowed; general / cross-world denied 403)
      const seatThread = await req("/assistant/threads", "POST", player, {
        scope: "story",
        worldId,
        branchId: "main",
        title: "Player Notes",
      });
      expect(seatThread.status).toBe(200);
      expect(seatThread.data.sessionId).toBeTruthy();

      const seatList = await req(`/assistant/threads?worldId=${worldId}&branchId=main&scope=story`, "GET", player);
      expect(seatList.status).toBe(200);
      expect(seatList.data.items.some((t: any) => t.sessionId === seatThread.data.sessionId)).toBe(true);

      const generalDenied = await req("/assistant/threads", "POST", player, {
        scope: "general",
        title: "General Forbidden",
      });
      expect(generalDenied.status).toBe(403);
      expect(generalDenied.data.error.code).toBe("seat_forbidden");

      // 6. ViewSpec v2 Manifest (extendsWorkspace merged into parent, 0 duplicate rail tab) + favoritePinned
      const manifest = await req(`${branch}/viewspecs/manifest`, "GET", owner);
      expect(manifest.status).toBe(200);
      expect(Array.isArray(manifest.data.worldSystemsRail)).toBe(true);
      expect(manifest.data.worldSystemsRail.some((r: any) => r.blueprintId === "economy-modern-banking")).toBe(false);

      const pinned = await req(`${branch}/blueprints/economy-core/config`, "PATCH", owner, {
        granularity: "detailed",
        favoritePinned: true,
      });
      expect(pinned.status).toBe(200);
      expect(pinned.data.favoritePinned).toBe(true);

      // 7. Live At-Once Blueprint verb atomically populates Between-Beat Changes (/staged-adjustments)
      const acc = await req(`${branch}/blueprints/economy-core/verbs/createAccount/invoke`, "POST", owner, {
        expectedHeadSeq: pinned.data.headSeq,
        dryRun: false,
        noteForNextTurn: true,
        args: {
          kind: "cash_wallet",
          ownerEntityId: povId,
          currency: "USD",
          minorUnits: 2,
          label: "Pocket Cash",
          balanceMinor: 5000,
        },
      });
      expect(acc.status).toBe(200);
      expect(acc.data.receiptId).toBeTruthy();

      const staged = await req(`${branch}/staged-adjustments`, "GET", owner);
      expect(staged.status).toBe(200);
      expect(staged.data.items.some((a: any) => a.receiptId === acc.data.receiptId)).toBe(true);

      // 8. EntityQueryPicker + Entity Quick-Inspector + Belongings + Unified Pending Decisions
      const picker = await req(`${branch}/entities/picker?q=Harbor&limit=25`, "GET", owner);
      expect(picker.status).toBe(200);
      expect(Array.isArray(picker.data.items)).toBe(true);
      expect(picker.data.items.length).toBeGreaterThan(0);

      const inspector = await req(`${branch}/entities/${povId}/quick-inspector`, "GET", owner);
      expect(inspector.status).toBe(200);
      expect(inspector.data.entityId).toBe(povId);

      const belongings = await req(`${branch}/belongings`, "GET", owner);
      expect(belongings.status).toBe(200);
      expect(Array.isArray(belongings.data.items)).toBe(true);
      expect(Array.isArray(belongings.data.ownedVehicles.items)).toBe(true);

      const decisions = await req(`${branch}/decisions`, "GET", owner);
      expect(decisions.status).toBe(200);
      expect(Array.isArray(decisions.data.items)).toBe(true);

      // 9. Companion 356px HUD (/hud/pair, /hud/state readOnlyMode + openFullStudioUrl, /hud/cast keyset)
      const pairRes = await req("/hud/pair", "POST", owner, { worldId, branchId: "main" });
      expect(pairRes.status).toBe(200);
      const hudAuth = { authorization: `Bearer ${pairRes.data.token}` };
      const hudState = await req(`/hud/state?worldId=${worldId}&branchId=main`, "GET", hudAuth);
      expect(hudState.status).toBe(200);
      expect(hudState.data.openFullStudioUrl).toBe(`#/w/${worldId}/b/main/play`);
      expect(Array.isArray(hudState.data.folio)).toBe(true);
      for (const panel of hudState.data.folio) {
        expect(panel.viewSpec.nodes.some((n: any) => n.type === "VerbForm" || n.type === "ActionButton")).toBe(false);
      }

      const hudCast = await req(`/hud/cast?worldId=${worldId}&branchId=main&limit=10`, "GET", hudAuth);
      expect(hudCast.status).toBe(200);
      expect(Array.isArray(hudCast.data.items)).toBe(true);
      expect("nextCursor" in hudCast.data).toBe(true);

      // 10. Display Styles RE2 validation (valid RE2 accepted; PCRE lookahead/backref rejected or flagged disabled!)
      const validStyle = await req(`${branch}/display-styles`, "POST", owner, {
        label: "Strip Bracketed Aside",
        pattern: "\\[aside:([^\\]]+)\\]",
        replacementTemplate: "$1",
        placement: ["prose"],
        enabled: true,
      });
      expect(validStyle.status).toBe(200);

      const pcreStyle = await req(`${branch}/display-styles`, "POST", owner, {
        label: "Backref PCRE",
        pattern: "(foo)\\1",
        replacementTemplate: "$1",
        placement: ["prose"],
        enabled: true,
      });
      expect([200, 422]).toContain(pcreStyle.status);
      if (pcreStyle.status === 200) {
        expect(pcreStyle.data.enabled).toBe(false);
        expect(pcreStyle.data.engineStatus).toBe("needs_re2_rewrite");
      }

      // 11. Lazy Crystallize preview + 41-Book Bulk Triage + Scenario/World Card (0 dummy Narrator person!)
      const cryst = await req(`${branch}/cast/crystallize-all`, "POST", owner, { previewOnly: true });
      expect(cryst.status).toBe(200);
      expect(cryst.data.previewOnly).toBe(true);
      expect(typeof cryst.data.pendingActors).toBe("number");

      const coll = await req(`${branch}/wiki/collections`, "POST", owner, { title: "Imported Harbor Codex" });
      expect(coll.status).toBe(200);
      const triage = await req("/upgrade/triage-books", "POST", owner, {
        worldId,
        branchId: "main",
        assignments: [{ collectionId: coll.data.collectionId, epistemicTier: "objective_truth" }],
      });
      expect(triage.status).toBe(200);

      const scenarioCard = JSON.stringify({
        spec: "chara_card_v2",
        data: {
          name: "Narrator",
          description: "A coastal town built on salt and timber.",
          scenario: "Autumn storms close the causeway.",
          mes_example: "Rain tapped against the shuttered glass.",
          first_mes: "The lighthouse lamp turns slowly through the fog.",
          alternate_greetings: ["A bell rings across the dark slipway."],
        },
      });
      const scenarioJob = await req(`/worlds/${worldId}/import/jobs`, "POST", owner, {
        cardImportMode: "scenario_world_card",
        useDeterministicOnly: true,
        sources: [{ kind: "character_card_v2_v3", authority: "authoritative_canon", content: scenarioCard }],
      });
      expect(scenarioJob.status).toBe(200);
      const jobId = scenarioJob.data.jobId as string;
      const trays = await req(`/worlds/${worldId}/import/jobs/${jobId}/trays`, "GET", owner);
      expect(trays.status).toBe(200);
      const allItems = Object.values(trays.data.trays ?? {}).flatMap((t: any) => t?.items ?? []);
      const dummyNarrator = allItems.find((item: any) =>
        item.category === "people" && String(item.title ?? item.payload?.canonicalName ?? "").toLowerCase() === "narrator"
      );
      expect(dummyNarrator).toBeUndefined();

      // 12. Settings MUST reject update.restartCommand with 422
      const badSetting = await req("/settings/values", "PUT", owner, {
        key: "update.restartCommand",
        value: ["echo", "pwn"],
      });
      expect(badSetting.status).toBe(422);
      expect(badSetting.data.error.code).toBe("schema_invalid");

      // 13. Wave 3B: GET /entities/picker?blueprintTable=economy-core:accounts
      const bpPicker = await req(`${branch}/entities/picker?blueprintTable=economy-core:accounts&q=Pocket`, "GET", owner);
      expect(bpPicker.status).toBe(200);
      expect(bpPicker.data.items.some((r: any) => String(r.displayName ?? r.label ?? "").includes("Pocket Cash"))).toBe(true);
      const bpPickerDown = await req(`${branch}/entities/picker?blueprintTable=economy-core:accounts&q=Pocket`, "GET", player);
      expect(bpPickerDown.status).toBe(200);
      expect(bpPickerDown.data.items.some((r: any) => String(r.displayName ?? r.label ?? "").includes("Pocket Cash"))).toBe(true);

      // 14. Wave 3B: Veil DOWN omits warpedFromBeliefRevId & believesWronglyWarped on /mind & /beliefs (present under Veil OPEN)
      const seatCfg = await req(`${branch}/cast/${povId}/settings`, "PATCH", owner, {
        seatTier: "principal",
        voiceFingerprint: "steady harbor observer",
      });
      expect(seatCfg.status).toBe(200);
      const baseClaim = await req(`${branch}/cast/${povId}/beliefs`, "POST", owner, {
        subjectKind: "place",
        subjectId: place.data.entityId,
        claimFacet: "safety",
        claimMd: "The pier pilings are solid oak.",
        stance: "certain",
        confidenceBps: 9000,
      });
      expect(baseClaim.status).toBe(200);
      const warpedClaim = await req(`${branch}/cast/${povId}/beliefs`, "POST", owner, {
        subjectKind: "place",
        subjectId: place.data.entityId,
        claimFacet: "harbor-rumor",
        claimMd: "The toll house was abandoned last winter.",
        stance: "deceived",
        confidenceBps: 8000,
        warpedFromBeliefRevId: baseClaim.data.beliefRevId,
        divergenceNote: "Actually still staffed by the harbor watch.",
      });
      expect(warpedClaim.status).toBe(200);

      const mindOpen = await req(`${branch}/cast/${povId}/mind`, "GET", owner);
      expect(mindOpen.status).toBe(200);
      expect(mindOpen.data.whatTheyKnow.believesWronglyWarped.some((b: any) => b.warpedFromBeliefRevId === baseClaim.data.beliefRevId)).toBe(true);

      const mindDown = await req(`${branch}/cast/${povId}/mind`, "GET", player);
      expect(mindDown.status).toBe(200);
      expect(mindDown.data.whatTheyKnow.believesWronglyWarped ?? []).toEqual([]);
      expect(JSON.stringify(mindDown.data)).not.toContain("warpedFromBeliefRevId");
      expect(JSON.stringify(mindDown.data)).not.toContain("Actually still staffed");

      const beliefsDown = await req(`${branch}/cast/${povId}/beliefs`, "GET", player);
      expect(beliefsDown.status).toBe(200);
      expect(JSON.stringify(beliefsDown.data)).not.toContain("warpedFromBeliefRevId");

      // 15. Wave 3B: Veil DOWN "play" access on /places/:id (with hierarchy & known occupants), /floor-plan, /sensory-envelope & known-NPC /mind
      const parentRegion = await req(`${branch}/places`, "POST", owner, {
        canonicalName: "Salt Bay District",
        level: "region",
        public: true,
      });
      expect(parentRegion.status).toBe(200);
      const publicRoom = await req(`${branch}/places`, "POST", owner, {
        canonicalName: "Lantern Hall",
        level: "room",
        parentPlaceIds: [parentRegion.data.entityId],
        public: true,
      });
      expect(publicRoom.status).toBe(200);
      const fpSave = await req(`${branch}/places/${publicRoom.data.entityId}/floor-plan`, "PUT", owner, {
        scaleMeters: 1,
        rooms: [],
        walls: [],
        fixtures: [],
        anchorZones: [{ name: "Center Hearth", posM: { x: 5, y: 4, z: 0 } }],
      });
      expect(fpSave.status).toBe(200);
      const poseMove = await req(`${branch}/entities/${povId}/pose`, "PUT", owner, {
        pose: { realityId: "r1", placeId: publicRoom.data.entityId, posM: { x: 5, y: 4, z: 0 } },
      });
      expect(poseMove.status).toBe(200);

      const publicNpc = await req(`${branch}/entities`, "POST", owner, {
        kind: "person",
        canonicalName: "Mira Vance",
        public: true,
        pose: { realityId: "r1", placeId: publicRoom.data.entityId, posM: { x: 6, y: 4, z: 0 } },
      });
      expect(publicNpc.status).toBe(200);

      const placeDown = await req(`${branch}/places/${publicRoom.data.entityId}`, "GET", player);
      expect(placeDown.status).toBe(200);
      expect(placeDown.data.parentPlaceId).toBe(parentRegion.data.entityId);
      expect(placeDown.data.parentName).toBe("Salt Bay District");
      expect(Array.isArray(placeDown.data.occupants)).toBe(true);
      expect(placeDown.data.occupants.some((o: any) => o.entityId === publicNpc.data.entityId)).toBe(true);

      const floorDown = await req(`${branch}/places/${publicRoom.data.entityId}/floor-plan`, "GET", player);
      expect(floorDown.status).toBe(200);
      expect(floorDown.data.anchorZones.length).toBeGreaterThan(0);

      const envDown = await req(`${branch}/places/${publicRoom.data.entityId}/sensory-envelope?focusActorId=${povId}`, "GET", player);
      expect(envDown.status).toBe(200);
      expect(Array.isArray(envDown.data.zones)).toBe(true);

      // seat_player requesting another actor's /mind is denied 403; owner in Solo Veil DOWN sees ONLY public inTheWorld (0 internal mind/memory fields)
      const seatNpcDenied = await req(`${branch}/cast/${publicNpc.data.entityId}/mind`, "GET", player);
      expect(seatNpcDenied.status).toBe(403);
      const ownerDownHeaders = { ...owner, "x-rpe-veil": "down" };
      const knownNpcMindDown = await req(`${branch}/cast/${publicNpc.data.entityId}/mind`, "GET", ownerDownHeaders);
      expect(knownNpcMindDown.status).toBe(200);
      expect(knownNpcMindDown.data.actorId).toBe(publicNpc.data.entityId);
      expect(knownNpcMindDown.data.rightNow).toBeUndefined();
      expect(knownNpcMindDown.data.whatTheyKnow).toBeUndefined();
      expect(knownNpcMindDown.data.whatTheyRemember).toBeUndefined();

      // 16. Wave 3B: Belongings extendsWorkspace (outfits-edc joinedColumns + layers/loadouts sub-tabs) under OPEN & Veil DOWN
      const coat = await req(`${branch}/entities`, "POST", owner, {
        kind: "item",
        canonicalName: "Waxed Raincoat",
        physicalParent: { mode: "inside", parentEntityId: povId, slot: "torso" },
      });
      expect(coat.status).toBe(200);
      const regGarment = await req(`${branch}/blueprints/outfits-edc/verbs/registerGarment/invoke`, "POST", owner, {
        expectedHeadSeq: coat.data.headSeq,
        dryRun: false,
        args: {
          itemEntityId: coat.data.entityId,
          ownerEntityId: povId,
          label: "Waxed Raincoat",
          slot: "outer",
          layerOrder: 3,
          condition: "worn",
          concealment: "visible",
          warmthRating: 4,
        },
      });
      expect(regGarment.status).toBe(200);

      const belongOpen = await req(`${branch}/entities/${povId}/belongings`, "GET", owner);
      expect(belongOpen.status).toBe(200);
      expect(belongOpen.data.extensions?.["outfits-edc"]?.status).toBe("ok");
      expect(belongOpen.data.extensions?.["outfits-edc"]?.slots?.subTabs?.map((t: any) => t.specId)).toEqual(["layers", "loadouts"]);
      expect(belongOpen.data.joinedColumns?.length).toBeGreaterThanOrEqual(2);

      const belongDown = await req(`${branch}/entities/${povId}/belongings`, "GET", player);
      expect(belongDown.status).toBe(200);
      expect(belongDown.data.extensions?.["outfits-edc"]?.status).toBe("ok");
      const downLayersNodes = belongDown.data.extensions?.["outfits-edc"]?.subTabs?.layers?.spec?.nodes ?? [];
      expect(downLayersNodes.some((n: any) => n.type === "VerbForm")).toBe(false);

      // 17. Wave 3B: Host-slot LedgerTable recordCursor + queryId pagination
      const extraAcc = await req(`${branch}/blueprints/economy-core/verbs/createAccount/invoke`, "POST", owner, {
        expectedHeadSeq: regGarment.data.headSeq,
        dryRun: false,
        args: {
          kind: "cash_wallet",
          ownerEntityId: povId,
          currency: "USD",
          minorUnits: 2,
          label: "Dock Checking",
          balanceMinor: 12500,
        },
      });
      expect(extraAcc.status).toBe(200);
      const folioPage1 = await req(`${branch}/viewspecs/play.pov.folio?entityId=${povId}&blueprintId=economy-core&limit=1`, "GET", owner);
      expect(folioPage1.status).toBe(200);
      const econPanel = folioPage1.data.items.find((p: any) => p.blueprintId === "economy-core");
      expect(econPanel).toBeDefined();
      const ledgerNode = econPanel.viewSpec.nodes.find((n: any) => n.type === "LedgerTable");
      if (ledgerNode?.pagination?.nextCursor) {
        const folioPage2 = await req(
          `${branch}/viewspecs/play.pov.folio?entityId=${povId}&blueprintId=economy-core&limit=1&recordCursor=${encodeURIComponent(ledgerNode.pagination.nextCursor)}&queryId=${encodeURIComponent(ledgerNode.pagination.queryId ?? "accounts")}`,
          "GET",
          owner,
        );
        expect(folioPage2.status).toBe(200);
        const econPanel2 = folioPage2.data.items.find((p: any) => p.blueprintId === "economy-core");
        const ledgerNode2 = econPanel2.viewSpec.nodes.find((n: any) => n.type === "LedgerTable");
        expect(ledgerNode2.rows[0]?.id).not.toBe(ledgerNode.rows[0]?.id);
      }

      // 18. Wave 3B: Pin-to-Agent live guidance overlay inclusion + closing-craft-reminder sync
      const saveNote = await req("/files/content", "PUT", owner, {
        layer: "branch",
        worldId,
        branchId: "main",
        path: "notes/harbor-rule.md",
        content: "Always note the harbor foghorn when evening falls.",
      });
      expect(saveNote.status).toBe(200);
      const pinRes = await req("/files/pins", "PUT", owner, {
        worldId,
        branchId: "main",
        path: "notes/harbor-rule.md",
        roles: ["narrator"],
      });
      expect(pinRes.status).toBe(200);
      const narrOverlay = await server.supervisor.dispatch(guidanceOverlayOp, {
        connectionUrl: server.pg.connectionUrl,
        root: join(import.meta.dir, "../../guidance"),
        worldId,
        branchId: `${worldId}:main`,
        actorRole: "narrator",
      }, { actorKey: `${worldId}:main` });
      const narrEntries = Object.entries(narrOverlay.files);
      expect(narrEntries.some(([p, f]) => p.includes("harbor-rule.md") && !f.off && f.content.includes("harbor foghorn"))).toBe(true);
      const keeperOverlay = await server.supervisor.dispatch(guidanceOverlayOp, {
        connectionUrl: server.pg.connectionUrl,
        root: join(import.meta.dir, "../../guidance"),
        worldId,
        branchId: `${worldId}:main`,
        actorRole: "keeper",
      }, { actorKey: `${worldId}:main` });
      expect(Object.values(keeperOverlay.files).some(f => !f.off && f.content.includes("harbor foghorn"))).toBe(false);

      // 19. Wave 3B: Pending Decisions unions rpe_pending_external_request (approve & deny)
      const extReqId = crypto.randomUUID();
      await server.pg.sql`insert into rpe_v5.rpe_pending_external_request(
        request_id, world_id, branch_id, source_protocol, source_label, action_name, args_preview, presentation, status, created_at
      ) values (
        ${extReqId}, ${worldId}, ${worldId + ":main"}, 'mcp', 'Harbor Bridge', 'mcp.harbor.open_gate',
        ${server.pg.sql.json({ realityId: "r1", wordedPreview: "Open the north dock gate" })},
        ${server.pg.sql.json({ realityId: "r1", scopeSummary: "Open the north dock gate" })},
        'pending', ${Date.now()}
      )`;
      const decWithExt = await req(`${branch}/decisions`, "GET", owner);
      expect(decWithExt.status).toBe(200);
      expect(decWithExt.data.items.some((d: any) => d.kind === "external_request" && d.id === extReqId)).toBe(true);
      const resolvedExt = await req(`${branch}/decisions/external_request/${extReqId}/resolve`, "POST", owner, {
        decision: "deny",
        expectedHeadSeq: decWithExt.data.asOfStateSeq,
      });
      expect(resolvedExt.status).toBe(200);
      const decAfterExt = await req(`${branch}/decisions`, "GET", owner);
      expect(decAfterExt.data.items.some((d: any) => d.kind === "external_request" && d.id === extReqId)).toBe(false);

      // 20. Wave 3B: GET /runtime/update/status returns live idle fields before any remote check
      const idleStatus = await req("/runtime/update/status", "GET", owner);
      expect(idleStatus.status).toBe(200);
      expect(idleStatus.data.schemaVersion).toBe(51);
      expect(typeof idleStatus.data.channel).toBe("string");
      expect(typeof idleStatus.data.releaseSeq).toBe("number");
      expect(typeof idleStatus.data.restartAllowed).toBe("boolean");

      // 21. Wave 3C / Step 4.0: Veil DOWN X-Ray Room Occupancy & Sonar Firewall behind a Locked · 32 dB · Opaque portal
      // Place BOTH POV in publicRoom and hiddenNpc in lockedRoom at identical room-local coordinates (4,4,0)
      // so cross-room perception cannot compute false distanceM=0 across separate floor-plan frames!
      const povMoved = await req(`${branch}/entities/${povId}`, "PATCH", owner, {
        expectedHeadSeq: (await req(`${branch}/belongings`, "GET", owner)).data.asOfStateSeq,
        pose: { realityId: "r1", placeId: publicRoom.data.entityId, posM: { x: 4, y: 4, z: 0 } },
      });
      expect(povMoved.status).toBe(200);
      const lockedRoom = await req(`${branch}/places`, "POST", owner, {
        canonicalName: "Sealed Vault Room",
        level: "room",
        parentPlaceIds: [parentRegion.data.entityId],
        public: true,
      });
      expect(lockedRoom.status).toBe(200);
      const lockedDoor = await req(`${branch}/portals`, "POST", owner, {
        fromPlaceId: publicRoom.data.entityId,
        toPlaceId: lockedRoom.data.entityId,
        bidirectional: true,
        permeability: {
          traversal: { state: "locked" },
          visual: { state: "opaque" },
          acoustic: { attenuationDb: 32 },
        },
      });
      expect(lockedDoor.status).toBe(200);
      const hiddenNpc = await req(`${branch}/entities`, "POST", owner, {
        kind: "person",
        canonicalName: "Tarin Vale",
        public: true,
        pose: { realityId: "r1", placeId: lockedRoom.data.entityId, posM: { x: 4, y: 4, z: 0 } },
      });
      expect(hiddenNpc.status).toBe(200);
      const hiddenPack = await req(`${branch}/entities`, "POST", owner, {
        kind: "item",
        canonicalName: "Sealed Dispatch Case",
        public: true,
        physicalParent: { mode: "inside", parentEntityId: hiddenNpc.data.entityId, slot: "hand" },
      });
      expect(hiddenPack.status).toBe(200);

      for (const downHeaders of [player, ownerDownHeaders]) {
        const listPlacesDown = await req(`${branch}/places`, "GET", downHeaders);
        expect(listPlacesDown.status).toBe(200);
        const vaultSummary = listPlacesDown.data.items.find((p: any) => p.entityId === lockedRoom.data.entityId);
        expect(vaultSummary).toBeDefined();
        expect(vaultSummary.occupantCount ?? 0).toBe(0);
        expect(vaultSummary.occupants ?? []).toEqual([]);

        const vaultDetailDown = await req(`${branch}/places/${lockedRoom.data.entityId}`, "GET", downHeaders);
        expect(vaultDetailDown.status).toBe(200);
        expect(vaultDetailDown.data.occupantCount ?? 0).toBe(0);
        expect(vaultDetailDown.data.occupants).toEqual([]);
        expect(vaultDetailDown.data.items ?? []).toEqual([]);

        const castAtVaultDown = await req(`${branch}/cast?placeId=${lockedRoom.data.entityId}`, "GET", downHeaders);
        expect(castAtVaultDown.status).toBe(200);
        expect(castAtVaultDown.data.items).toEqual([]);

        const envCheck = await req(`${branch}/places/${publicRoom.data.entityId}/sensory-envelope?focusActorId=${povId}`, "GET", downHeaders);
        expect(envCheck.status).toBe(200);
        expect(envCheck.data.zones.some((z: any) => z.actorId === hiddenNpc.data.entityId)).toBe(false);
        expect(envCheck.data.zones.some((z: any) => !z.visible && z.clarity === "out_of_earshot" && z.actorId)).toBe(false);
      }
      // Solo Veil DOWN owner reading off-stage known NPC's /mind sees public identity ONLY (0 live place/pose/carriedItems!)
      const offstageMind = await req(`${branch}/cast/${hiddenNpc.data.entityId}/mind`, "GET", ownerDownHeaders);
      expect(offstageMind.status).toBe(200);
      expect(offstageMind.data.displayName).toBe("Tarin Vale");
      expect(offstageMind.data.inTheWorld.placeId).toBeUndefined();
      expect(offstageMind.data.inTheWorld.pose).toBeUndefined();
      expect(offstageMind.data.inTheWorld.carriedItems).toEqual([]);

      // 22. Wave 3C: Rule-5 Collective blueprintTable picker under Veil DOWN for a non-proposer member + HUD quests envelope
      const guild = await req(`${branch}/entities`, "POST", owner, {
        kind: "collective",
        canonicalName: "Harbor Guild",
        public: true,
      });
      expect(guild.status).toBe(200);
      const adopted = await req(`${branch}/blueprints/collectives-governance/verbs/adoptCharter/invoke`, "POST", owner, {
        expectedHeadSeq: guild.data.headSeq,
        dryRun: false,
        args: {
          collectiveEntityId: guild.data.entityId,
          label: "Harbor Guild",
          orgKind: "organization",
          voteBasis: "members",
          quorumBps: 5000,
          passThresholdBps: 5000,
          signatoryThreshold: 1,
        },
      });
      expect(adopted.status).toBe(200);
      const povOffice = await req(`${branch}/blueprints/collectives-governance/verbs/assignOffice/invoke`, "POST", owner, {
        expectedHeadSeq: adopted.data.headSeq,
        dryRun: false,
        args: {
          collectiveEntityId: guild.data.entityId,
          title: "Dock Warden",
          holderEntityId: povId,
          status: "filled",
          canVote: true,
        },
      });
      expect(povOffice.status).toBe(200);
      const allyOffice = await req(`${branch}/blueprints/collectives-governance/verbs/assignOffice/invoke`, "POST", owner, {
        expectedHeadSeq: povOffice.data.headSeq,
        dryRun: false,
        args: {
          collectiveEntityId: guild.data.entityId,
          title: "Harbor Clerk",
          holderEntityId: ally.data.entityId,
          status: "filled",
          canVote: true,
        },
      });
      expect(allyOffice.status).toBe(200);
      const motion = await req(`${branch}/blueprints/collectives-governance/verbs/proposeMotion/invoke`, "POST", owner, {
        expectedHeadSeq: allyOffice.data.headSeq,
        dryRun: false,
        args: {
          collectiveEntityId: guild.data.entityId,
          proposerEntityId: ally.data.entityId,
          title: "Rebuild North Slipway",
          summary: "Approve winter repairs for the timber slipway.",
          eligibleActorIds: [povId, ally.data.entityId],
        },
      });
      expect(motion.status).toBe(200);
      const motionPickerDown = await req(`${branch}/entities/picker?blueprintTable=collectives-governance:motions&q=Slipway`, "GET", player);
      expect(motionPickerDown.status).toBe(200);
      expect(motionPickerDown.data.items.some((i: any) => String(i.displayName ?? "").includes("Rebuild North Slipway"))).toBe(true);

      // Verify GET /viewspecs/world.systems.workspace?blueprintId=... returns 200 (Blueprint Forge preview contract)
      const wsSlot = await req(`${branch}/viewspecs/world.systems.workspace?blueprintId=economy-core`, "GET", owner);
      expect(wsSlot.status).toBe(200);
      expect(wsSlot.data.items.length).toBeGreaterThan(0);

      // Seed a real discovered quest for POV and verify /hud/state returns it cleanly
      const seededQuest = await req(`${branch}/story/quests`, "POST", owner, {
        expectedHeadSeq: motion.data.headSeq,
        title: "Recover the Cedar Manifest",
        discoveredBySeatIds: [povId],
        payload: { summary: "Confirm the winter cargo manifest before the morning ferry departs." },
      });
      expect(seededQuest.status).toBe(200);
      const hudQuestRes = await req(`/hud/state?worldId=${worldId}&branchId=main`, "GET", hudAuth);
      expect(hudQuestRes.status).toBe(200);
      const hudQuests = Array.isArray(hudQuestRes.data.quests) ? hudQuestRes.data.quests : hudQuestRes.data.quests?.items;
      expect(Array.isArray(hudQuests)).toBe(true);
      expect(hudQuests.some((q: any) => q.title === "Recover the Cedar Manifest")).toBe(true);
    } finally {
      await server.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  }, 60_000);

  test("Hardened Ed25519 anti-rollback updater, 409 schema_rollback_requires_backup, re2.wasm check, restart-command consent & rpe-monitor Recovery Shell", async () => {
    const dataDir = await tempDir("rpe-g4-updater-");
    const appDir = join(dataDir, "app");
    const r50 = join(appDir, "releases", "4.1.1.4.00");
    const r51 = join(appDir, "releases", "4.1.1.5.00");
    await mkdir(join(r50, "dist"), { recursive: true, mode: 0o700 });
    await mkdir(join(r51, "dist"), { recursive: true, mode: 0o700 });
    await mkdir(join(dataDir, "backups"), { recursive: true, mode: 0o700 });

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    await writeFile(join(r51, "dist", "update-public.pem"), pubPem, { mode: 0o600 });
    await writeFile(join(r50, "release-meta.json"), JSON.stringify({ version: "4.1.1.4.00", schemaVersion: 50, releaseSeq: 10 }));
    await writeFile(join(r51, "release-meta.json"), JSON.stringify({
      version: "4.1.1.5.00",
      schemaVersion: 51,
      releaseSeq: 12,
      preUpgradeBackupId: "pre-v51-snap",
      backupSchemaVersion: 50,
      backupVersion: "4.1.1.4.00",
    }));
    await symlink("releases/4.1.1.5.00", join(appDir, "current"));
    await symlink("releases/4.1.1.4.00", join(appDir, "known-good"));
    await symlink("releases/4.1.1.4.00", join(appDir, "previous"));
    await writeFile(join(appDir, "update.json"), JSON.stringify({
      stage: "healthy",
      version: "4.1.1.5.00",
      current: "4.1.1.5.00",
      schemaVersion: 51,
      releaseSeq: 12,
      highestReleaseSeq: 12,
      preUpgradeBackupId: "pre-v51-snap",
      backupSchemaVersion: 50,
      backupVersion: "4.1.1.4.00",
    }));

    // Serve signed manifests on loopback
    const dummyBundle = Buffer.from("// rpe dummy bundle\n");
    const bundleSha = createHash("sha256").update(dummyBundle).digest("hex");
    let currentManifest: { payload: string; signature: string };
    const makeSigned = (obj: Record<string, unknown>) => {
      const payload = JSON.stringify(obj);
      const signature = sign(null, Buffer.from(payload), privateKey).toString("base64");
      return { payload, signature };
    };
    const manifestServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/manifest.json") return Response.json(currentManifest, { headers: { connection: "close" } });
        if (path === "/dist/rpe.js") return new Response(dummyBundle, { headers: { connection: "close" } });
        return new Response(null, { status: 404, headers: { connection: "close" } });
      },
    });

    const supervisor = new KernelSupervisor();
    try {
      const base = `http://127.0.0.1:${manifestServer.port}`;
      // 1. Valid signed manifest with higher releaseSeq succeeds
      currentManifest = makeSigned({
        channel: "alpha",
        version: "4.1.1.5.01",
        schemaVersion: 51,
        releaseSeq: 13,
        files: [{ path: "dist/rpe.js", size: dummyBundle.length, sha256: bundleSha, url: `${base}/dist/rpe.js` }],
      });
      const ok = await supervisor.dispatch(checkUpdateOp, {
        dataDir,
        channel: "alpha",
        manifestUrl: `${base}/manifest.json`,
      });
      expect(ok.updateAvailable).toBe(true);
      expect(ok.version).toBe("4.1.1.5.01");

      // 2. Anti-rollback: older releaseSeq (11 < 12) MUST be refused
      currentManifest = makeSigned({
        channel: "alpha",
        version: "4.1.1.4.99",
        schemaVersion: 51,
        releaseSeq: 11,
        files: [{ path: "dist/rpe.js", size: dummyBundle.length, sha256: bundleSha, url: `${base}/dist/rpe.js` }],
      });
      let olderErr = "";
      try {
        await supervisor.dispatch(checkUpdateOp, { dataDir, channel: "alpha", manifestUrl: `${base}/manifest.json` });
      } catch (e) {
        olderErr = (e as Error).message;
      }
      expect(olderErr).toMatch(/release sequence|older/i);

      // 3. Tampered signature MUST be refused
      currentManifest = { ...currentManifest, signature: "A".repeat(86) + "==" };
      let sigErr = "";
      try {
        await supervisor.dispatch(checkUpdateOp, { dataDir, channel: "alpha", manifestUrl: `${base}/manifest.json` });
      } catch (e) {
        sigErr = (e as Error).message;
      }
      expect(sigErr).toMatch(/signature/i);

      // 4. Cross-schema rollback (v51 -> v50) without restoreBackupId MUST refuse with schema_rollback_requires_backup
      let rollbackErr: any;
      try {
        await rollbackPlan({ dataDir });
      } catch (e) {
        rollbackErr = e;
      }
      expect(rollbackErr?.code).toBe("schema_rollback_requires_backup");
      expect(String(rollbackErr?.message)).toContain("pre-v51-snap");

      // 5. Worker asset check verifies re2.wasm alongside quickjs.wasm and photon_rs_bg.wasm
      const inst = await checkInstallation(dataDir);
      expect(inst.workers?.digests["re2.wasm"]).toMatch(/^[0-9a-f]{64}$/);
      expect(inst.workers?.digests["quickjs.wasm"]).toMatch(/^[0-9a-f]{64}$/);
      expect(inst.workers?.digests["photon_rs_bg.wasm"]).toMatch(/^[0-9a-f]{64}$/);

      // 6. Restart command consent records SHA-256 fingerprint
      const restartArgv = ["/usr/bin/true"];
      const fp = createHash("sha256").update(JSON.stringify(restartArgv)).digest("hex");
      await writeFile(join(dataDir, "config.json"), JSON.stringify({ update: { restartCommand: restartArgv } }), { mode: 0o600 });
      const granted = await consent(dataDir, "allow", "restart-command", fp);
      expect(granted.grants.some(g => g.capability === "restart-command" && g.fingerprint === fp)).toBe(true);

      // 7. Standalone Zero-PG rpe-monitor Emergency Recovery Shell
      const secretKey = "owner-secret-key-for-recovery-check";
      await writeFile(join(dataDir, "owner-key.txt"), secretKey, { mode: 0o600 });
      await chmod(join(dataDir, "owner-key.txt"), 0o600);
      await writeFile(join(dataDir, "runtime.jsonl"), JSON.stringify({
        ts: Date.now(),
        level: "error",
        area: "startup",
        message: "Failed boot token=" + secretKey,
      }) + "\n", { mode: 0o600 });

      let retryCount = 0;
      let safeEnabled = false;
      const handleRecovery = recoveryShell({
        dataDir,
        status: () => ({
          ready: false,
          readOnly: safeEnabled,
          updating: false,
          stage: "healthy",
          failures: 1,
          lastError: "Database offline",
          version: "4.1.1.5.00",
        }),
        backups: async () => ({ items: [{ id: "pre-v51-snap", createdAt: Date.now(), byteSize: 1024 }], nextCursor: null }),
        run: async (action) => {
          if (action.operation === "restart") retryCount += 1;
          if (action.operation === "safe") safeEnabled = Boolean(action.readOnly);
          return Response.json({ ok: true, operation: action.operation, readOnly: safeEnabled });
        },
      });
      const recovery = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(req) { return handleRecovery(req, new URL(req.url)); },
      });
      try {
        const recOrigin = `http://127.0.0.1:${recovery.port}`;
        // Page renders cleanly without PG
        const page = await fetch(recOrigin + "/_local/recovery");
        expect(page.status).toBe(200);
        const html = await page.text();
        expect(html).toContain("Emergency recovery");

        // Unauthenticated mutation rejected 401
        const unauth = await fetch(recOrigin + "/_local/recovery/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ operation: "restart" }),
        });
        expect(unauth.status).toBe(401);

        // Sign in with owner key
        const login = await fetch(recOrigin + "/_local/recovery/signin", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: secretKey }),
        });
        expect(login.status).toBe(200);
        const recCookie = login.headers.get("set-cookie")!.split(";")[0];

        // Download Sanitized Crash Bundle: zero owner key leakage!
        const bundleRes = await fetch(recOrigin + "/_local/recovery/bundle", {
          headers: { cookie: recCookie },
          signal: AbortSignal.timeout(5000),
        });
        expect(bundleRes.status).toBe(200);
        const bundleText = await bundleRes.text();
        expect(bundleText).not.toContain(secretKey);

        // Switch to Safe Read-Only Mode + Retry Startup
        const safe = await fetch(recOrigin + "/_local/recovery/action", {
          method: "POST",
          headers: { cookie: recCookie, "content-type": "application/json" },
          body: JSON.stringify({ operation: "safe", readOnly: true }),
        });
        expect(safe.status).toBe(200);
        expect(safeEnabled).toBe(true);

        const retried = await fetch(recOrigin + "/_local/recovery/action", {
          method: "POST",
          headers: { cookie: recCookie, "content-type": "application/json" },
          body: JSON.stringify({ operation: "restart" }),
        });
        expect(retried.status).toBe(200);
        expect(retryCount).toBe(1);
      } finally {
        recovery.stop(true);
      }
      // 8. Wave 3C: Genuine end-to-end execution of stageAndApplyUpdateOp (including dot:true .agents/ & .prompts/ hidden files, root symlinks, automatic pre-upgrade backup) + cross-schema rollbackUpdateOp + flat 4.1.1.4.02 app/current/rpe.js boot
      const hiddenAgent = Buffer.from("# Agent guidance dot-file\n");
      const hiddenPrompt = Buffer.from("# Closing craft reminder dot-file\n");
      const hiddenAgentSha = createHash("sha256").update(hiddenAgent).digest("hex");
      const hiddenPromptSha = createHash("sha256").update(hiddenPrompt).digest("hex");
      // Produce a genuine gzip+tar+SHA-256 .rpe-backup archive for real stageAndApplyUpdateOp & rollbackUpdateOp verification
      const validBkDir = await tempDir("rpe-g4-valid-bk-");
      const validBkArchive = join(validBkDir, "seed.rpe-backup");
      try {
        const seedSrv = await createRpeV5Server({ dataDir: validBkDir, port: 0, uiDir: join(BUILD_DIST, "ui") });
        await seedSrv.close();
        await offlineBackup({ dataDir: validBkDir, out: validBkArchive });
      } finally {
        // Keep validBkArchive until e2eServer block finishes
      }

      const mockCliScript = (ver: string) => Buffer.from(`#!/usr/bin/env bun
import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
if (process.argv.includes("--version")) { console.log("rpe ${ver}"); process.exit(0); }
if (process.argv.includes("backup")) {
  const out = process.argv[process.argv.indexOf("--out") + 1];
  await mkdir(dirname(out), { recursive: true });
  await copyFile(${JSON.stringify(validBkArchive)}, out);
  process.exit(0);
}
if (process.argv.includes("restore") || process.argv.includes("unit-prestart")) {
  process.exit(0);
}
process.exit(0);
`);
      const r51Mock = mockCliScript("4.1.1.5.00");
      const r52Mock = mockCliScript("4.1.1.5.02");
      const r52Sha = createHash("sha256").update(r52Mock).digest("hex");
      const pubPemBuf = Buffer.from(pubPem);
      const pubPemSha = createHash("sha256").update(pubPemBuf).digest("hex");

      // Separate real end-to-end updater dataDir with a live loopback health + artifact server
      const updDir = await tempDir("rpe-g4-e2e-upd-");
      let activeHealthVer = "4.1.1.5.00";
      let e2eManifest: { payload: string; signature: string };
      const e2eServer = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(req) {
          const p = new URL(req.url).pathname;
          if (p === "/manifest.json") return Response.json(e2eManifest, { headers: { connection: "close" } });
          if (p === "/health") return Response.json({ ready: true, version: activeHealthVer }, { headers: { connection: "close" } });
          if (p === "/dist/rpe.js") return new Response(r52Mock, { headers: { connection: "close" } });
          if (p === "/dist/update-public.pem") return new Response(pubPemBuf, { headers: { connection: "close" } });
          if (p === "/dist/guidance/.agents/narrator.md") return new Response(hiddenAgent, { headers: { connection: "close" } });
          if (p === "/dist/guidance/.prompts/closing-craft-reminder.md") return new Response(hiddenPrompt, { headers: { connection: "close" } });
          return new Response(null, { status: 404, headers: { connection: "close" } });
        },
      });
      try {
        const e2eBase = `http://127.0.0.1:${e2eServer.port}`;
        const curRel = join(updDir, "app/releases/4.1.1.5.00");
        await mkdir(join(curRel, "dist"), { recursive: true, mode: 0o700 });
        await mkdir(join(updDir, "backups"), { recursive: true, mode: 0o700 });
        await writeFile(join(curRel, "dist/rpe.js"), r51Mock, { mode: 0o700 });
        await writeFile(join(curRel, "dist/update-public.pem"), pubPem, { mode: 0o600 });
        await writeFile(join(curRel, "release-meta.json"), JSON.stringify({ version: "4.1.1.5.00", schemaVersion: 51, releaseSeq: 12, channel: "alpha" }));
        await symlink("releases/4.1.1.5.00", join(updDir, "app/current"));
        await symlink("releases/4.1.1.5.00", join(updDir, "app/known-good"));
        await writeFile(join(updDir, "app/update.json"), JSON.stringify({
          stage: "healthy", version: "4.1.1.5.00", current: "4.1.1.5.00", channel: "alpha",
          schemaVersion: 51, releaseSeq: 12, highestReleaseSeq: 12,
        }));
        const e2eRestart = ["/usr/bin/true"];
        const e2eFp = createHash("sha256").update(JSON.stringify(e2eRestart)).digest("hex");
        await writeFile(join(updDir, "config.json"), JSON.stringify({ update: { restartCommand: e2eRestart } }), { mode: 0o600 });
        await consent(updDir, "allow", "restart-command", e2eFp);

        // Execute REAL cross-schema stageAndApplyUpdateOp (v51 -> v52, releaseSeq 12 -> 14, with dot-files!)
        e2eManifest = makeSigned({
          channel: "alpha",
          version: "4.1.1.5.02",
          schemaVersion: 52,
          releaseSeq: 14,
          files: [
            { path: "dist/rpe.js", size: r52Mock.length, sha256: r52Sha, url: `${e2eBase}/dist/rpe.js` },
            { path: "dist/update-public.pem", size: pubPemBuf.length, sha256: pubPemSha, url: `${e2eBase}/dist/update-public.pem` },
            { path: "dist/guidance/.agents/narrator.md", size: hiddenAgent.length, sha256: hiddenAgentSha, url: `${e2eBase}/dist/guidance/.agents/narrator.md` },
            { path: "dist/guidance/.prompts/closing-craft-reminder.md", size: hiddenPrompt.length, sha256: hiddenPromptSha, url: `${e2eBase}/dist/guidance/.prompts/closing-craft-reminder.md` },
          ],
        });
        activeHealthVer = "4.1.1.5.02";
        const applied = await supervisor.dispatch(stageAndApplyUpdateOp, {
          dataDir: updDir,
          channel: "alpha",
          manifestUrl: `${e2eBase}/manifest.json`,
          healthUrl: `${e2eBase}/health`,
          startupMs: 5000,
        });
        expect(applied.stage).toBe("healthy");
        expect(applied.version).toBe("4.1.1.5.02");
        expect(applied.preUpgradeBackupId).toBeTruthy();
        expect(await readlink(join(updDir, "app/known-good"))).toBe("releases/4.1.1.5.02");
        // Verify root-level flat compatibility symlinks AND hidden dot-files exist inside staged release!
        expect(await Bun.file(join(updDir, "app/current/rpe.js")).exists()).toBe(true);
        expect(await Bun.file(join(updDir, "app/current/guidance/.agents/narrator.md")).text()).toBe("# Agent guidance dot-file\n");
        expect(await Bun.file(join(updDir, "app/current/guidance/.prompts/closing-craft-reminder.md")).text()).toBe("# Closing craft reminder dot-file\n");

        // Equal releaseSeq (14 <= 14) for a different version MUST be rejected
        e2eManifest = makeSigned({
          channel: "alpha",
          version: "4.1.1.5.03",
          schemaVersion: 52,
          releaseSeq: 14,
          files: [{ path: "dist/rpe.js", size: r52Mock.length, sha256: r52Sha, url: `${e2eBase}/dist/rpe.js` }],
        });
        let equalErr = "";
        try {
          await supervisor.dispatch(checkUpdateOp, { dataDir: updDir, channel: "alpha", manifestUrl: `${e2eBase}/manifest.json` });
        } catch (e) {
          equalErr = (e as Error).message;
        }
        expect(equalErr).toMatch(/release sequence|older/i);

        // Execute REAL cross-schema rollbackUpdateOp (v52 -> v51 with paired preUpgradeBackupId!)
        activeHealthVer = "4.1.1.5.00";
        const rolled = await supervisor.dispatch(rollbackUpdateOp, {
          dataDir: updDir,
          targetVersion: "4.1.1.5.00",
          restoreBackupId: applied.preUpgradeBackupId!,
          healthUrl: `${e2eBase}/health`,
          startupMs: 5000,
        });
        expect(rolled.stage).toBe("rolled_back");
        expect(rolled.version).toBe("4.1.1.5.00");
        expect(rolled.restoredBackupId).toBe(applied.preUpgradeBackupId);
      } finally {
        e2eServer.stop(true);
        await rm(updDir, { recursive: true, force: true });
        await rm(validBkDir, { recursive: true, force: true });
      }

      // 9. Wave 3C: Real simulated flat 4.1.1.4.02 <dataDir>/app/current/rpe.js boot & restart preserving app/known-good until healthy
      const flatDir = await tempDir("rpe-g4-flat-");
      try {
        const flatCur = join(flatDir, "app/current");
        const flatGood = join(flatDir, "app/releases/4.1.1.4.02");
        await mkdir(flatGood, { recursive: true, mode: 0o700 });
        await writeFile(join(flatGood, "marker.txt"), "prior-4.1.1.4.02");
        await symlink("releases/4.1.1.4.02", join(flatDir, "app/known-good"));
        // Copy built dist/* directly into flat app/current/ (exact 4.1.1.4.02 install layout, portable across Linux & macOS)
        await cp(BUILD_DIST, flatCur, { recursive: true });
        expect(await readlink(join(flatDir, "app/known-good"))).toBe("releases/4.1.1.4.02");

        const bootFlat = async () => {
          const p = Bun.spawn([process.execPath, join(flatDir, "app/current/rpe.js"), "serve", "--data", flatDir, "--host", "127.0.0.1", "--port", "0"], {
            env: { ...process.env, DATABASE_URL: "" },
            stdout: "pipe",
            stderr: "pipe",
          });
          let buf = "";
          let listenUrl = "";
          const reader = (async () => {
            for await (const chunk of p.stdout) {
              buf += new TextDecoder().decode(chunk);
              const m = buf.match(/Listening at (http:\/\/[^\s]+)/);
              if (m) { listenUrl = m[1]; break; }
            }
          })();
          await Promise.race([reader, Bun.sleep(25_000)]);
          return { proc: p, url: listenUrl };
        };

        const run1 = await bootFlat();
        try {
          expect(run1.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
          const uiRes = await fetch(run1.url + "/ui/");
          expect(uiRes.status).toBe(200);
          const stRes = await fetch(run1.url + "/api/v1/status");
          expect(stRes.status).toBe(200);
          expect((await stRes.json()).ready).toBe(true);
          expect(await readlink(join(flatDir, "app/known-good"))).toBe("releases/4.1.1.5.00");
        } finally {
          run1.proc.kill("SIGTERM");
          await run1.proc.exited;
        }
        // Subsequent restart via the exact same <dataDir>/app/current/rpe.js systemd ExecStart path MUST also succeed!
        const run2 = await bootFlat();
        try {
          expect(run2.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
          const uiRes2 = await fetch(run2.url + "/ui/");
          expect(uiRes2.status).toBe(200);
        } finally {
          run2.proc.kill("SIGTERM");
          await run2.proc.exited;
        }
      } finally {
        await rm(flatDir, { recursive: true, force: true });
      }

      // Verify real backup archive creation + restore after simulated SIGKILL (stale postmaster.pid + newer extra table dropped by CASCADE)
      const bkDir = await tempDir("rpe-g4-bk-");
      const bkArchive = join(bkDir, "pre-upgrade.rpe-backup");
      try {
        const srv = await createRpeV5Server({ dataDir: bkDir, port: 0, uiDir: join(BUILD_DIST, "ui") });
        const bkReq = api(srv.url);
        const bkKey = (await Bun.file(join(bkDir, "owner-key.txt")).text()).trim();
        const bkSign = await bkReq("/auth/signin", "POST", {}, { key: bkKey });
        const bkOwner = { cookie: bkSign.headers.get("set-cookie")!.split(";")[0], "x-rpe-csrf": bkSign.data.csrfToken };
        const w1 = await bkReq("/worlds", "POST", bkOwner, { title: "Before Upgrade World" });
        expect(w1.status).toBe(200);
        const [pgDirRow] = await srv.pg.sql`select current_setting('data_directory') as dir`;
        const pgDataDir = String(pgDirRow.dir);
        await srv.close();

        await offlineBackup({ dataDir: bkDir, out: bkArchive });
        // Simulate schema v52 table + stale postmaster.pid from SIGKILL
        const srv2 = await createRpeV5Server({ dataDir: bkDir, port: 0, uiDir: join(BUILD_DIST, "ui") });
        await srv2.pg.sql`create table if not exists rpe_v5.rpe_future_v52_probe(id text primary key)`;
        await srv2.close();
        await writeFile(join(pgDataDir, "postmaster.pid"), "99999999\n" + pgDataDir + "\n", { mode: 0o600 });

        await offlineRestore({ dataDir: bkDir, file: bkArchive });
        const srv3 = await createRpeV5Server({ dataDir: bkDir, port: 0, uiDir: join(BUILD_DIST, "ui") });
        try {
          const [probe] = await srv3.pg.sql`select to_regclass('rpe_v5.rpe_future_v52_probe') as reg`;
          expect(probe.reg).toBeNull();
          const worldsAfter = await api(srv3.url)("/worlds", "GET", { authorization: "Bearer " + bkKey });
          expect(worldsAfter.status).toBe(200);
          expect(worldsAfter.data.items.some((w: any) => w.title === "Before Upgrade World")).toBe(true);
        } finally {
          await srv3.close();
        }
      } finally {
        await rm(bkDir, { recursive: true, force: true });
      }

      // Verify real built `rpe monitor` process with faulted child release (0 PG/worker in monitor, honest stopped/failed status)
      const monDir = await tempDir("rpe-g4-mon-");
      const monKey = "monitor-owner-secret-key-999";
      await writeFile(join(monDir, "owner-key.txt"), monKey, { mode: 0o600 });
      await mkdir(join(monDir, "app/releases/4.1.1.5.00/dist"), { recursive: true, mode: 0o700 });
      // Broken child entrypoint that exits immediately to fault startup
      await writeFile(join(monDir, "app/releases/4.1.1.5.00/dist/rpe.js"), "process.exit(1);\n", { mode: 0o600 });
      await symlink("releases/4.1.1.5.00", join(monDir, "app/current"));
      // Pick a free loopback port
      const probePort = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
      const monPort = probePort.port;
      probePort.stop(true);
      const monProc = Bun.spawn([process.execPath, join(BUILD_DIST, "rpe.js"), "serve", "--monitor", "--data", monDir, "--host", "127.0.0.1", "--port", String(monPort)], {
        env: { ...process.env, DATABASE_URL: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      try {
        let up = false;
        for (let i = 0; i < 40; i++) {
          try {
            const r = await fetch(`http://127.0.0.1:${monPort}/_local/recovery`, { signal: AbortSignal.timeout(500) });
            if (r.status === 200) { up = true; break; }
          } catch { /* wait */ }
          await Bun.sleep(100);
        }
        expect(up).toBe(true);
        const recHtml = await (await fetch(`http://127.0.0.1:${monPort}/_local/recovery`)).text();
        expect(recHtml).toContain("Main engine stopped — recovery active");
        const monSign = await fetch(`http://127.0.0.1:${monPort}/_local/recovery/signin`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: monKey }),
        });
        expect(monSign.status).toBe(200);
        const monCookie = monSign.headers.get("set-cookie")!.split(";")[0];
        const monStatus = await (await fetch(`http://127.0.0.1:${monPort}/_local/recovery/status`, {
          headers: { cookie: monCookie },
        })).json();
        expect(monStatus.ready).toBe(false);
        // Wait until monitor is idle from initial faulted child launch, then switch into safe read-only mode
        for (let i = 0; i < 30; i++) {
          const st = await (await fetch(`http://127.0.0.1:${monPort}/_local/recovery/status`, { headers: { cookie: monCookie } })).json();
          if (!st.updating) break;
          await Bun.sleep(100);
        }
        const monSafe = await fetch(`http://127.0.0.1:${monPort}/_local/recovery/action`, {
          method: "POST",
          headers: { cookie: monCookie, "content-type": "application/json" },
          body: JSON.stringify({ operation: "safe", readOnly: true }),
        });
        expect(monSafe.status).toBe(202);
        let enteredSafe = false;
        for (let i = 0; i < 30; i++) {
          const st2 = await (await fetch(`http://127.0.0.1:${monPort}/_local/recovery/status`, {
            headers: { cookie: monCookie },
          })).json();
          if (st2.readOnly === true) { enteredSafe = true; break; }
          await Bun.sleep(100);
        }
        expect(enteredSafe).toBe(true);
      } finally {
        monProc.kill("SIGTERM");
        await monProc.exited;
        await rm(monDir, { recursive: true, force: true });
      }
    } finally {
      manifestServer.stop(true);
      await supervisor.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  }, 90_000);
});
