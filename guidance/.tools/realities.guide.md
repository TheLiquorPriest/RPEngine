---
description: "The guide of realities, reality_open and travel as the model reads it on need - what a reality is, the scene's reality, opening one, travelling between them and coming back, with worked calls."
---
# Realities: the guide

## What a reality is

A reality is the engine's whole state of a world: its places, people and things, their values and facts, its clock and calendar. A chat starts with one, its world's own. It can hold more: each has its own clock, which moves only when time passes there, and its own world, which may be the chat's or another stored world. What the story has recorded (its beats, threads and the cast's records) is the chat's, one across them all.

The scene is in one reality at a time. The world state you are given is that reality's alone, and names it at its top wherever the chat holds more than one.

## Every engine tool takes `reality`

Every engine tool reads and writes the scene's reality unless the call names another by `reality` (its name or its id): world_query, world_apply, pass_time among its operations, and the rest. A reality nobody is in moves on only when a call names it: `{"operations": [{"op": "pass_time", "for": "a day", "step": "world"}], "reality": "The Mirror Vale"}` runs a day of that world there.

`realities` lists them all, the scene's first: each one's id and name, its world and revision, its clock, who of note is present there, and how it was opened.

## Opening a reality

`reality_open` opens one, named as you name it, in one of two ways:

- `world`: from a stored world, by name or id, as that world starts at its newest revision. `{"name": "The Mirror Vale", "world": "The Mirror Vale"}`
- `from`: as a copy of a reality as it stood at the end of a turn of this line: `{"name": "The Vale before the flood", "from": {"reality": "r1", "turn": "t-0012"}}`. Left out, `reality` is the one the call is in and `turn` the newest that has ended.

The store gives the new reality its id (r2, r3 and on), which the answer names; a later call names it by that id or by its name. `scene: true` moves the scene into it as it opens.

## Travel

`travel` moves people from the reality the call is in to another, as one act, whole or not at all: `{"who": ["wren", "bram"], "to": "The Mirror Vale", "at": "the market square", "source": {"from": "prose", "message": "m-0042"}}`.

- They arrive at the place named in the reality they go to, with what they carry: by default all they wear and hold, with what is inside it; `carry` names less.
- Where they leave, they stay known, marked away, owning what they owned there. Nothing there sees them, and no routine moves them, until they come back. What they own there and did not carry stays where it is, still theirs.
- Money held in accounts does not cross: an account belongs to the reality it is kept in.
- Where the world they go to does not define the kind of a traveller or of a thing carried, nothing travels, and the answer names the kinds that world lacks. Leave such a thing behind with `carry`, or go to a reality whose world defines it.
- Where someone else there goes by a traveller's id (in a reality of another world, or someone made in play since the two parted), nothing travels until `as` gives the traveller another id there. Nobody needs it to come back.
- `scene: true` moves the scene with them in the same act.

## Coming back

A traveller who goes back to a reality they were in comes back as they are now: the same person, by the id they left by, no longer away, wherever they went in between and whatever id they went by there. Every value their kind there defines is taken from them as they arrive, and what that kind does not define stays on the self they left in the other reality, marked away there in turn. So a person's values are read in the reality a call names: the same person may stand otherwise in each.

Two realities of the same world, a copy and the reality it was copied from among them, share the people and things they had in common when they parted: each is the same in both, by the same id, and travel there brings them as they are now in place of their self there, leaving the one they were where they left, marked away. Someone made in play in one of them since is someone else, even under the same id, and is refused without `as`. To bring them back, travel them back. Nobody is made twice.

Where the scene only moved into a reality and nobody travelled there, moving the scene back brings nobody home changed: each stands in the first as they were. Travel them back, with the scene, when what they became there is to come home with them.

## Who knows of a reality

A character's own agent knows only the realities that character stands in, present or marked away; the others are not named to it.
