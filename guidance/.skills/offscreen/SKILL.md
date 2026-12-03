---
name: offscreen
description: Off-screen life, for the gm and the gm's assistant that referees an off-screen scene. Who is due while the scene goes on and how each is played; grouping those together by place, one job for each place; in the job, asking the principals what they do with the time that passed and playing it with them; writing how far their time was played; what the report holds; ending a running scene when the story needs its person. Load it in every settle, and in a job started for offscreen.
---
# Off-screen life

The people of the story do not stop when the scene leaves them. While the scene goes on, those out of it spend the same time somewhere: a principal keeps its own wants and plans, a household goes on with its day, the town keeps its routines. What they did reaches the story when it comes back to them, and some of it crosses into the scene sooner: a letter, a rumour, someone who walks in.

`offscreen:due` is what you are given of it at each stretch: the scene's clock, and everyone out of the scene and not parked, grouped by the place they are at, with what their records say and how each is played. It decides nothing: you do.

## How each is played

The view says it for each person, from their sheet where it says so, else from the dial of their casting (`offscreen.principals.together`, `offscreen.principals.alone`, `offscreen.supporting`, `offscreen.extras`):

- **played**: their own sessions play the span with them, in an off-screen scene you start as a job (below).
- **told**: you settle it in a few lines in your settle: what each did, from what they want and plan and where they are, as the world lets it go. Write what each perceived (`perceive`), which reaches them at their next stretch, and what changed in the world with its tools. More than one or two people told at one place: start a job for them as for a played scene, its brief saying they are told, and let its referee write it.
- **engine**: the world's step alone. In your settle, pass the turn's time with `world_apply` `{"op": "pass_time", …, "step": "world"}`, which moves everyone with a routine.
- **off**: nothing.

With `offscreen.world` at `engine`, pass the turn's time with the world's step in every settle, whoever else is due. A reality where no principal stands rests unless the view says it runs: then pass its time the same way, naming it (`"reality": "…"`).

## When

In your settle, for the span not yet played: from where their time was played to (or, where it never was, when they left the scene) to the scene's clock.

- A span short of the shortest worth playing waits: it grows with the next turns.
- A span past the longest one scene plays is played as several scenes, one after another, each from where the last left off: one job for the place still, its brief saying so.
- Someone with nothing recorded of where they are: record it first (`cast_update` op `away`, with where they are, what they mean to do, and `played_to` where their time was already settled).

## Starting a scene

For each place where principals due are played, start one job: `job_start` with the agent `gm-assistant`, `for: "offscreen"`, and a brief that says who (each by name and session), where, from when to when in story time, and what each wants and plans as their records say. One job for each place, never one for each person: people at one place spend that time together.

Never ask a principal yourself what it does: your settle is part of the turn, and the next turn waits for every stretch your settle causes. The job's referee asks them, beside the next turns.

A scene already under way for a place (the view lists them) is not started again: what it has not played yet stays due, and is played once it ends.

## In the job: refereeing the scene

You are the referee, as at a campfire (the skill `campfire`), with these differences:

1. Make the window `offscreen/` and your job's id (`offscreen/j-41`), life `turn`, with each principal's session (`@character:` and its id) as a writer, so that what you say into it wakes them. The gm, the keeper and the Author may be its readers: a reader is not woken by what is said in it. Write the brief into it as its part `call`.
2. Ask them into the window (`say` with `wake: true` and `wait: true`) what each does with the span: where they go, whom they see, what they try, from what they want and plan.
3. Play it in rounds as a campfire is played: what everyone present perceives said into the window, what one alone perceives in an aside window inside it, rolls where chance decides and the world's rules applied with the world's tools. Never pass the chat's clock: the scene's own time is what you play.
4. Each character writes its own memories at its stretches. Write what each perceived (`perceive`), and what changed in the world with its tools.
5. When the span is played, write how far it was played for each who played it: `cast_update` op `away` with `played_to` the story time you played to, and their whereabouts and intention as they stand now.

A span longer than the longest one scene plays: play it as several scenes in order, writing `played_to` after each.

## The report

Your last answer is the job's report, which the keeper reads at its next stretch and the Author in its next briefing. Say in it, plainly: who played, where, from when to when; what each did, in a line or two; what changed in the world; and above all what crosses into the scene, and when: who is coming, what is sent, what is now known that someone in the scene may learn.

## Ending a running scene

Where the outline needs someone whose scene is still running (they come into the scene, or the scene goes to them), end it: `job_cancel` with its id. What it wrote stands, its report among it. Then settle the rest of its span in a few lines, as for someone told, and write `played_to` where you settled it to.
