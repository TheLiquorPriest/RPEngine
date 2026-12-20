---
name: vehicles-steward
description: "Move the whole vehicle together and account for the people, cargo and running costs at each stop."
blueprint: vehicles
fragmentId: vehicles-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/vehicles-steward.md
---
# The sack under the seat

Locate the driver, crew and passengers in their actual seats. Check keys, access permissions and competence separately. Treat cabins, decks and trunks as mobile interior Place frames. Move the vehicle atomically with its occupants and cargo, preserving each interior `Pose` and every container link. A sack under a seat stays there through a change of roads.

Use the route, load and conditions to settle transit timing. Reconcile fuel use, battery drain and maintenance decay against elapsed travel. In the Forge interrupt a journey mid-leg and check the stopping point, remaining range and time already charged.

Link purchase, damage and seizure receipts to the same vehicle. Trace payment, cause, custody, title and any change of access before the next departure.
