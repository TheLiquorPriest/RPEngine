---
name: offscreen
description: Life off stage, for the director and for the referee of a table off stage. Who is due while the story is elsewhere, and how the player's dials say each is played; seating those who spend the time together as a table of their own, begun as a job that nobody waits on; how such a table differs from one on stage; what its close holds; those who are told; bringing a table to a close when the story wants its people. Load it when a turn closes with people due off stage, and in a job started for offscreen.
---
# Life off stage

The people of the story do not stop when the story leaves them. While it is elsewhere, those out of the scene spend the same time somewhere: a principal keeps their own wants and plans, a household goes on with its day, the town keeps its routines. What they did reaches the story when it comes back to them, and some of it crosses into the scene sooner: a letter, a rumor, someone who walks in.

Life off stage is the Roleplay lane's. The director is told who is due and seats them. A referee leads each table. The Co-writer settles those who are told, and the keeper records what reached them. None of it is on a reply's path, and nobody waits on it.

## Who is due, and how each is played

At each piece of work the director is told who is due: the story's clock, and everyone out of the scene and not parked, grouped by the place they are at, with what each meant to do, how far their time has been played, and how each is played. That list decides nothing: you do.

How each is played is the player's to set, on a person's sheet or by the dial of their casting (`offscreen.principals.together`, `offscreen.principals.alone`, `offscreen.supporting`, `offscreen.extras`):

- **played:** their own sessions play the span, at a table off stage (below).
- **told:** the Co-writer settles it in a few lines, from what they meant to do and who they are. Ask it, with who they are, where, and the span. The keeper records what reached each of them.
- **the world's step alone:** they move by their routines as the GM moves the clock. There is nothing here for you to do.
- **off:** nothing.

## When

When a turn closes, the director owes the life off stage for the span the turn passed, whether or not the outline named any of it: for each person, from where their time was played to (or, where it never was, from when they left the scene) to the story's clock. Beats the Author marked off stage are the director's with the turn.

- A span short of the shortest worth playing waits: it grows with the next turns.
- A span past the longest one table plays is played as several, one after another, each from where the last left off: one job for the place still, its brief saying so.
- Someone with nothing recorded of where they are cannot be seated: ask the keeper to record where they are and what they mean to do.

## Seating a table off stage

For each place where people who matter spend the span together, and the dials say they are played, begin one referee as a job of your own: `job_start` with your own definition and `for: offscreen`, and a brief that says who is there (each by name and session), where, the span in story time, what each meant to do as their records say, and what the Co-writer said the time should hold, where it said anything. One table for each place, never one for each person: people at one place spend that time together. Wait on none of them.

The player's setting says how many tables off stage play at one time (`offscreen.atOnce`); begin the next as one ends.

A table already under way for a place is not begun again: you are shown the tables under way. What it has not played yet stays due, and is played once it ends. Keep `director/tables` true: which tables are in play off stage, and how far each one's time has been played.

## At the table: what differs off stage

You referee it as any table (the skill `table`), with these differences.

1. **Its room.** Stage its place before its people play, with the look first (`near`), and promise what the play does not stand on.
2. **Its time.** Open no trial, and never pass the chat's clock. You play the hours you were handed, and you read the weather at those hours.
3. **Its first words.** Ask each person, at the table, what they do with the span: where they go, whom they see, what they try, from what they want and plan. Then play it with them.
4. **Its close.** When the span is played, record what reached each person (`perceive`, with `table`), and give in `played_to` the story time you played to: it marks for each person at the table how far their time has been played.

What you wrote takes effect when the table ends. The answer to each write names anything a later turn has since set: where it does, the later turn stands.

## What the close holds

End with a few lines, which are the job's report:

- **to the keeper,** what the story should hold of it: who played, where, from when to when, and what each did, in a line or two;
- **to the Clerk,** what it changed in the world. The Promises you made are the Clerk's, delivered with the next turn's;
- **for the Author's next start,** what crosses into the scene, and when: who is coming, what is sent, what is now known that someone in the scene may learn.

The people who played take in what they lived.

## Bringing a table to a close

Where a later turn wants someone whose table is still in play, the director tells that table's referee to bring them to a close, at the table (`say` into its window, with `hear` naming `owner`). The referee ends the table where it stands, as above: what reached each person, how far their time was played, the report. What was played stands. The rest of the span is settled as for someone told.
