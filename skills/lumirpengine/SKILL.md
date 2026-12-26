---
name: lumirpengine
description: Use RPEngine v53 through a scoped MCP grant to read or curate World Books, cast minds, world graph records, Blueprint workspaces, guidance layers, and live story turns with owner consent or steward direct writes.
---

# LumiRPEngine v53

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
| `read_only` · Read Only | HTTP 403 `seat_forbidden`. Reads still depend on the granted role. |
| `draft_only` · Draft Preview Only | A worded preview with `dryRun: true`. Nothing is saved or queued for approval. |
| `confirm_writes` · Confirm Writes | The owner reviews the named client, plain-language summary, and before/after values in **System → External Tools (MCP) → Pending External Requests**, approving individually or in batches (**Approve Selected (N)** / **Approve All on Page (N)**). |
| `allow_writes` · Allow Direct Writes | Steward roles only (`Assistant`, `Workshop Architect`, `GM`, `Co-GM`, `Author`, `Clerk`; rejected on character seats). Applies steward changes directly with full CoW receipts and **Undo**. Blueprint verbs marked `owner_confirm` still park for review unless overridden in mount policies. |

A pending request has a `requestId`. Report it as waiting. Approval checks the current grant and verifies that the target's reviewed before-state still matches (rebasing safely across disjoint changes when `expectedHeadSeq` was not pinned). Per-savepoint batch approval commits every valid request with its own receipt and **Undo** while leaving any conflicted item pending with a plain-language explanation. Use `rph_approval_status` to check decisions and receipts. Never resubmit a denied change automatically.

**Effort and player agency are immutable.** Any write targeting `.agents/*/config.yml`, `thinkingLevel`, or effort settings fails with HTTP 403 `effort_locked`, including previews, nested arguments, and grants with `allow_writes`. Merging a player character into a non-player character or overwriting human-PC Tier-3 growth fails with HTTP 403 `player_agency_violation`.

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
| `wiki.upsert_article` | Create with `slug`, `title`, and `markdownTemplate`, or update selected fields of an existing article. |
| `wiki.delete_article` | Delete an article by `slug`. |
| `wiki.toggle_article` | Set `enabled` for a slug. Disabling makes the article reference-only. Select a presence policy when enabling it. |
| `wiki.batch_triage_articles` | Update `1..100` slugs in one CoW revision (`collectionId`, `epistemicTier`, `tier2Subfacet`, `tier3Scope`, `presencePolicy`, `boundEntityIds`, `needsPublicReview`, `retireLegacyTriggers`). Fails closed if unretired legacy trigger directives remain. |
| `wiki.preview_bind_wizard` | Preview entity bindings and trigger retirements for legacy World Book entries. |
| `wiki.apply_bind_wizard` | Apply reviewed Bind Wizard entity bindings and optional legacy trigger retirement. |
| `wiki.retire_legacy_triggers` | Retire legacy trigger facets on a named article slug. |
| `wiki.simulate_activation` | Supply `sampleText` and optional prior turns, place, or present entities to preview activation. |
| `wiki.propose_canon` | Supply a slug or entity and `expectedCanonRev` for separate canon review. |
| `wiki.manage_retcon_fence` | Set or retract the continuity fence for an objective article. |

### 2. Blueprints, Atlas, Caseboard and Economy (`blueprints.*` & `bp.*`)

| Tool | Use |
| --- | --- |
| `blueprints.list_catalog` | Inspect mounted and available first-party Blueprint packs, current vs. latest versions, and `upgradeAvailable` status. |
| `blueprints.configure_mount` | Mount a built-in Blueprint pack or update its granularity, enabled flag, paused hooks/verbs, or approval policies. |
| `blueprints.upgrade_first_party_mounts` | Upgrade eligible mounted first-party Blueprints (`2.0.0 -> 2.1.x`, etc.) in topological dependency order and refresh tool discovery. |
| `blueprints.list_workspaces` | Inspect mounted workspace panels and available views. |
| `blueprints.read_pov_quick_dock` | Read the current point-of-view summary and relevant workspace badges. |
| `blueprints.query_records` | Select `blueprintId`, `tableId`, and a lens (`$povEntityId` or `gm_steward`). |
| `blueprints.invoke_verb` | Supply `blueprintId`, `verb`, and `args` for a discovered verb. Observe the pack's approval policy as well as grant consent. |
| `bp.<packId>.<verbId>` | Each enabled, unpaused verb available to the seat also accepts its own arguments directly (including `bp.economy-core.update_account` for steward account edits/freeze/zero-balance close and `bp.economy-modern-banking.retire_payroll_profile`, which retires payroll profiles and stops their linked scheduled payment by default unless `retireLinkedRecurringFlow: false` is passed). |
| `blueprints.list_atlas_layers` | Find mounted map layers, geometry fields, and fog policies. |
| `blueprints.upsert_map_pin` | Place or move an `entityId` with a world `pose` in the selected reality. |
| `blueprints.pin_to_caseboard` | Pin a chronicle beat, diegetic artifact, article, entity, or manual note with its source and title. |

### 3. Guidance (`guidance.*`, effort-locked)

| Tool | Use |
| --- | --- |
| `guidance.list_overrides` | Search overrides across `branch`, `world`, or `user_global` (`global`) layers and inspect composition modes. |
| `guidance.read_effective_guidance` | Read a resolved `path`. Continue at `nextOffset` using `offset` until complete. |
| `guidance.upsert_supplement` | Save Markdown (`> 64 KiB` supported) at `branch`, `world`, or `user_global` (`global`) layer with `path`, `content`, `mode` (`append` or `replace`), and optional `expectedRevision`. Large diffs summarize via bounded unified-diff hunks. |
| `guidance.list_quarantined` | Inspect guidance archived during an upgrade across global, world, and branch layers; pass `includeContent: true` to read archived and shipped text. |
| `guidance.restore_quarantined` | Restore a quarantined artifact across global, world, or branch scope by `artifactId` with an explicit `append` or `replace` mode (preserving original layer on Undo). |
| `guidance.list_workflows` | Find available workflows and their requirements. |

### 4. Cast, minds and world graph (`cast_mind.*` & `world_graph.*`)

| Tool | Use |
| --- | --- |
| `cast_mind.list_cast_roster` | Find the right character before selecting an actor. |
| `cast_mind.read_mind_dossier` | Read the allowed identity, trajectory, relationships, knowledge, and memories for `actorId`. |
| `cast_mind.read_waking_context_preview` | Inspect that actor's next-turn context, zone totals, and membrane audit. |
| `cast_mind.who_knows` | Trace a receipt, artifact, article slug, or claim across witnesses, beliefs, and blind spots. |
| `cast_mind.epistemic_query` | Give `factOrReceiptId` and a mode of `who_knows`, `earshot_of`, `witness_divergence`, or `rumor_path`. |
| `cast_mind.recall` | Search the authenticated character's own memory with `query` and optional `entityRefs`. |
| `cast_mind.set_speaker_color` | Set `speakerColorOklch` for `actorId`. |
| `cast_mind.configure_seat` | Update a character's seat tier, understudy mode, or seat settings (effort/config fields are locked). |
| `cast_mind.upsert_persona` | Update a character's identity, voice, outlets, or persona while preserving NPC private-backstory boundaries. |
| `cast_mind.curate_mind` | Curate a character's `tier1` working slots, `beliefs`, `memories` (`strike`, `hide_secret`, `edit`), `desk` (`write`, `delete`), or `growth`/`tier3` proposals. |
| `cast_mind.upsert_desk_note` | Save `contentMd` at an authorized `docPath` on the character's private desk (`Assistant` unlocked when `veilPolicy` is open). |
| `cast_mind.merge_duplicate_actor` | Preview (`dryRun: true`) or atomically merge a duplicate character into a target character in one append-only CoW revision (`op_kind = "cast.merge"`, 1-click Undo, refusing human-PC-into-NPC merge) across entities/aliases, carried items/relations, minds/desk, World Book bindings, mounted Blueprint records, and active POV. |
| `world_graph.world_graph_query` | Traverse entity relationships from root entities with optional type filters and hop limits. |
| `world_graph.canon_check` | Check a proposed name or claim against protected unknowns. |
| `world_graph.update_entity` | Update a kernel entity's canonical name, aliases, attributes, or standing. |
| `world_graph.transfer_entity` | Transfer a physical entity to a new parent container, place, or portal. |

### 5. Chronicle and turns (`chronicle.*` & `turns.*`)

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
