// Stage G4 / Wave 3 black-box verification: 4-pillar Studio APIs, federated Omnibar,
// ViewSpec v2 manifest/picker/inspector, Belongings Q6=A, Pending Decisions, seat_player
// Assistant membrane, scenario_world_card import, display styles, bulk book triage,
// 356px Companion HUD, Ed25519 anti-rollback updater, cross-schema rollback 409,
// restart-command consent, and rpe-monitor Standalone Emergency Recovery Shell.
import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRpeV5Server } from "../../src/api/server";
import { KernelSupervisor } from "../../src/supervisor";
import { checkInstallation, consent } from "../../src/api/cli/local";
import { checkUpdateOp, rollbackPlan } from "../../src/kernel/update";
import { recoveryShell } from "../../src/kernel/update/recovery-shell";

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
      expect(Array.isArray(belongings.data.ownedVehicles)).toBe(true);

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
      expect(olderErr).toMatch(/older/i);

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
    } finally {
      manifestServer.stop(true);
      await supervisor.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  }, 60_000);
});
