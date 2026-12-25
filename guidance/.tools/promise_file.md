---
name: promise_file
description: "File a world detail promise to settle in topological order after release."
doing: "filing a pending world detail"
arguments:
  promiseId: "Optional stable identifier for this promise."
  kind: "Promise category: inventory_currency, spatial_travel, entity_detail, clock_obligation or consequence_ruling."
  publicTitle: "Plain-language title for the pending world detail."
  beatIndex: "Zero-based beat index this promise belongs to."
  canonicalTargetId: "Canonical entity, place or target identifier for deduplication."
  reconciliationUnitKey: "Single-owner key required for monetary or inventory postings."
  dependsOnIds: "Parent promise IDs that must settle before this promise."
  affectedWorkspaceIds: "World workspace identifiers affected during settlement."
  witnessSeatIds: "Seat identifiers witnessing this detail."
  spec: "Structured delivery payload reconciled against released prose and canon."
---
File deferred world details that do not block the reader's prose. Always provide `reconciliationUnitKey` on monetary or inventory postings so no payment posts twice, and list `dependsOnIds` whenever a child item or room depends on a parent record.
