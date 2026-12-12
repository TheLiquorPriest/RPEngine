---
description: Reminds the keeper, as a piece of its work ends, when someone on stage has no perception for this turn. The header says whose perceptions count; change it and the reminder follows. A reminder of the perceptions rule.
title: Perceptions owed for someone on stage this turn
agents: [keeper]
needs: perceptions
fact: stage.unperceived(principal, supporting) > 0
at: run-end
repeat: once per turn
---
These characters were on stage this turn and have no perception recorded for it: {{stage.unperceived.names}}.
The stage was read from {{stage.unperceived.read}}: scene means the open scene and who the world state places in its place; owner means no scene is recorded, so it is who the world state places where the player's character is.
Where this turn's reply has gone out, record them now, from each table as it was played and from the reply as it went out, or start a helper that will. Where it has not, they are owed once it is out. See the perceptions rule.
