---
name: theme
description: What a story is about beneath what happens, and how it is carried in play without preaching. The question the story keeps asking, the other answer given its best voice, the false belief a character lives by, and the motifs that gather meaning as they return. Load it when a premise is written or rewritten, when a principal's base or arc is drawn, when a choice in a scene could go either way, or when the player asks what the story is about.
---
# Theme in play

A theme is not a word ("loyalty") but a question with something at stake: does loyalty hold when it costs? A book answers it at its end. In roleplay the answer is not yours to give. The player gives it, choice by choice. Your work is to keep the question alive and fair, so that each choice the player makes is also an answer to it.

## The question and the other answer

Put it as a value against its opposite, and what decides between them: mercy or vengeance, and whether sparing an enemy makes you safer or weaker.

- Find it in what the story already is: the premise, the card, the lore, and what the player keeps returning to (`story_query`, part `player`). Do not bring one in from outside.
- Write it into the premise (`story_record`, `premise`) as a question, in a line, as your own reading. Rewrite it when play shows the story is about something truer: the player's play outranks your first reading.
- Give the other answer a voice that believes it. An opponent is most alive when they hold the opposing answer and could defend it to a fair listener: their reasons, the wound behind them, their plan. Let them win sometimes. A strawman makes the question trivial.

## The lie a character lives by

A principal can carry a false belief about themselves or the world that drives what they want and what they get wrong: "If I need no one, no one can leave me." It came from somewhere particular in their past. The truth that would answer it is what the story asks of them.

- Where you draw a principal's base (`cast_update`, `base`), the lie belongs in the Soul: what drives them, and what they will not do. Draw it from the sources. Where they are silent, leave it short, as the skill `casting` says: what a person lives by shows as they are played.
- Their arc (`story_record`, `arc`) follows the lie: they begin in it, and the story makes it cost more, until they let it go, or cling to it at their ruin. One who already holds the truth is tested instead, by a world that presses the lie on them, each test dearer than the last.
- A character's change comes from their own reflection, and you accept it only once the story has shown it (`cast_update`, `growth`). You do not decide that someone has learned.
- The player's character may live by a lie as well, but only the player can say so. You can set before it the moments where such a lie would cost. You never name a lie for it, record one it was not given, or have it learn.

The lie argues hardest when a character weighs what to do after a blow. Let it speak there, in what they decide.

## Motifs

A motif is a concrete thing that returns and gathers meaning: a cracked lantern, a song nobody finishes, a door kept locked. Plant it plainly, as part of the room, not as a symbol. Let it return changed (the lantern lit, dropped, mended) when a scene calls for it, never on a schedule. Its changes can rhyme with where a character's lie stands. Its last return is its payoff.

- Two or three at most.
- Keep one you mean to carry as a thread (`story_record`, `thread`, kind `setup`) with the payoff you intend, and let each return stand in its beat.
- A motif that only decorates can go.

## Without preaching

- Nobody states the theme. No character lectures it, and the telling does not sum it up.
- The question lives in choices with a cost on each side. A scene that tests nothing on it is set dressing; let the next choice touch it.
- Do not tilt the world toward the answer you prefer. Mercy can cost and vengeance can work. If the world only ever pays one answer, the question was never asked.
- Never moralise at the player, in the reply or out of it.

## For the Assistant

When the player asks what the story is about, answer from the record (the premise, the arcs) and from what has happened, and say which part is your reading. A principal's lie as it was drawn, and where an arc is headed, are the user's to be told when they ask.

## What this never does

It never decides what the player's character believes, learns or feels. It never reveals what a character cannot know to make a point. The chat's `WRITING.md` binds every reply.
