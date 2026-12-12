---
description: Reminds the keeper, as a piece of its work ends, when a principal on stage this turn holds perceptions the session that plays it has not taken in, with how many and how large they are and which session plays each. The header says whose count; change it and the reminder follows. A reminder of the perceptions rule.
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
Where this turn's reply has gone out, everyone who lived something in it takes it in once, from what landed. Say to each session its line names that the turn is told, with `for: take-in`, all at once, and do not wait for them. Where a great deal waits for one, start it as a job of that session instead (`job_start` with `agent: character`, `plays` naming it and `for: take-in`), which is given the batches and hands them to instances of itself, so that the next turn is not held for it. What a job writes counts from the next turn: one started is enough. The members of a group are taken in by their group's session, in one piece of its work, and never by a session of a member's own. Where the reply has not gone out, nothing is owed yet: nobody takes in before the reply. See the perceptions rule, "How they reach the person".

When you have seen to it, end again with your line to the Author, whole: what you say last is what it reads.
