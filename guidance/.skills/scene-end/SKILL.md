---
name: scene-end
description: How to close a scene. Its summary, written by the keeper in the work that closes it; the history of each principal who was in it and what each person knows that the scene overtook, which are the keeper's helpers' work; and the rest of the pass (the arcs of those in it, which threads stay hot, and what is scheduled to come), which is the Co-writer's. Load it when the Author says a scene has ended.
---
# Closing a scene

A closed scene is what the story remembers once its messages have left the prompt. Whoever reads its summary a hundred turns from now will have nothing else. Write for them. The summary is the first part below, and the keeper's: it writes it in the work that closes the scene, while the scene is in front of it. The second part is the keeper's helpers' work, one helper for each table of the scene or for each person. The others are the rest of the pass, and the Co-writer's, whose area the story's shape is; it does them in its own work, or starts them as a job where they are long.

## 1. The summary

Write the scene's summary with `story_record`, in order, as long as the scene's course needs.

- Where and when, and who was there.
- What happened, as fact: who did what, what changed hands, what was decided. Keep names, numbers and the exact words of a promise.
- What was said that will matter later. Quote a line if its wording matters.
- How it ended, and what it left open.

Leave out atmosphere, and anything no later scene will need.

Then check it against the scene's beats. Every beat that changed something is in it.

## 2. Each principal's history, and what each person knows

A character's history is what the record keeps for them of what they lived, in order. It does not fade as their memories do, and their own session reads it when it wants the long view of its own life. For each principal who was in the scene, add one entry with `cast_update` (op `history`), naming in `beats` the beats of the scene they were part of.

- Say what they did and what was done to them, and what it changed for them: a promise made, something won or lost, something learned, a standing changed. Two or three sentences, as fact. Keep names, and the exact words of a promise.
- Write only what reached them. The entry is read by the character it is of, so nothing goes into it that they did not perceive and were not told: write it from what reached them in the scene, not from the scene as you know it.
- A principal for whom the scene changed nothing gets no entry.

A supporting character who mattered to the scene gets an entry the same way.

Then, for each person who was in the scene, go over what they are recorded as knowing that the scene bears on (`cast_update`, op `knowledge`, naming the entry by its `id`): end what the scene overtook, and rewrite what it put right. Add nothing they did not live. Someone may still be wrong about a thing, and stays wrong until the story tells them otherwise.

## 3. The arcs

For the plot, and for each principal who was in the scene, read the arc with `story_query`. If the scene moved it, add where it stands now. An arc the scene did not move is left alone.

## 4. The threads

Read the open threads. For each one the scene touched, update where it stands. A thread that was paid off is closed, with how.

Then decide which threads are hot, and keep them in your window `plot`: the few the Author should have before it at every turn.

## 5. What comes next

If the scene set something in motion off stage (a message sent, a debt falling due, someone setting out), schedule it as a future, with when, and how sure it is.

## What you end with

A scene with its summary, a history entry for each principal it changed something for and, once the rest has run, its arcs, threads and futures brought up to date. Say in one line that the scene is closed, and what the next one opens on.
