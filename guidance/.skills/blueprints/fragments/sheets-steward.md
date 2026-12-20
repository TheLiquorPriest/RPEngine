---
name: sheets-steward
description: "Build a sheet whose fields explain a person’s abilities and show each reader only their share."
blueprint: sheets
fragmentId: sheets-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/sheets-steward.md
---
# The diver’s log

Choose a field that fits the fact. Use a numeric field for depth, text for a qualification, a clock for progress toward renewal and a tag for a specialty. Group related traits into blocks. Give custom conditions a cause, an effect and a way to end. Trace derived formulas back to their inputs. A missing depth reading leaves the calculation open.

Feed supported skills and limitations into `CompetenceEnvelope` with their sources. Reconcile overlaps with `d20` so the same training counts once.

Bind each `ViewSpec` to the appropriate fields in `cast.dossier.tab` and `play.pov.folio`. In the Forge preview both views as the diver and as a stranger. Check that a derived value cannot betray a hidden input.
