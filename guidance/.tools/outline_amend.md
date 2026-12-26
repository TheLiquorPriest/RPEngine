---
name: outline_amend
description: "Begin, relock or cancel an incremental amendment of the locked Beat Outline."
doing: "amending the beat outline"
arguments:
  action: "Amendment transition: begin, save_relock or cancel."
  expectedRevision: "Current outline revision being amended."
  beats: "Updated beats when saving and relocking the amended outline."
  reason: "Why play or a cast objection required amending the plan."
---
Author only. A live interruption or an Editor's `outline_fracture` can make the remaining plan untenable. Name the cause and affected dependencies. A local prose repair stays with the writer and Editor.

- `begin` uses the current locked `expectedRevision` and `reason`. Respect the hold on drafting and release. Let disjoint tables continue. Leave a human amendment in its owner's hands.
- `save_relock` uses the returned draft revision as `expectedRevision` and the complete ordered `beats`. Preserve stable IDs, owner direction and released work. Recheck each affected movement's real place, threshold, people, stakes and handoff. Keep untouched parts Anchored. Redraft Superseded parts against the new lock and repeat their Editor audits.
- `cancel` uses the current draft revision and restores the prior lock without invalidation. Supply `beats` only on save.

If the revision changes, read the current state before deciding again. Never use amendment to patch a released line or to force play through a human choice.
