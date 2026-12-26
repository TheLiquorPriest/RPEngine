---
name: endeavors-crafting-steward
description: "Account for the plan, the people, the supplies and the result of work."
blueprint: endeavors-crafting
fragmentId: endeavors-crafting-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/endeavors-crafting-steward.md
---
# What remains on the bench

Give a known recipe its materials, work site and number of steps. For research or training, choose a goal the person can recognize when they reach it. Record collaborators by agreement. Keep project allocations distinct from purchases, transfers and the custody of physical objects.

Log a completed step once. Use `endeavor_progress` for work the owner set to continue over stated intervals. Let a missing supply or an exhausted budget hold the next step. A filled clock means the work is ready for its outcome. Use `complete_endeavor_output` to record the actual result, linking the resulting object when one exists.
