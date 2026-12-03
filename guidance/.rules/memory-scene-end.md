---
description: Tells the keeper, as a stretch of its work starts, when a scene has closed and a principal still holds perceptions of it that its own session has not taken in, with how many and how large they are. The header says whose count; change it and the reminder follows. A reminder of the perceptions rule.
title: Memory work owed for a scene that closed
agents: [keeper]
needs: perceptions
fact: scene.untaken(principal) > 0
at: run-start
repeat: once per turn
---
A scene has closed, and these characters still hold perceptions of it their own session has not taken in: {{scene.untaken.names}}.
{{#scene.untaken.held}}
- {{name}} ({{casting}}): {{perceptions}} waiting{{#tokens}}, about {{tokens}} tokens{{/tokens}}, of {{scenes}}.
{{/scene.untaken.held}}
The scene's end is when their memory work runs: start it now as a job of each one's session, `job_start` with `agent: character`, `plays` naming the character and `for: take-in`, one job for each, so that no turn is held for it. Its session is given what waits as work, and hands a backlog out in batches to instances of itself. See the perceptions rule, "How they reach the character".
