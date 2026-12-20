---
name: d20-steward
description: "Resolve an uncertain attempt once and keep the reasons for the result with the roll."
blueprint: d20
fragmentId: d20-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/d20-steward.md
---
# A steady hand on a rolling deck

Name the approach and the stakes. Use the active class and system procedures to choose the skill check or saving throw. For a DC trial set the difficulty from the task. Read ability scores, skills, equipment and current conditions. Trace typed modifiers to their sources and resolve stacking, advantage and disadvantage once. A wet deck already counted against footing earns no second penalty.

Feed supported training into `CompetenceEnvelope` domains with its tier, basis and source. In the Forge compare odds previews before and after a condition expires. A preview settles nothing.

Let the owning verb make one seeded `xoshiro128**` draw sequence. Keep its immutable `TrialCard` receipt with the target, contributions and result. Recover that receipt if the answer goes missing.
