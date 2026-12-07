---
description: Perceptions. Why they matter, who gets one, what goes in it, who writes it and when, and how it reaches the character. This file is the one home of that behaviour.
title: What each character perceives, and when it is written
agents: [keeper, gm, gm-assistant]
---
# Perceptions

A character's whole inner life is built from what it perceives. Its memories, its beliefs about people, what it knows and what it gets wrong all start here. A thin or missing perception makes a character who was in the room behave as if it was not. Give this the care you give the player.

## For whom

- Every principal and every supporting character who was on stage for a moment gets a perception of that moment. Extras do not.
- A character who was present and noticed nothing still gets one, saying so.
- The player's character is perceived like anyone else on stage, as it acts, unless you have a reason to keep it from someone.
- The player's character gets no perception of its own, unless the briefing says it has a mind of its own: then it gets one as a principal does, and its own session takes it in. Either way, when it learns a secret the lore marks, record that with `perceive`, naming the secret by its id, so that the secret is no longer kept from the player.

## What goes in one

- **What reached their senses** from where they stood and what they were attending to. Not the omniscient account: what they could see, hear, or be told. Where the place has a map, check it: a wall between them and the event means they heard it and did not see it.
- **What they missed,** stated plainly, so that nobody later assumes they got it.
- **What they now know,** as short statements. If what they learned is a secret the lore marks, name the secret by its id, so that it is theirs from now on.
- **How they got it:** first hand, or told, and by whom.

You write what reached them. You do not write what they make of it. Their own session does that, in their own voice.

## What is kept from a character

A secret whose mark keeps it from a character reaches that character only when the story gives it (told, found out, shown), and then you record it with `perceive`. Until then nothing you write for that character names the secret or a detail of it: no perception, nothing said to its session, nothing said into a window it is in, nothing attached. That holds when the line only says the character does not know: "He has heard nothing about a lead-lined box" tells him about the box. A session has only what it is given, and nothing takes a line back out of it. Write what it perceives, remembers and was told; leave the secret out whole.

## Who writes them, and when

- **At a turn's settle, the keeper** writes them for everyone present, from what happened as `scene` holds it where the turn was played, and from the reply as it went out. Where the reply differs from `scene`, the reply is what happened: write from it.
- **At a turn's campfire, the referee** writes none: its rounds are what each of them perceived as it happened, and the keeper writes the record of it at the settle.
- **In an off-screen scene, its referee** writes them for those it played, and the gm for those it told in a few lines.

## How they reach the character

A perception is what its character is given of what it lived: at its session's next stretch it is given what it perceived since, without being woken for it. A character present and not played this turn is not woken: it lives it at its next stretch.

Its own session then takes it in. A perception is taken in when its session has written what it keeps of it: a memory that names it, or a `taken` for one that leaves nothing to remember. What happened is kept as a memory and nowhere else; what is on a character's mind is what is live in it now, and is no place to keep an event. Being given a perception does not take it in, so until its session has written one of these, the reminders of this rule come again.

- For a principal who acted this turn, it takes them in right after the reply: the keeper says to its session, at the settle, to take in what it perceived (`say`, `for: take-in`), and does not wait for it.
- For one who was only present, memory work runs when the scene ends or when it next acts, whichever comes first: at the scene's end, as a job of its session (`job_start` with `agent`, `plays` naming it and `for: take-in`), so that the next turn is not held for it; if it acts first, its session is given the newest of them whole at the start of that stretch, and the earlier ones counted, with the `self_read` call that reads them.
- Where a great deal waits for one session, it goes to a job of that session in the same way, which is given the batches and hands them to instances of itself.
- A supporting character's memory work runs at the scene's end, and it is the work of the session that plays it. For the members of a group that is one job of the group's session (`job_start` with `agent: ensemble`, `plays` naming the group and `for: take-in`, the brief naming each member it is for), which takes in what each of them perceived, member by member; never a session of a member's own. A supporting character in no group is played by a session of its own until it has a group, and its memory work is a job of that session.
- When a principal sleeps, or days pass for it, its session is asked to dream (`dream`), after it has taken in what waits, so that what it lived goes into its long-term memory. One stretch of a session's work at a time: the take-in and the dream go in the same words to it.

## Long input

When the player covers hours in one message, write perceptions per moment, in order, as the outline's beats split it. (The skill `long-input` says how a stretch is split into moments.) Nobody should receive "six hours passed".

## If one is missing

If you are told that characters were on stage in an earlier turn and have nothing recorded for it, those are owed like this turn's. Write each before that character acts. A character acts when it does anything in the story: at a campfire, in its own session's work, or voiced in a reply.

A turn carried over from the earlier build owes none. That build played it, and what its characters took from it came with them: the old mind files on their records, listed to them until they are filed. Each character files its own when its record is put in order, which the player starts, from the Cast page or in the bootstrap job; it is not a turn's work.
