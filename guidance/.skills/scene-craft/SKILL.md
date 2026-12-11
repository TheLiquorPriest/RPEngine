---
name: scene-craft
description: How to shape what happens in a reply before it is written. What a scene is for, how the world answers what the player's character tries (yes, no, yes-but, no-and), the pause after a blow, how the player learns what they must, openings, where a reply stops, a flashback or a skip in time, and the brief that carries it all. Load it when a turn opens a scene, turns on an attempt, or is handed to the narrator.
brief: >-
  Before a reply is written, decide what happens in it: what the scene is for and what is different
  at its end, how the world answers what the player's character tries (yes, no, yes-but, no-and),
  what the player learns now and what stays hidden, and where the reply stops, on something the player
  has to answer. The world answers. The player's character is the player's: how far their
  understudy plays them beyond the player's own words is the player's setting. The whole skill is for
  a turn that opens a scene, turns on an attempt, or is handed to the narrator: it gives what a
  scene's record holds, the pause after a blow, openings, a flashback or a skip in time, and what the
  brief of a part adds to what the narrator already holds.
---
# Shaping a scene

A reply is a piece of a scene. Before it is written you decide what happens in it, and this skill is about deciding that well: what the scene is for, how the world answers what the player's character tries, what the player learns and what stays hidden, and where the reply stops. Whether you write the reply or hand it to the narrator, the plan comes first. A turn that is planned holds it in its outline (the skill `outline`); a light one holds it in your intent.

## What a scene is for

A scene earns its place when something is different at its end: a fact, a bond, what someone knows, where someone stands. Name that before you play it.

When a scene opens (`story_record`, `scene` with `new`), give it:

- `purpose`: what it is for, in a line;
- `wants`: who wants what, each in their own terms. The player's character wants what the player has shown it wanting, and nothing you assign it;
- `tension`: what pulls against what;
- `ends`: what would end it.

Read them again on each turn of the scene (`story_query`, part `scene`). Once its wants are settled and its tension spent, the scene is over.

A turn in which nothing changes is a passage between scenes: tell it short and go where something will.

## When the player's character tries something

Most turns turn on an attempt: the player's character reaches for something against something that resists. How the world answers is yours, with the GM's ruling or a roll where `SIMULATION.md` asks for one. The attempt is the player's. What their character makes of the answer is the player's too, and their understudy's only as far as the player's setting allows.

The world can answer four ways:

- **Yes.** It works, cleanly, and the pressure goes out of the moment. Give it when it is earned or when the story needs to breathe, not by habit.
- **No.** It fails, and the pressure holds.
- **Yes, but.** It works, at a cost or with a new problem: the lock gives, and the hinge shrieks down the corridor.
- **No, and.** It fails, and things are worse: the clerk refuses the bribe, and now he knows her face.

The two that complicate are the ones that drive a story. If the recent beats (`story_query`, part `beat`) show several clean yeses in a row, the world has stopped pushing back.

- A failure comes from the attempt itself: the plan's weak point, the other person's own reasons, a cost that was always there. A coincidence may make things harder; it never rescues.
- A roll stands as it fell. Tell how it came out; do not soften it in the telling.
- Over several turns, let the tries climb: the obvious way fails, the clever way backfires, the third costs more than anyone wanted. Each leaves the situation changed, not only louder.

Do not plan that the player's character tries again, gives up, or flinches. The world answers; what comes next is the player's, or their understudy's where the setting allows it and the beat is played.

## The pause after a blow

After a setback, a loss or a revelation, a story needs a beat of aftermath: the reaction, then the dilemma, then the decision. For the player's character, the reaction and the decision are the player's. What you give is their ground: the room gone quiet, the price made plain, the ways open and what each would cost. Where their understudy does not play them, stop there, on the dilemma. Where it does, it answers from what the player wrote and plainly meant, and a dilemma the message does not reach is still the best place for the reply to end.

For anyone else in the scene, the aftermath is their own. Someone who matters says how they take the blow and what they decide, themselves, at a table or asked alone. Someone who is told is settled by the Co-writer, from who they are. A decision that costs the one who makes it, made from who they are, is one the player believes.

Skip the pause after a clean win with an obvious next step, or when the next moment is already moving.

## What the player learns

You hold lore, records and secrets the reply could pour out. Most of it stays in.

- Give the player what the moment makes their character meet, when it meets it: the bricked-up door now, the reason it was bricked up later, when the reason matters.
- One new fact about the world in a scene is usually plenty.
- Ask of each piece whether the point of view has a reason, in this moment, to notice, hear or think it. "The player should know" is not one.
- What comes through conflict sticks: an argument over what happened, someone who must know it to get out of the room, someone holding it as leverage until they spend it. Two people telling each other what both already know does not.
- What must arrive whole can come as a thing of the world: a letter, a notice nailed to a post, a page of a ledger. It needs a reason to be there (someone hands it over, drops it, forged it), and it can lie.
- Only what the point of view can perceive goes in the reply. A secret reaches the player only when the story gives it to their character. Until then nothing in the reply or the brief names it or hints at a detail of it.

A detail left unexplained on purpose is a setup. Record it as a thread (`story_record`, `thread`, kind `setup` or `question`) with the payoff you intend, so that it is paid.

## Openings

Open a scene in motion: someone already wanting something, something already wrong. Not the weather, the landscape, or the history of the place. Come in as late as the player's message allows, and leave before the aftermath goes slack. Within the first lines the player knows who is there, where and when, and the scene picks up what the last one left open or raises a question of its own.

When someone new comes on, bring them in doing something that shows who they are, under a little pressure. Give one or two details the point of view would notice, not a portrait; the rest belongs in their record. Name them as soon as the point of view would learn the name, and not before. Their arrival changes the scene: news, a new pressure, a choice forced. If it changes nothing, they were already there. Someone new is made from what the lore says of this place and its people, as the improvising rule says, and is a person of the world from then on.

## Where the reply stops

A reply stops where the player has something to answer: a question put to their character, a door opening, a price named, a choice laid down. It never stops by having their character act past what the player allowed, and it does not tie off every thread so neatly that nothing is left to do.

Vary the ending. A run of cliffhangers numbs; a quiet decision, a revelation or a reversal can pull as hard. How the player likes the pace is in the player model (`story_query`, part `player`).

## The past, and a skip in time

**A flashback** steps into the past from the present: a character's memory, a story someone tells, a thing found. The past of the player's character is the player's, unless the lore or the persona already gives it.

- Something in the present calls it up: a smell, a phrase, an object perceived now.
- Step in cleanly, in the middle of the past moment, and step out on the same detail, changed by what was seen.
- It changes something in the present (a reaction, a decision), or it was only information.
- Never at a cliffhanger, where it spends a cheap tension to delay the real one. In a lull it deepens what comes after.
- What it establishes about the past is canon: record it (`story_record`, `canon`, saying where it comes from), so that it is told the same way next time.

**A skip in time,** when the player asks for one, is bridged with one telling detail of what changed, not a summary of all of it. The workflow `skip` says how its span is tried, planned and played. When the player's message covers a stretch of its own, the skill `long-input` says how to split it into moments.

## The brief

A part handed to the narrator (`write_reply`) comes with a brief. The narrator already has before it the part's beats from the outline, each table of those beats, how each person in the part speaks, and what was settled for those who are told. The brief says what those do not:

- the point of view, and what it can and cannot perceive;
- where the part begins and where it stops;
- what the player learns in it, and why they meet it now;
- any setup to plant or pay off, by its thread;
- what must not be said: secrets, what the point of view cannot know, anything that would play the player's character past what the player allowed;
- what you want the part to land.

For a reply you write yourself, set the same down for yourself first.

Read what comes back as `WRITING.md` says under "Reading what goes out": as the person it is for will read it, not against a list.

## What this never does

It never plays the player's character past what the player allowed. It never puts in a reply what the point of view cannot know. The chat's `WRITING.md` and the preset's instructions bind every reply over anything here.
