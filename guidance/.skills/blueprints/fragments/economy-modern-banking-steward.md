---
name: economy-modern-banking-steward
description: "Track physical cards, digital autopay, credit lines and payroll without inventing a second balance."
blueprint: economy-modern-banking
fragmentId: economy-modern-banking-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/economy-modern-banking-steward.md
---
# Plastic is a key, not a vault

Every card points back to an `economy-core` account. Distinguish `card_present` from `card_not_present` and `account_transfer`: a physical `card_present` spend requires physical custody of the linked `itemEntityId` and lets any bearer holding an active card spend up to its daily and per-spend limits until the card is marked `frozen`, `lost`, `replaced` or `cancelled`. A `card_not_present` charge checks holder or authorized-user standing without demanding physical custody, so autopay continues cleanly when a card is replaced or reported missing.

Record `replacesCardId` on every reissued card. Track `bankingFacility` overdraft links, APY, penalty APR, statement and due days, minimum payment ratios and secured collateral alongside `payrollProfile` pay basis, withholding, employer match and readable status labels. Retire ended employment with `retire_payroll_profile` so retired profiles stop posting on live paydays and multi-month skips while preserving historical records. On `onEntityDeath`, freeze personal cards and revoke their authorized users while flagging open credit lines for estate review.
