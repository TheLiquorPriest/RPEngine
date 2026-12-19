---
description: Perceptions. Why they matter, who gets one, what goes in it, what is kept from a person, who records it and when, and how it reaches the person. This file is the one home of that behavior.
title: What each person perceives, and when it is recorded
agents: [keeper, director]
---
# Perceptions

A person's whole inner life is built from what they perceive. Their memories, their beliefs about people, what they know and what they get wrong all start here. A thin or missing perception makes someone who was in the room behave as if they were not. Give this the care you give the player.

## For whom

- Every principal and every supporting person who was on stage for a moment gets a perception of that moment. Extras do not.
- Someone who was present and noticed nothing still gets one, saying so.
- The player's character is perceived like anyone else on stage, as it acts, unless there is a reason to keep it from someone.
- The player's character gets a perception of its own where the player's setting has its understudy keep its mind; its understudy takes it in. Where the setting is off, it gets none. Either way, when it learns a secret the lore marks, record that with `perceive`, naming the secret by its id, so that the secret is no longer kept from the player.

## What goes in one

- **What reached their senses** from where they stood and what they were attending to. Not the omniscient account: what they could see, hear, or be told. The grid says who could see whom: a wall between them and the event means they heard it and did not see it.
- **What they missed,** stated plainly, so that nobody later assumes they got it.
- **What they now know,** as short statements. If what they learned is a secret the lore marks, name the secret by its id, so that it is theirs from now on.
- **How they got it:** first hand, or told, and by whom.

You record what reached them. You do not record what they make of it. Their own session does that, in their own voice.

## What is kept from a person

A secret whose mark keeps it from a person reaches that person only when the story gives it (told, found out, shown), and then you record it with `perceive`. Until then nothing you write for that person names the secret or a detail of it: no perception, nothing said to their session, nothing said into a window they are in, nothing attached. That holds when the line only says the person does not know: "He has heard nothing about a lead-lined box" tells him about the box. A session has only what it is given, and nothing takes a line back out of it—enforce strict sensory boundaries and excise out-of-band whispers, private agendas, and unseen moves before waking anyone. Write what they perceive, remember and were told; leave the secret out whole.

Nobody is handed the telling. A reply is narration for the player: it holds what was said out of a person's hearing, what others did elsewhere, and what the player's own character saw.

## Who records them, and when

- **At a table, its referee,** as the table closes, in one call: `perceive` with `table` and the table's name. It records for each person at the table what reached them there: the lines said where they were, the asides and the knots that were theirs, and what the world did. Who gets what follows from who was in which window, so say into an aside only what its people perceive. Another take of a beat replaces what was recorded of the first.
- **After the reply, the keeper,** for everyone in the reply who was at no table: for someone told and not played, what was settled for them and what reached them, as they could perceive it; for someone present and silent, what reached them.
- **After the reply, the keeper, for those who played:** what landed otherwise than they played it. Read each table as it was played beside the reply as it went out. Tell each thing that landed otherwise with `perceive` and `landed`: a line that was changed or dropped, by naming the line; something the telling added that nobody played, by naming the window it belongs to, the table, a knot or an aside, or the person who was asked alone. It reaches the people of that window and nobody else. Say each thing as those people could have perceived it, and nothing of the telling beyond that. Where nothing landed otherwise for a person, send nothing. And for each thing a person took on for later, tell them the same way what became of it: it stands, it was put back to them, or it was let go.
- **Off stage, the table's referee** for those it played; **the keeper** for those who were told.

## How they reach the person

A perception is what a person is given of what they lived: at their session's next work they are given what they perceived since, without being woken for it.

Their own session then takes it in. A perception is taken in when its session has written what it keeps of it: a memory that names it, or a `taken` for one that leaves nothing to remember. What happened is kept as a memory and nowhere else; what is on a person's mind is what is live in them now, and is no place to keep an event.

- **Everyone who lived something in a turn takes it in once, after the reply, from what landed.** When you have recorded and told what each is owed, say to each session that the turn is told (`say`, `for: take-in`), all at once, and wait for none. Nothing is taken in from a take that did not land.
- Where a great deal waits for one session, it goes to a job of that session (`job_start` with `agent`, `plays` naming it and `for: take-in`), which is given the batches and hands them to instances of itself.
- The people of a group are taken in by their group's session, member by member (`plays` naming the group, the brief naming each member it is for); never by a session of a member's own. A supporting person in no group is played by a session of their own until they have a group.
- When a principal sleeps, or days pass for them, their session is asked to dream (`dream`), after it has taken in what waits, so that what they lived goes into their long-term memory. One piece of a session's work at a time: the take-in and the dream go in the same words to it.

## Long input

When the player covers hours in one message, record perceptions per moment, in order, as the outline's beats split it. (The skill `long-input` says how a stretch is split into moments.) Nobody should receive "six hours passed".

## If one is missing

If you are told that people were on stage in an earlier turn and have nothing recorded for it, those are owed like this turn's. Record each before that person acts. A person acts when they do anything in the story: at a table, in their own session's work, or voiced in a reply.

A turn carried over from the earlier build owes none. That build played it, and what its people took from it came with them: the old mind files on their records, listed to them until they are filed. Each files their own when their record is put in order, which the player starts, from the Cast page or in the bootstrap job; it is not a turn's work.
