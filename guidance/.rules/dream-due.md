---
description: Reminds the keeper, as a stretch of its work ends, when a principal has begun a sleep, or lived a stretch of story time as long as the setting cast.dreamAfterHours, since it last dreamed. The header says whose count; change it and the reminder follows. A reminder of the perceptions rule.
title: A character is due to dream
agents: [keeper]
needs: perceptions
fact: dream.due(principal) > 0
at: run-end
repeat: once per turn
---
Since they last dreamed, these characters have slept or lived a long stretch: {{dream.due.names}}.
{{#dream.due.due}}
- {{name}} ({{casting}}): {{#slept}}a sleep has begun{{/slept}}{{^slept}}{{hours}} story hours have passed{{/slept}} since {{#dreamt}}its last dream, at message {{dreamt}}{{/dreamt}}{{^dreamt}}it first perceived anything; it has never dreamed{{/dreamt}}.
{{/dream.due.due}}
Where this turn's reply has not yet gone out, leave this for your post-reply `for: owed` pass and do not start it now. Otherwise wake its session to dream: say to it (`@character:` and its name) that it sleeps, or how much time has passed, and do not wait for it; `job_start` with `agent: character`, `plays` naming it and the same words does the same without holding the next turn. A dream settles the memories its session already has, so if it also holds perceptions it has not taken in, the same words ask for both: those first, then the dream. One stretch of its session's work at a time: a character whose session has a job going on is not listed here until that job is done. See the perceptions rule, "How they reach the person".

When you have seen to it, end again with your line to the Author, whole: what you say last is what it reads.
