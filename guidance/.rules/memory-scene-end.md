---
description: Tells the keeper, as a stretch of its work starts, when a scene has closed and a principal or a supporting character still holds perceptions of it that the session that plays it has not taken in, with how many and how large they are and which session plays each. The header says whose count; change it and the reminder follows. A reminder of the perceptions rule.
title: Memory work owed for a scene that closed
agents: [keeper]
needs: perceptions
fact: scene.untaken(principal, supporting) > 0
at: run-start
repeat: once per turn
---
A scene has closed, and these characters still hold perceptions of it that the session that plays them has not taken in: {{scene.untaken.names}}.
{{#scene.untaken.held}}
- {{name}} ({{casting}}, played by {{session}}): {{perceptions}} waiting{{#tokens}}, about {{tokens}} tokens{{/tokens}}, of {{scenes}}.
{{/scene.untaken.held}}
The scene's end is when their memory work runs. Where this turn's reply has not yet gone out, leave this for your post-reply `for: owed` pass. Otherwise start it now as a job of the session each line names, and of no other, so that no turn is held for it. For one played by a session of its own (`@character:`): `job_start` with `agent: character`, `plays` naming the character and `for: take-in`, one job for each. For the members of a group (`@ensemble:`): one job of their group's session for all of its members listed here, `job_start` with `agent: ensemble`, `plays` naming the group as its line gives it after `@ensemble:`, `for: take-in`, and a brief that names each member it is for; never a word or a job to a session of a member's own. A session is given what waits as work, and hands a backlog out in batches to instances of itself. See the perceptions rule, "How they reach the person".
