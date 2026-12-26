---
name: lumirpengine
description: Use RPEngine v53 through a scoped MCP grant to read or edit World Books, use Blueprint workspaces, review guidance, inspect cast minds, and follow or direct a story turn with owner consent.
---

# LumiRPEngine v53

## Connect one client to one story

In **System ⚙ → External Tools (MCP) → Pair a client**, select the story, branch, role and write policy. Give each client a distinct name. In **Connect Your Client**, choose **Test / Verify Grant**. Studio performs an MCP handshake and counts the tools on every page. A successful result reads **Connected · N tools**.

Use **Copy Client Config** for the transport your client supports. **Copy Config** copies working JSON with the secret even while the preview is masked. **Reveal token** is optional. Save the copied configuration only in the client's private configuration store. Never paste the token into a conversation, command line, log, issue or tracked file. Leaving this step clears the one-time token. Revoke a lost or exposed grant and pair again.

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

Run Bun from the installation folder containing `dist/lumirpengine.js`, or use the absolute path to that file. The bridge forwards MCP to the same story server. Use the origin alone for `RPE_URL`.

```json
{
  "mcpServers": {
    "rpengine": {
      "command": "bun",
      "args": ["dist/lumirpengine.js", "mcp"],
      "env": { "RPE_URL": "<origin>", "RPE_TOKEN": "<token>" }
    }
  }
}
```

## Discover access and handle consent

1. Initialize the connection and send `notifications/initialized`. A direct HTTP client retains the negotiated `MCP-Protocol-Version` and `Mcp-Session-Id` for subsequent requests, including `DELETE /mcp` when closing.
2. Read `rph_bootstrap` for the story, branch, seat, write policy and mounted Blueprints. Use `rph_resume` for the current head and active reality. Never substitute a different story or character. Follow `tools/list` using `nextCursor` until it ends. Refresh discovery on `notifications/tools/list_changed`.
3. Use `rph_discover` with a query, then `rph_describe` with the exact action name for its live input schema. Call a listed tool directly or use `rph_call` with `action` and `arguments`. The same protection applies to both. Read mounted resources with `rph_read` and role guidance with `rph_guidance`.
4. Read the affected record first. When the schema supports it, pass the observed `expectedHeadSeq` and `realityId`. Keep `asOfStateSeq` fixed across pages where available. Use the returned cursor without editing it. On a revision conflict, reread the target and review the differences before proposing a change again.

| Grant writePolicy | Effect of a write |
| --- | --- |
| `read_only` · Read Only | HTTP 403 `seat_forbidden`. Reads still depend on the granted role. |
| `draft_only` · Draft Preview Only | A worded preview with `dryRun: true`. Nothing is saved or queued for approval. |
| `confirm_writes` · Confirm Writes | The owner reviews the named client, summary and before/after values in **System → External Tools (MCP) → Pending External Requests**. |

A pending request has a `requestId`. Report it as waiting. The owner can approve or deny it. Approval checks the current grant and the reviewed revision before applying the change. Use `rph_approval_status` to find the decision and receipt. After a connection interruption, check the request before attempting another write. Never resubmit a denied change automatically.

Studio shows a worded change receipt and **Undo** for reversible changes. Undo can fail if another change has moved the head. Refresh the affected record before deciding how to proceed. A submitted turn can start work immediately. A delivered steer or completed hand-back cannot be withdrawn by undoing a record.

**Effort is immutable.** Any write targeting `.agents/*/config.yml`, `thinkingLevel` or effort settings fails with HTTP 403 `effort_locked`, including previews and nested arguments. Never put an effort change in a supplement, archived artifact or Blueprint invocation.

## Five domain catalogs

The grant's seat and mounted packs determine which entries appear. A missing tool is unavailable for this seat. Follow the live schema for optional filters, paging fields and required identifiers.

### 1. World Books and articles

| Tool | Use |
| --- | --- |
| `wiki.list_collections` | Search books with `q`. Read active or archived status, entry counts, review counts and active Zone 2 token totals. |
| `wiki.toggle_collection` | Set `enabled` for one `collectionId`. Archiving retains its articles. |
| `wiki.bulk_triage_collection` | Select a collection and an action from `enable_book`, `archive_book`, `clear_review_queue`, `bulk_set_tier` with `tier`, or `bulk_set_presence_policy` with `presencePolicy`. Review the whole book before applying a bulk change. |
| `wiki.list_articles` | Browse by collection, tier, review state, lens or search text. |
| `wiki.read_article` | Read a `slug` through an authorized lens, optionally comparing an earlier turn. |
| `wiki.upsert_article` | Create with `slug`, `title` and `markdownTemplate`, or update selected fields of an existing article. |
| `wiki.toggle_article` | Set `enabled` for a slug. Disabling makes the article reference-only. Select a presence policy when enabling it. |
| `wiki.simulate_activation` | Supply `sampleText` and optional prior turns, place or present entities to preview activation. |
| `wiki.propose_canon` | Supply a slug or entity and `expectedCanonRev`. Approval creates a proposal for separate canon review. |
| `wiki.manage_retcon_fence` | Use `action` of `set` with a fence describing the superseded claim, canonical truth, effective turn, visibility and entity references, or `retract` on the named slug. |

### 2. Blueprints, Atlas and Caseboard

| Tool | Use |
| --- | --- |
| `blueprints.list_workspaces` | Inspect mounted workspace panels and available views. |
| `blueprints.read_pov_quick_dock` | Read the current point-of-view summary and relevant workspace badges. |
| `blueprints.query_records` | Select `blueprintId`, `tableId` and a lens. `$povEntityId` binds to the active viewpoint, including in filters. `gm_steward` requires steward access. |
| `blueprints.invoke_verb` | Supply `blueprintId`, `verb` and `args` for a discovered verb. Observe the pack's approval policy as well as grant consent. |
| `bp.<packId>.<verbId>` | Each enabled, unpaused verb available to the seat also accepts its own arguments directly. Inspect its description and schema after a pack update. |
| `blueprints.list_atlas_layers` | Find mounted map layers, geometry fields and fog policies. |
| `blueprints.upsert_map_pin` | Place or move an `entityId` with a world `pose` in the selected reality. |
| `blueprints.pin_to_caseboard` | Pin a chronicle beat, diegetic artifact, article, entity or manual note with its source and title. |

### 3. Guidance

| Tool | Use |
| --- | --- |
| `guidance.list_overrides` | Search the branch's overrides and inspect composition modes. |
| `guidance.read_effective_guidance` | Read a resolved `path`. Continue at `nextOffset` using `offset` until complete. |
| `guidance.upsert_supplement` | Save branch Markdown with `path`, `content`, `mode` and optional `expectedRevision`. Use `append` for the supplement alone or `replace` for the complete override. |
| `guidance.list_quarantined` | Inspect guidance archived during an upgrade. |
| `guidance.restore_quarantined` | Review the artifact, then choose its `artifactId` and explicit `append` or `replace` mode. |
| `guidance.list_workflows` | Find available workflows and their requirements. |

### 4. Cast and minds

| Tool | Use |
| --- | --- |
| `cast_mind.list_cast_roster` | Find the right character before selecting an actor. |
| `cast_mind.read_mind_dossier` | Read the allowed identity, trajectory, relationships, knowledge and memories for `actorId`. |
| `cast_mind.read_waking_context_preview` | Inspect that actor's next-turn context, zone totals and membrane audit. |
| `cast_mind.who_knows` | Trace a receipt, artifact, article slug or claim across witnesses, beliefs and blind spots. |
| `cast_mind.epistemic_query` | Give `factOrReceiptId` and a mode of `who_knows`, `earshot_of`, `witness_divergence` or `rumor_path`. |
| `cast_mind.recall` | Search the authenticated character's own memory with `query` and optional `entityRefs`. The caller cannot select another mind. |
| `cast_mind.set_speaker_color` | Set `speakerColorOklch` for `actorId`. |
| `cast_mind.upsert_desk_note` | Save `contentMd` at an authorized `docPath` for the actor. Keep private notes within their audience. |

### 5. Chronicle and turns

| Tool | Use |
| --- | --- |
| `chronicle.read_window` | Page the active story before or after a turn. |
| `chronicle.chronicle_search` | Search this branch with `query` and permitted layers, speakers, entities or time bounds. |
| `chronicle.chronicle_span` | Read an inclusive `fromTurnSeq` to `toTurnSeq` span of up to 100 turns, optionally including receipts and diffs. |
| `turns.read_live_turn` | Follow the pinned Author and active seats. Use `nextAfterEventSeq` as `afterEventSeq` for subsequent reasoning and tool deltas. Check `gapDetected` before treating a stream as continuous. |
| `turns.steer_live_turn` | Address a seat, window or run default with `opId`, `target`, `text`, `delivery`, `idlePolicy` and `observedEventSeq`. |
| `turns.hand_back_live_turn` | Request hand-back after the current beat of the reviewed turn. |
| `turns.send_turn` | Supply the observed `expectedHeadSeq` and input, channels or attachments. Follow the accepted turn in Live. |
| `turns.list_rehearsals` | Page the rehearsal branches forked from this story. |
| `turns.read_turn_forensics` | Inspect timing, token and cache totals for `turnSeq` and page the recorded engine friction. |
