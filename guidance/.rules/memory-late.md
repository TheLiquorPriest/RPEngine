---
description: Tells the keeper, as a stretch of its work starts, when a principal has held perceptions its own session has not taken in for as many turns as the header says (one who acted was owed them right after the reply, so a turn later they are late), with how many and how large they are. Those of a scene that has closed are memory-scene-end's. The header says whose count and how many turns; change it and the reminder follows. A reminder of the perceptions rule.
title: Memory work late for a character
agents: [keeper]
needs: perceptions
fact: path.untaken.turns(principal) >= 1
at: run-start
repeat: once per turn
---
These characters hold perceptions of earlier turns the session that plays them has not taken in, the oldest from {{path.untaken.turns}} turn(s) ago: {{path.untaken.turns.names}}.
{{#path.untaken.held}}
- {{name}} ({{casting}}, played by {{session}}): {{perceptions}} waiting{{#tokens}}, about {{tokens}} tokens{{/tokens}}, the oldest of message {{since}}, {{turns}} turn(s) ago.
{{/path.untaken.held}}
This is for the principals listed. For one who acted in those turns, they are late: start its take-in now as a job of the session its line names (`job_start` with `agent: character`, `plays` naming it and `for: take-in`), so that no turn is held for it; where a great deal waits, the job is given the batches and hands them to instances of itself. If it has slept, or lived a long stretch, since it last dreamt, the same words ask it to dream after: one stretch of its session's work, never two at once. For one who was only present, they wait for the scene's end or for when it next acts; if it acts first, its session is given the newest of them at the start of that stretch. A supporting character listed is not for now: what it perceived waits for the scene's end, and goes then to its group's session, never to a session of its own. See the perceptions rule, "How they reach the character".
