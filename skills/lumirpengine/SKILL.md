---
name: lumirpengine
description: Use LumiRPEngine v54 through a scoped MCP grant to read or curate World Books, Blueprints, places, cast minds, promises, realities, artifacts, guidance, and story turns.
---

# LumiRPEngine v54

Internal RPE seats, the built-in Studio **Assistant**, and external `/mcp` clients share one **Unified Action & Blueprint Registry**. Each action has one ID and one schema. The seat determines which actions and fields you see. Connecting through MCP adds no privileges. Owner-approved writes in Assistant and External Tools show identical **Before / After** receipts with one-click **Undo**.

- **`steward_company`** gives Company seats, Assistant, and steward grants the tools their role permits for managing the story and its Blueprints.
- **`diegetic_cast`** binds `$povEntityId` to the character for Cast and `pov_actor` grants. It omits steward actions, backstage fields, and fourth-wall language. Cast uses `tool_search` to discover mounted Blueprint verbs marked `deferred: true`.

## Connect one client to one story

In **System ⚙ → External Tools (MCP) → Pair a client**, select the story, branch, company role, and write policy (and bind a character when pairing a character role). Give each client a distinct name. In **Connect Your Client**, choose **Test / Verify Grant**. Studio performs an MCP handshake and counts the tools on every page. A successful result reads **Connected · N tools**.

Use **Copy Client Config** for the transport your client supports. **Copy Config** copies working JSON with the secret even while the preview is masked. **Reveal token** is optional. Save the copied configuration only in the client's private configuration store. Never paste the token into a conversation, command line, log, issue, or tracked file. Leaving this step clears the one-time token. To change a client's name, role, or write policy later without replacing or disconnecting its token, click **Edit** (**Edit client access**) beside the grant. Revoke a lost or exposed grant and pair again.

### Streamable HTTP

Studio substitutes its own origin and the new grant for the placeholders.

```json
{
  "mcpServers": {
    "rpengine": {
      "url": "<origin>/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

### Stdio Bridge (lumirpengine mcp)

Requires the `lumirpengine` CLI on your PATH. The bridge forwards MCP to the same story server. Use the origin alone for `RPE_URL`.

```json
{
  "mcpServers": {
    "rpengine": {
      "command": "lumirpengine",
      "args": ["mcp"],
      "env": { "RPE_URL": "<origin>", "RPE_TOKEN": "<token>" }
    }
  }
}
```

## Discover access and handle consent

1. Initialize the connection and send `notifications/initialized`. A direct HTTP client retains the negotiated `MCP-Protocol-Version` and `Mcp-Session-Id` for subsequent requests, including `DELETE /mcp` when closing.
2. Read `rph_bootstrap` for the story, branch, seat, write policy, and mounted Blueprints. Use `rph_resume` for the current head and active reality. Never substitute a different story or character. Follow `tools/list` using `nextCursor` until it ends. Refresh discovery on `notifications/tools/list_changed`.
3. Use `rph_discover` with a query, then `rph_describe` with the exact action name for its live input schema. Call a listed tool directly or use `rph_call` with `action` and `arguments`. The same protection applies to both. Read mounted resources with `rph_read` and role guidance with `rph_guidance`.
4. Read the affected record first. When the schema supports it, pass the observed `expectedHeadSeq` and `realityId`. Keep `asOfStateSeq` fixed across pages where available. Use the returned cursor without editing it. On a revision conflict, reread the target and review the differences before proposing a change again.

| Grant writePolicy | Effect of a write |
| --- | --- |
| `read_only` · Read Only | Live writes fail with HTTP 403 `seat_forbidden`. Reads depend on the granted role. Passing `dryRun: true` on any non-turn mutation (including external `pov_actor` calls to `$povEntityId`-scoped `bp.<pack>.<verb>` tools) runs a rolled-back PostgreSQL savepoint trial without committing state or queuing approval. |
| `draft_only` · Draft Preview Only | Runs a rolled-back PostgreSQL savepoint trial with `dryRun: true`, returning real diffs and hook effects. Nothing is saved or queued for approval. |
| `confirm_writes` · Confirm Writes | Passing `dryRun: true` runs an immediate rolled-back savepoint trial without queuing approval. Live writes park for owner review of the named client, plain-language summary, and before/after values in **System → External Tools (MCP) → Pending External Requests**, approving individually or in batches (**Approve Selected (N)** / **Approve All on Page (N)**). |
| `allow_writes` · Allow Direct Writes | Steward roles only (`Assistant`, `Workshop Architect`, `GM`, `Co-GM`, `Author`, `Clerk`; rejected on character seats). Passing `dryRun: true` runs a rolled-back savepoint trial; live calls apply steward changes directly with full CoW receipts and **Undo**. Blueprint verbs marked `owner_confirm` still park for review unless overridden in mount policies. |

**Universal Savepoint `dryRun: true` (Test Preview).** Every non-turn state-mutating action in the Unified Registry (`world_graph.*`, `promises.*`, `realities.*`, `artifacts.*`, `cast_mind.*`, `wiki.*`, `guidance.*`, `blueprints.*`, and `bp.<packId>.<verbId>`) accepts `dryRun: true`. Trials execute the real route and Blueprint hook cascade inside an unconditionally rolled-back PostgreSQL savepoint (`0` bytes committed, `headSeq` unchanged, `0` branch notifications, `0` pending external requests) while still enforcing `403 effort_locked`, `403 player_agency_violation`, `SEAT_EPISTEMIC_MATRIX`, and `authorizePovBlueprintVerb`. Live async turn actions (`turns.send_turn`, `turns.steer_live_turn`, `turns.hand_back_live_turn`) are excluded from mutation `dryRun` and are served by `turns.preflight_turn` and `turns.preview_time_skip`.

A pending request has a `requestId`. Report it as waiting. Approval rechecks the grant and the reviewed target. Unrelated edits can pass when `expectedHeadSeq` was unpinned and the target and prior values still match. Each request in a batch of 1–50 gets its own savepoint. Valid changes commit with individual **Undo** receipts. Conflicts stay pending with an explanation. If the connection drops, check the decision and receipt with `rph_approval_status` to avoid duplicate writes. Never resubmit a denied change automatically.

**Effort and player agency are immutable.** Canonical YAML guidance files (`RPE-global.yml`, `.agents/<role>/{skills,tools,prompts,rules,agent,config}.yml`, `.tools/*.yml`) can be read and edited through `guidance.*`, but any write, supplement, suppression, or `delete_override` that adds, modifies, moves, null-deletes, or removes a different `thinkingLevel` / `thinking_level` / `effort` / `reasoningEffort` value fails with HTTP `403 effort_locked` (including `dryRun: true` trials and `allow_writes` grants). Non-effort edits that preserve effective and layer effort values identically succeed with `effortMutated: 0`. Merging a human player character (PC) into a non-player character (NPC), overwriting the human PC's Tier-3 self, or writing an `active_plan` working slot on a human PC fails with HTTP `403 player_agency_violation`. Direct writes still require `confirmProtectedUnlock` where applicable.

## Domain catalogs

The grant's seat and mounted packs determine which entries appear. A missing tool is unavailable for this seat. Follow the live schema for optional filters, paging fields, and required identifiers.

### 1. World Books and articles (`wiki.*`)

| Tool | Use |
| --- | --- |
| `wiki.list_collections` | Search books with `q`. Read active or archived status, entry counts, review counts, and active Zone 2 token totals. |
| `wiki.upsert_collection` | Create or edit a World Book collection's title, enabled status, or activation rule. |
| `wiki.delete_collection` | Delete a World Book collection at the observed revision. |
| `wiki.toggle_collection` | Set `enabled` for one `collectionId`. Archiving retains its articles. |
| `wiki.bulk_triage_collection` | Select a collection and an action from `enable_book`, `archive_book`, `clear_review_queue`, `bulk_set_tier` with `tier`, or `bulk_set_presence_policy` with `presencePolicy`. |
| `wiki.triage_books` | Assign imported book categories across multiple World Books. |
| `wiki.list_articles` | Browse by collection, tier, review state, lens, or search text. |
| `wiki.read_article` | Read a `slug` through an authorized lens, optionally comparing an earlier turn. |
| `wiki.upsert_article` | Create with `slug`, `title`, and `markdownTemplate`, or update selected fields such as `salienceRank`. |
| `wiki.delete_article` | Delete an article by `slug`. |
| `wiki.toggle_article` | Set `enabled` for a slug. Disabling makes the article reference-only. Select a presence policy when enabling it. |
| `wiki.batch_triage_articles` | Update `1..100` slugs in one CoW revision (`salienceRank`, `collectionId`, `epistemicTier`, `tier2Subfacet`, `tier3Scope`, `presencePolicy`, `boundEntityIds`, `needsPublicReview`, `retireLegacyTriggers`). Clearing review or retiring triggers fails if legacy directives remain. |
| `wiki.preview_bind_wizard` | Preview entity bindings and trigger retirements for legacy World Book entries. |
| `wiki.apply_bind_wizard` | Apply reviewed Bind Wizard entity bindings and optional legacy trigger retirement. |
| `wiki.retire_legacy_triggers` | Retire legacy trigger facets on a named article slug. |
| `wiki.simulate_activation` | Supply `sampleText` and optional prior turns, place, or present entities to preview activation. |
| `wiki.read_settings` | Inspect the branch's `inlineTokenBudget`, `scanDepthTurns`, and `maxRecursionPasses`. |
| `wiki.update_settings` | Change the branch's token budget, turn scan depth, or recursion passes. |
| `wiki.propose_canon` | Supply a slug or entity and `expectedCanonRev` for separate canon review. |
| `wiki.manage_retcon_fence` | Set or retract the continuity fence for an objective article. |

Both article upsert and batch triage accept an optional `salienceRank` (`1..1000`, default `100`). Depth-0 keyword ties sort by lowest rank first, then entity kind (person, collective, item, place, general), then `slug` in ascending order.

### 2. Blueprints, Atlas, Caseboard, Governance and Economy (`blueprints.*` & `bp.*`)

| Tool | Use |
| --- | --- |
| `blueprints.list_catalog` | Inspect mounted and available first-party Blueprint packs, current vs. latest versions, and `upgradeAvailable` status. |
| `blueprints.configure_mount` | Mount a built-in Blueprint pack or update its granularity, enabled flag, paused hooks/verbs, or approval policies. |
| `blueprints.upgrade_first_party_mounts` | Upgrade eligible mounted first-party Blueprints in dependency order and refresh tool discovery. |
| `blueprints.list_workspaces` | Inspect mounted workspace panels and available views. |
| `blueprints.describe_pack` | Read live table schemas, verb JSON schemas, `verbAuthority`, and `PackV54Declarations` for a first-party or user-authored pack. |
| `blueprints.read_pov_quick_dock` | Read the current point-of-view summary and relevant workspace badges. |
| `blueprints.query_records` | Select `blueprintId`, `tableId`, and a lens (`$povEntityId` or `gm_steward`). An unknown table returns `400 schema_invalid` with the pack's valid `tableId` values. |
| `blueprints.invoke_verb` | Supply `blueprintId`, `verb`, and `args` for a discovered verb. Observe the pack's approval policy as well as grant consent. |
| `bp.<packId>.<verbId>` | Call an enabled, unpaused verb directly with its own arguments under the same authority and approval rules. |
| `bp.collectives-governance.upsert_collective` | Create or edit an organization as a steward. |
| `bp.collectives-governance.issue_office_directive` | Issue a directive under an authorized office. |
| `bp.collectives-governance.upsertDirective` | Create or update an institutional directive with optional `startAtClockMs` and `endAtClockMs` windows as a steward. |
| `bp.economy-core.upsertRecurringFlow` | Schedule or amend a recurring payment. |
| `bp.economy-core.update_account` | Edit or freeze an account. Closing requires zero balance and zero holds. |
| `bp.economy-modern-banking.retire_payroll_profile` | Retire a payroll profile. This also stops its linked scheduled payment unless you pass `retireLinkedRecurringFlow: false`. |
| `blueprints.list_atlas_layers` | Find mounted map layers, geometry fields, and fog policies. |
| `blueprints.upsert_map_pin` | Place or move an `entityId` with a world `pose` in the selected reality. |
| `blueprints.pin_to_caseboard` | Pin a chronicle beat, diegetic artifact, article, entity, or manual note with its source and title. |

**Acting for a character.** On verbs with `audience: "pov_actor"`, the GM, Co-GM, Clerk, Stage Director, Workshop Architect, and Assistant can pass `asActorId`. RPE checks that character's authority, including ownership, multi-party `partyEntityIds[]` contract participation, or office grants (`actingAsOfficeId`, including `0`-value or non-monetary contract amendments within `capMinorUnits`), and records the acting seat on the receipt.

**Activation windows.** Recurring flows and `collectives-governance` directives accept optional `startAtClockMs` and `endAtClockMs`. Live ticks and multi-month **Skip** honor both bounds.

### 3. World Graph (`world_graph.*`)

| Tool | Use |
| --- | --- |
| `world_graph.list_entities` | Use keyset paging (`limit <= 200`, pass `nextCursor` as `cursor`). Filter by `kind`, `placeId`, `parentEntityId`, `standing`, `concealed`, `realityId`, `q`, or `asOfStateSeq`. Veil DOWN and `$povEntityId` exclude unrevealed concealed entities even when filtering by `concealed`. |
| `world_graph.upsert_entity` | Create or edit a `place` (compound, building, room), `container` (safe, stash), `item`, `person`, `collective`, or `vehicle`. People carry binary `gender: "male" | "female"` (default `"male"`, omitted and rejected on non-`person`). Optional fields include `concealed`, `eraAliases`, `realityId`, and `expectedHeadSeq`. |
| `world_graph.upsert_portal` | Connect rooms with `fromPlaceId`, `toPlaceId`, and `kind`. Optionally set `locked`, `concealed`, `acousticAttenuationDb`, and `visibleToEntityIds`. |
| `world_graph.upsert_relation` | Create or update ownership, custody, kinship, membership, or `holds_office_in` with `authorityGrants[]`. |
| `world_graph.retire_relation` | End a relationship while keeping its history. |
| `world_graph.update_entity` | Update an entity's canonical name, binary `gender` (`"male" | "female"`, `person` only), aliases, attributes, or standing. |
| `world_graph.transfer_entity` | Transfer a physical entity to a new parent container, place, or portal. |
| `world_graph.world_graph_query` | Traverse entity relationships from root entities with optional type filters and hop limits. |
| `world_graph.canon_check` | Check a proposed name or claim against protected unknowns. |

### 4. Cast and Minds (`cast_mind.*`)

| Tool | Use |
| --- | --- |
| `cast_mind.list_cast_roster` | Find an actor on compact pages (`limit: 50..200`). The roster omits `attributes.legacyV4` to keep large pages within payload limits. |
| `cast_mind.read_mind_dossier` | Read the permitted identity, trajectory, relationships, knowledge, and memories for `actorId`, including structured `geologicalSelf`, `competenceEnvelope`, `tier1`, and `livedElapsedMs`. |
| `cast_mind.read_waking_context_preview` | Inspect an actor's next-turn context (`< 50 ms`), optional hypothetical scene overrides (`placeId`, `presentEntityIds`, `sampleText`, `worldClockMs`, `asOfStateSeq`), zone totals, `activated`/`remembered`/`dropped`/`withheldItems`, Blueprint projectors, and membrane audit. |
| `cast_mind.preview_episode_strike` | Preview the four-bucket causal impact of striking an episode before committing (`solelySupportedBeliefs`, `multiSourceBeliefs`, `scarsAndDeskNotes`, `peerHearsayEchoes`). |
| `cast_mind.who_knows` | Trace a receipt, artifact, article slug, or claim across witnesses, beliefs, and blind spots. |
| `cast_mind.epistemic_query` | Give `factOrReceiptId` and a mode of `who_knows`, `earshot_of`, `witness_divergence`, or `rumor_path`. |
| `cast_mind.recall` | Search the character's own lived memories across all realities they inhabited on this branch with `query` and optional `entityRefs`. Blueprint records stay scoped to each reality. |
| `cast_mind.set_speaker_color` | Set `speakerColorOklch` for `actorId`. |
| `cast_mind.configure_seat` | Set `seatTier`, `ensembleGroupId`, `castLineTrusted`, `understudyMode`, `livedElapsedMs`, `geologicalSelf`, or `competenceEnvelope` under the rules below. Effort stays locked (`EffortLocked`). |
| `cast_mind.upsert_persona` | Update a character's binary `gender` (`"male" | "female"`), identity, voice, outlets, or persona while preserving NPC private-backstory boundaries. |
| `cast_mind.curate_mind` | Select a `section` to edit `tier1`, `relationships`, `beliefs`, `memories` (`strike`, `hide_secret`, `edit`), `desk` (`write`, `delete`), or `growth`/`tier3` proposals. |
| `cast_mind.upsert_desk_note` | Save `contentMd` at an authorized `docPath` on the character's private desk (`Assistant` unlocked when `veilPolicy` is open). |
| `cast_mind.merge_duplicate_actor` | Preview merging `sourceActorId` into `targetActorId` with `dryRun: true` and review `collisionNotes`. The merge commits one append-only `cast.merge` revision with one-click **Undo**. |

**Seat settings**

- Choose `principal`, `supporting`, `extra`, or `parked` for `seatTier`. Existing `ensemble_member` seats migrate to `supporting`. Both Principal and Supporting default to their own persistent static session (`character:<actorId>`). The optional `ensembleGroupId` can be `null`. Fast **Line** replies require `castLineTrusted: true` (default `false`).
- AI seats with `understudyMode` set to `mind`, `spirit`, or `free` remain editable as NPCs. Human player bindings and `human_only` seats retain player protection. Stewards can calibrate a baseline with `livedElapsedMs >= 0`. A `pov_actor` caller gets `403` for this field.
- `geologicalSelf` holds six Tier-3 prose pillars (`ideal`, `voiceFingerprint`, `coreConvictions`, `scarsAndTraumas`, `instinctiveReflexes`, `originLensIds`, sized up to `16,384` tokens / `64 KiB` independently of `standingGraph` and `pendingGrowthProposals`) plus `standingGraph` (legacy entries auto-normalize `targetEntityId` and `updatedAtStateSeq`). Use `competenceEnvelope` for `domains`, `hardLimitations`, and `backgroundLensIds`.

**Mind edits.** For `section: "tier1"`, omitting `action` alongside `slotIndex` or a new `slotId` defaults to `upsert`, or pass `patch`/`edit`/`clear`/`delete`. For `kind: "active_plan"`, supply `because` (or `reason`, rejected on blank `because` with `400 schema_invalid` and on human PCs with `403 player_agency_violation`). For `section: "relationships"`, a change updates both the actor's asymmetric `standingGraph` and their subjective beliefs about the other person.

**Merge direction matters.** A duplicate can merge into a human PC without overwriting the player's Tier-3 self. A human PC cannot merge into an NPC. The merge updates aliases, carried items, relations, minds, desks, World Book bindings, Blueprint records, and active POV. It also rewrites ownership and visibility in `rpe_diegetic_artifact` (`container_entity_id`, `sender_entity_id`, `visible_to_entity_ids`) and keeps `Math.max(target.livedElapsedMs, source.livedElapsedMs)`.

### 5. Promises and Off-Screen Horizons (`promises.*`)

| Tool | Use |
| --- | --- |
| `promises.list_promises` | Browse the Promise Ledger with keyset paging. Filter by `status`, `horizonTier`, `kind`, or `realityId`. |
| `promises.upsert_promise` / `promise_file` | Supply `kind`, `title`, `summary`, and `horizonTier` (`turn`, `short`, `medium`, or `long`). Optional fields include `dueClockMs`, `triggerConditionMd`, `offscreenSpec`, and `realityId`. |
| `promises.transition_promise` | Set `status` to `settled`, `landed_otherwise`, `superseded`, or `dropped` with an optional `resolutionNote`. |

To schedule a Stage 3 scene after reply release, use `kind: "offscreen_character_beat"` and supply `offscreenSpec` with `actorIds`, `stakesSummary`, and optional `placeId` and `maxExchanges`. The Stage Director runs the scene in the characters' persistent sessions. Follow its progress in **Stage → Live** and its outcome in **Stage → GM Desk & Triage → Promise Ledger**.

### 6. Parallel Realities and Clocks (`realities.*`)

| Tool | Use |
| --- | --- |
| `realities.list_realities` | Find the branch's realities and their clocks. |
| `realities.create_reality` | Supply `label`, `clockMs`, `clockRateRatio`, and optionally `realityId`. Use `clockRateRatio: 0` for a paused clock. |
| `realities.update_reality` | Change `label`, `clockRateRatio`, or `activeScene`. |
| `realities.advance_clock` | Supply `deltaMs` or `targetClockMs`. Use `dryRun: true` to preview the first stopping hinge. A committed advance adds actual elapsed time to `lived_elapsed_ms` only for actors present in that reality during the span. |
| `realities.upsert_cross_reality_portal` | Create or update a passage between realities. |
| `realities.transit_portal` | Move `actorIds[]` through `portalId`. Each actor keeps their Mind, session, and memories across realities. Clocks, inventories, and ledgers stay local to each reality. |

### 7. Standalone and Concealed Diegetic Artifacts (`artifacts.*`)

| Tool | Use |
| --- | --- |
| `artifacts.list_artifacts` | Browse keyset pages. Veil DOWN and `$povEntityId` exclude concealed artifacts until revealed to the viewer. |
| `artifacts.upsert_artifact` | Create or edit a standalone exhibit with `archetype`, `title`, `medium`, and `payload`. Optionally set `placeId`, `containerEntityId`, `visibleToEntityIds`, and `concealed`. |
| `artifacts.reveal_artifact` | Supply `artifactId` and `witnessEntityIds[]` to record who saw it. Include `concealed: false` to clear concealment. |

### 8. Guidance (`guidance.*`, Markdown + Canonical YAML, effort-locked)

| Tool | Use |
| --- | --- |
| `guidance.list_overrides` | Search Markdown and canonical YAML overrides (`RPE-global.yml`, `.agents/<role>/{skills,tools,prompts,rules,agent,config}.yml`, `.tools/*.yml`) across `branch`, `world`, or `user_global` (`global`) layers and inspect composition modes. |
| `guidance.read_effective_guidance` | Read a Markdown or canonical YAML `path` (including `.agents/<role>/config.yml`). Compare versions by reading `layer: "shipped"` and `layer: "effective"`, or add `includeLayers: true`. Pass `nextOffset` as `offset` until complete. |
| `guidance.upsert_supplement` | Save Markdown (`> 64 KiB` supported) or canonical YAML at branch, world, or global scope with `layer`, `path`, `content`, `mode` (`append` or `replace`), and optional `expectedRevision`. Non-effort YAML edits that keep effective and layer effort settings identical succeed; any change to `thinkingLevel` / `effort` / `reasoningEffort` fails with `403 effort_locked`. |
| `guidance.delete_override` | Remove a Markdown or canonical YAML override (such as legacy `user_global` `.agents/<role>/skills.yml` overrides) to inherit the next layer down to the shipped base. **Undo** restores the override. Removing an override that changes or holds a different `thinkingLevel` / `effort` / `reasoningEffort` returns `403 effort_locked`. |
| `guidance.list_quarantined` | Inspect guidance archived during an upgrade across global, world, and branch layers. Pass `includeContent: true` to read archived and shipped text. |
| `guidance.restore_quarantined` | Restore a quarantined artifact across global, world, or branch scope by `artifactId` with an explicit `append` or `replace` mode (preserving original layer on Undo). |
| `guidance.list_workflows` | Find available workflows and their requirements. |

### 9. Simulation, Preview, and Readiness (`Simulation & Readiness Previews`)

All six simulation, preview, and pre-flight tools are read-only, make zero LLM calls, commit zero bytes, and obey each seat's `SEAT_EPISTEMIC_MATRIX` ceiling (never exposed to internal `diegetic_cast` seats):

| Tool | Use |
| --- | --- |
| `turns.preview_time_skip` | Run a rolled-back `O(crossed_periods)` stopping-hinge scan (`POST /turns/skip-preview`) for `deltaMs` or `targetClockMs` and optional `realityId`. |
| `cast_mind.read_waking_context_preview` | Preview a character's `< 50 ms` waking context with optional hypothetical `placeId`, `presentEntityIds`, `sampleText`, `worldClockMs`, and `asOfStateSeq`, returning `activated`, `remembered`, `dropped`, `withheldItems`, Blueprint projectors, and `membraneAudit`. |
| `company.preview_seat_context` | Zero-LLM context preview for `Author`, `GM`, `Co-GM`, `Stage Director`, `Narrator`, `Keeper`, or `Clerk` enforcing that seat's exact epistemic ceiling (`Co-GM` excludes Layer-3 minds), returning effective guidance files, activated/dropped/withheld canon, active retcon fences, horizon notes, and digest-vs-tail breakdown. |
| `world_graph.preview_sensory_reach` | Simulate who hears or sees speech/actions in `placeId` (`whisper`, `normal_speech`, `shout`, `silent_action`), honoring bare-promised room co-location fallback (`clear` to co-located occupants; whispers clamped to `knotParticipantIds`) alongside `>= 38 dB` floorplan portal attenuation. |
| `artifacts.preview_delivery` | Simulate diegetic artifact witness classification (`firsthand_recipient`, `co_present_visual`, `unaware`) under `Veil DOWN` concealment rules and project mounted `artifactArchetypeBindings` sync targets. |
| `cast_mind.preview_episode_strike` | Inspect the four-bucket causal impact of striking a character episode before committing. |
| `turns.preflight_turn` | Deterministic zero-LLM turn readiness check returning `ready`, `blockers`, `warnings`, `resolvedWorkflow`, `activePlaceId`, `realityId`, per-seat connection/model/read-only `thinkingLevel` bindings, `sceneParticipants` (with binary `gender`, `castLineTrusted`, `portrayalEligibility`, `wakingContextMs`, `membraneClean`), `duePromises`, and `activeLocks`. |

### 10. Chronicle and Turns (`chronicle.*` & `turns.*`)

| Tool | Use |
| --- | --- |
| `chronicle.read_window` | Page the active story before or after a turn. |
| `chronicle.chronicle_search` | Search this branch with `query` and permitted layers, speakers, entities, or time bounds. |
| `chronicle.chronicle_span` | Read an inclusive `fromTurnSeq` to `toTurnSeq` span of up to 100 turns, optionally including receipts and diffs. |
| `turns.read_live_turn` | Follow the pinned Author and active seats. Use `nextAfterEventSeq` as `afterEventSeq` for subsequent reasoning and tool deltas. |
| `turns.steer_live_turn` | Address a seat, window, or run default with `opId`, `target`, `text`, `delivery`, `idlePolicy`, and `observedEventSeq`. |
| `turns.hand_back_live_turn` | Request hand-back after the current beat of the reviewed turn. |
| `turns.send_turn` | Supply the observed `expectedHeadSeq` and input, channels, or attachments. |
| `turns.list_rehearsals` | Page the rehearsal branches forked from this story. |
| `turns.read_turn_forensics` | Inspect timing, token, and cache totals for `turnSeq` and page recorded engine friction. |

**Preserve steward edits on turn delete or Replay Afresh.** When out-of-turn steward or Studio edits exist after Turn `N` (`hasPostTurnStewardEdits: true` on Showrunner Chronicle items and `POST /turns/:turnSeq/swipe/preflight`), `DELETE /turns/:turnSeq` and `POST /turns/:turnSeq/swipe` (`mode: "afresh"`) default to `preserveStewardEdits: true`. They excise Turn `N`'s prose, memories, turn-authored artifacts, clock accrual delta, and standing RPH transcripts while keeping `headSeq` and 100% of post-turn steward edits live (with one-click **Undo**). Pass `preserveStewardEdits: false` explicitly to roll back to `pre_turn_state_seq`.

**Preview a multi-month Skip.** Studio's **Test Preview** and `turns.preview_time_skip` call `POST /turns/skip-preview` under `/api/v1/worlds/:w/branches/:b` with `deltaMs` or `targetClockMs` and optional `realityId`. The dry run shows crossed cycles and the first stopping hinge, such as a due Promise or insufficient funds. Choose **Run to First Stop**, **Advance Time** if uninterrupted, or **Cancel**. RPE settles every active cycle up to and including `throughClockMs`. Nothing posts past the stop.

**After release.** Play unlocks immediately. Veil DOWN shows only **World updating…**. In Showrunner, **Stage → Live → Character Settling** tracks Ensemble and Direct beats as each character takes in what they did and witnessed. Use **Retry** if needed. **Off-Screen Simulations** moves from **Waiting for reply release** to **Running live** to **Settled ✓**, with **Follow Live** and **Stop**. Released prose stays intact. Unrelated turns can proceed while overlapping work waits or preempts the simulation.
