---
description: Tells the keeper, as a stretch of its work starts, when a principal has held perceptions its own session has not taken in for as many turns as the header says (everyone who lived a turn was owed them right after its reply, so a turn later they are late), with how many and how large they are. Those of a scene that has closed are memory-scene-end's. The header says whose count and how many turns; change it and the reminder follows. A reminder of the perceptions rule.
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
They were owed right after the reply of the turn that held them, so they are late. Where this turn's reply has not yet gone out, leave this for your post-reply `for: owed` pass so pre-reply play is not held. Otherwise start each take-in now as a job of the session its line names (`job_start` with `agent: character`, `plays` naming it and `for: take-in`), so that no turn is held for it; where a great deal waits, the job is given the batches and hands them to instances of itself. If one has slept, or lived a long stretch, since they last dreamed, the same words ask them to dream after: one piece of a session's work at a time, never two at once. The members of a group go to their group's session, and to no other. See the perceptions rule, "How they reach the person".
