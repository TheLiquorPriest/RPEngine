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

At founding, follow the charter down the hierarchy. A household can own a company whose crews elect their own officers. Record each collective’s charter, offices, delegations, headquarters and primary store with terms and limits. For a motion, count eligible electors and valid votes against quorum and pass thresholds without ignoring unvoted electors who could still swing the outcome, and surface open `needsDecisionActorIds` in the player folio and pending decisions inbox.

Project office powers directly into Tier-0 `holds_office_in` relations so `economy-core` checks live grants at disbursement time. Carry unfinished agendas into Layer-4 Living Horizons as possibilities. On `onEntityDeath` or winding down, vacate offices held by the departed member, retire expired powers and preserve custody of collective records.
