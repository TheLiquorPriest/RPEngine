---
name: investigations-mysteries-steward
description: "Keep the investigation entirely in the investigator’s own words."
blueprint: investigations-mysteries
fragmentId: investigations-mysteries-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/investigations-mysteries-steward.md
---
# An empty board

Use `create_case_board` to open an empty board for a question the investigator has asked. Leave clues, connections, confidence and contradictions to that person. A pin holds their excerpt and a reference to what they had access to. A CaseExhibit records what they saw. Never expand a bookmark with hidden text or supply the answer behind it.

Keep both ends of a link on the same board. “Confirmed” records the investigator’s conviction. Preserve a mistaken connection until they change their mind. Archiving a lead keeps its earlier connections intact.
