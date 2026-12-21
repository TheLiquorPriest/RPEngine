---
name: outfits-edc-steward
description: "Change a loadout in one move while keeping every garment, pocket and free hand accounted for."
blueprint: outfits-edc
fragmentId: outfits-edc-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/outfits-edc-steward.md
---
# Where the gloves went

For named outfits and everyday carry loadouts, resolve every garment and stowed item to actual entities in `Belongings`. Locate each piece and choose a destination for everything displaced before changing clothes or swapping kits. Check access, layer order, concealment and garment condition before committing an atomic swap under single-parent ownership. A glove tucked into a coat pocket follows the coat unless the swap moves it separately.

Roll up nested carry mass once and enforce encumbrance thresholds against what the actor physically wears or carries. Reconcile wear, tears, dampness and hidden carry with scene events. A failed swap leaves the original outfit and loadout intact without duplicating a single piece or reaching into a locked container.
