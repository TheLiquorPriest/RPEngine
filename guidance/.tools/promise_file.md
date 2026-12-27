---
name: promise_file
description: "File a world detail, horizon arc or off-screen character promise to settle in topological order after release."
doing: "filing a pending world detail"
arguments:
  promiseId: "Optional stable identifier for this promise."
  kind: "Promise category: inventory_currency, spatial_travel, entity_detail, clock_obligation, consequence_ruling, offscreen_character_beat or horizon_arc."
  publicTitle: "Plain-language title for the pending world detail."
  beatIndex: "Zero-based beat index this promise belongs to."
  horizonTier: "Horizon tier: turn, short, medium or long."
  dueClockMs: "Optional story clock timestamp when this promise falls due or acts as a stopping hinge."
  triggerConditionMd: "Optional prose condition describing what wakes or resolves this promise."
  offscreenSpec: "Structured specification for offscreen_character_beat ({ actorIds, placeId?, stakesSummary, maxExchanges? })."
  realityId: "Optional reality identifier scoping this promise."
  canonicalTargetId: "Canonical entity, place or target identifier for deduplication."
  reconciliationUnitKey: "Optional single-owner key for monetary or inventory postings; auto-derived from canonicalTargetId or kind and beatIndex when omitted."
  dependsOnIds: "Parent promise IDs that must settle before this promise."
  affectedWorkspaceIds: "World workspace identifiers affected during settlement."
  witnessSeatIds: "Seat identifiers witnessing this detail."
  spec: "Structured delivery payload reconciled against released prose and canon."
---
File deferred world details, multi-horizon threads and off-screen character simulations that do not block the reader's prose. Set `horizonTier` (`turn`, `short`, `medium` or `long`), plus `dueClockMs` or `triggerConditionMd` when known, and populate `offscreenSpec` (`actorIds`, optional `placeId`, `stakesSummary`, optional `maxExchanges`) whenever filing `offscreen_character_beat` for Stage-3 persistent character sessions. When `reconciliationUnitKey` is omitted, the engine auto-derives it from `canonicalTargetId` or `kind` and `beatIndex`; provide an explicit key whenever a shared ledger unit needs deterministic deduplication, and list `dependsOnIds` whenever a child item or room depends on a parent record.
