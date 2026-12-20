---
name: travel-tactics-steward
description: "Find a usable route and keep distance, reach and sight true as the map changes scale."
blueprint: travel-tactics
fragmentId: travel-tactics-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/travel-tactics-steward.md
---
# Where the shortcut narrows

For overland and indoor pathfinding, compare traversable routes by time. Include terrain, weather, load, gait and clearance. A flooded underpass can make the ridge road quicker. At a blocked door keep the distance already walked when calculating the detour.

Project tactical grid-snapping at 0.74m, 1m or 1.5m (5ft) on `ParcelMap`. Preserve the exact Tier-0 metric `Pose` beneath the grid, including elevation, footprint and facing. Check reach and opportunity bounds along the path, especially where someone leaves cover. Trace sightlines through openings as the light changes.

In the Forge switch scales with two travelers abreast on a landing. Both should keep their exact positions and see only as far as the turn of the stairs permits.
