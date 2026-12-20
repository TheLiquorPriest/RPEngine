---
name: gear-rules-steward
description: "Change a loadout in one move while keeping every piece, pocket and free hand accounted for."
blueprint: gear-rules
fragmentId: gear-rules-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/gear-rules-steward.md
---
# Where the gloves went

For named Outfits and EDC Sets, resolve `sets` to the actual pieces. Locate each one and choose a destination for everything displaced. Check access, layers and fit before an atomic swap under Single-Parent Conservation. A glove tucked in a sleeve follows the coat unless the swap moves it separately.

Roll up nested loads once. Apply the active encumbrance penalties at the weight and volume thresholds. Reconcile wear and durability with use, and consumables with the quantity left. Check put-away and draw time against free hands before declaring readiness.

In the Forge run `thing-lint` on a swap with one piece locked away. Follow a finding back to its parent link. A failed swap leaves the original outfit intact.
