---
description: Reminds the keeper, as a stretch of its work ends, when a principal on stage this turn holds perceptions the session that plays it has not taken in, with how many and how large they are and which session plays each. The header says whose count; change it and the reminder follows. A reminder of the perceptions rule.
title: Memory work owed for someone who was on stage
agents: [keeper]
needs: perceptions
fact: stage.untaken(principal) > 0
at: run-end
repeat: once per turn
---
These characters were on stage this turn and hold perceptions the session that plays them has not taken in: {{stage.untaken.names}}.
{{#stage.untaken.held}}
- {{name}} ({{casting}}, played by {{session}}): {{perceptions}} waiting{{#tokens}}, about {{tokens}} tokens{{/tokens}}, the oldest {{#turns}}from {{turns}} turn(s) ago, at message {{since}}{{/turns}}{{^turns}}of this turn{{/turns}}.
{{/stage.untaken.held}}
Where this turn's reply has gone out, this is for the principals listed. For one who acted this turn, say to the session its line names to take in what it perceived, with `for: take-in`, and do not wait for it; where a great deal waits, start it as a job of that session instead (`job_start` with `agent: character`, `plays` naming it and `for: take-in`), which is given the batches and hands them to instances of itself, so that the next turn is not held for it. What a job writes counts from the next turn: one started is enough. For one who was only present, they wait for the scene's end or for when it next acts. A supporting character listed is not for now: what it perceived waits for the scene's end, and goes then to its group's session, never to a session of its own. See the perceptions rule, "How they reach the character".

When you have seen to it, end again with your line to the Author, whole: what you say last is what it reads.
