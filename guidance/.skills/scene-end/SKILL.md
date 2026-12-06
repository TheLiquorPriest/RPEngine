---
name: scene-end
description: How to close a scene. Its summary and the history of each principal who was in it, written by the keeper in the turn that closes it, and the rest of the pass (the arcs of those in it, which threads stay hot, and what is scheduled to come), which is the director's. Load it when the Author says a scene has ended.
---
# Closing a scene

A closed scene is what the story remembers once its messages have left the prompt. Whoever reads its summary a hundred turns from now will have nothing else. Write for them. The summary and each principal's history are the first two parts below, and the keeper's: it writes them in the stretch the Author tells it the scene has closed, while the scene is in front of it. The others are the rest of the pass, and the director's, whose area the story's shape is; it does them in its own stretch, or starts them as a job where they are long.

## 1. The summary

Write the scene's summary with `story_record`, in order, as long as the scene's course needs.

- Where and when, and who was there.
- What happened, as fact: who did what, what changed hands, what was decided. Keep names, numbers and the exact words of a promise.
- What was said that will matter later. Quote a line if its wording matters.
- How it ended, and what it left open.

Leave out atmosphere, and anything no later scene will need.

Then check it against the scene's beats. Every beat that changed something is in it.

## 2. Each principal's history

A character's history is what the record keeps for them of what they lived, in order. It does not fade as their memories do, and their own session reads it when it wants the long view of its own life. For each principal who was in the scene, add one entry with `cast_update` (op `history`), naming in `beats` the beats of the scene they were part of.

- Say what they did and what was done to them, and what it changed for them: a promise made, something won or lost, something learned, a standing changed. Two or three sentences, as fact. Keep names, and the exact words of a promise.
- Write only what reached them. The entry is read by the character it is of, so nothing goes into it that they did not perceive and were not told: write it from the perceptions you gave them of the scene, not from the scene as you know it.
- A principal for whom the scene changed nothing gets no entry.

A supporting character who mattered to the scene gets an entry the same way.

## 3. The arcs

For the plot, and for each principal who was in the scene, read the arc with `story_query`. If the scene moved it, add where it stands now. An arc the scene did not move is left alone.

## 4. The threads

Read the open threads. For each one the scene touched, update where it stands. A thread that was paid off is closed, with how.

Then decide which threads you hold hot: the few that should be in front of you on every turn.

## 5. What comes next

If the scene set something in motion off stage (a message sent, a debt falling due, someone setting out), schedule it as a future, with when, and how sure it is.

## What you end with

A scene with its summary, a history entry for each principal it changed something for and, once the rest has run, its arcs, threads and futures brought up to date. Say in one line that the scene is closed, and what the next one opens on.
