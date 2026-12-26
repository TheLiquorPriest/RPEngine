---
name: properties-strongholds-steward
description: "Keep tenure, permission to enter, storage and maintenance distinct."
blueprint: properties-strongholds
fragmentId: properties-strongholds-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/properties-strongholds-steward.md
---
# Who has the spare key?

Use `register_property` for the deed or lease, responsible owner, location and interior. Link each stash to the actual room and container. A key can open a door without giving its bearer the right to change the locks. Check the owner or a current office covering this property before adjusting access, protection or repairs. Record a breach only when it occurs.

Set the cadence, interval and next due time with `record_upkeep_due`. Schedule `property_upkeep` for the responsible owner. Accrue missed charges in the stated currency. Reconcile a payment with its actual receipt before reducing arrears. Approval to fix the roof leaves the leak in place until the work happens.
