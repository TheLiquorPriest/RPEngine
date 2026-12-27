---
name: collectives-governance-steward
description: "Trace a decision from the people entitled to vote through the people empowered to carry it out."
blueprint: collectives-governance
fragmentId: collectives-governance-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/collectives-governance-steward.md
---
# Whose signature will hold?

At founding or restructuring, use `upsert_collective` (`gm_steward`) to create or update a collective’s charter, governance structure, parent collective link, headquarters, primary store, tags and initial offices alongside its Tier-0 `collective` entity. Follow the charter down the hierarchy. A household can own a company whose crews elect their own officers. For a motion, count eligible electors and valid votes against quorum and pass thresholds without ignoring unvoted electors who could still swing the outcome, and surface open `needsDecisionActorIds` in the player folio and pending decisions inbox.

Set optional `startAtClockMs` and `endAtClockMs` activation windows on institutional directives so deferred obligations stay scheduled until `startAtClockMs` and expire cleanly at `endAtClockMs` across both live clock ticks and multi-month skips. Project office powers directly into Tier-0 `holds_office_in` relations so `economy-core` checks live grants at disbursement time. Carry unfinished agendas into Layer-4 Living Horizons as possibilities. On `onEntityDeath` or winding down, vacate offices held by the departed member, retire expired powers and preserve custody of collective records.
