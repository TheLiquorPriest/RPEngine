---
description: Tells the Author, at a turn's start, when growth a character's own reflection proposed has waited for its decision for as many turns as the header says (one, as shipped), naming who and what. A proposal decided, accepted or struck, is no longer named. The header says how many turns; change it and the reminder follows. A reminder of what the workflow `growth` asks of proposed growth.
title: Proposed growth waiting for a decision
agents: [author]
needs: workflows/growth
fact: cast.growth.waiting >= 1
at: turn-start
repeat: once per turn
---
Growth these characters' own reflections proposed waits for your decision: {{cast.growth.waiting.names}}.
{{#cast.growth.waiting.proposed}}
- {{who}} ({{casting}}), {{id}}: "{{text}}"{{#cause}}, from {{cause}}{{/cause}}; proposed at message {{since}}, {{turns}} turn(s) ago.
{{/cast.growth.waiting.proposed}}
Decide each, and say your decisions to the keeper, each by its `id` and with the reason: the keeper records them, and an accepted proposal is growth from then on. See the workflow `growth`, "A character's reflection proposed growth".
