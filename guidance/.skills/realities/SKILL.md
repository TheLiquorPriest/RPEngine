---
name: realities
description: When the story wants another reality, and how to work one, for the GM. Opening one from a stored world or from a reality as it stood at a turn, linking one to another world or revision, moving people between them as one act, and keeping a reality where no principal stands. Load it when the story goes somewhere the chat's world is not, or comes back.
---
# Realities

A reality is the engine's whole state of a world, with its own clock. A chat starts with one; the story may want more: a dream that keeps its own time, a world through a door, the town as it stood before the fire. What the story has recorded (its beats, threads and the cast's records) is the chat's, one across them all; the scene is in one reality at a time.

The tools are found with `tool_search`: `realities`, `reality_open`, `reality_link` and `travel`. Their guide (`tool_search` with guide "realities") has worked calls.

## When the story wants one

Open a reality when the story goes where the world it stands in cannot follow: another world, the same world as it once was, a place that keeps its own clock. A room the world lacks is a place to add, not a reality to open. A memory told in a line is prose, not a reality.

## Opening one

`reality_open` opens it, named as the story names it:

- from a stored world, by name or id, as that world starts at its newest revision;
- or as a copy of a reality as it stood at the end of a turn of this line, to go back to how things were.

Nobody is in it but who its world or its copy holds. `scene: true` moves the scene there as it opens.

## Linking one to another world

`reality_link` links a reality to a stored world, or to another revision of its own: from then on its state is read against that world, and its clock and everyone in it go on as they are. Link when the reality's world itself has moved on (a copy of the past brought up to the world's newest revision) or when the story turns it into another world. The chat's own reality is never linked: it follows the chat's world, which the player moves in Build; for another world or revision, open a reality from it.

A thing whose kind the linked world does not define stays there as it was, listed as not applying, and the answer names it: that world's rules pass over it, and what you set on it yourself still holds. Look at what is named before the story leans on it. A swipe of the reply takes the link back.

## Travel

`travel` is one act, whole or not at all: who goes, where they arrive, and what they carry (left out, all they wear and hold).

- Where they leave, they stay known, marked away, owning what they owned. What they left there holds, still theirs, and no routine moves them there until they come back.
- Where the world they go to does not define the kind of a traveler or of a thing carried, nothing travels and the answer names the kinds: leave the thing behind, or go elsewhere.
- Someone who comes back comes back as they are now: what their kind there defines is taken from them as they arrive; the rest stays on the self they left.
- `scene: true` moves the scene with them.

To bring someone back, travel them back: they are the same person there, by the same id, and nobody is made twice; where the scene only moved into a reality and nobody traveled, moving the scene back brings nobody home changed.

## A reality where no principal stands

A reality where no principal stands rests by default: its clock waits for a call that names it. With `offscreen.realities` set to `engine`, it runs: when you move the clock, pass its time too, with `world_apply` naming it, `{"operations": [{"op": "pass_time", "for": "…", "step": "world"}], "reality": "…"}`, so its people keep their days while the story is elsewhere.

## What stays with the chat's own world

The rules are the chat's own world's: a rule tool takes no `reality` and records in the chat's first reality, wherever the scene is. A character's own agent knows only the realities its character stands in, present or marked away.
