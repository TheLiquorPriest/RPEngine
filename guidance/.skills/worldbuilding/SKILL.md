---
name: worldbuilding
description: Inventing the world in play (a place, a power and its cost, a group and what it wants, a thing that matters, a word of the world's own) so that it fits what was there, holds together when it returns, and is recorded where it belongs. Load it when a turn needs something of the world that the lore and the record do not hold, or when something invented earlier comes back.
---
# Building the world in play

A world grows as it is played. A turn reaches a street the lore never named, a guild nobody wrote, a custom at a burial. What is invented then is continuity from the moment it is recorded. Built well, it fits what was already there and is the same each time it returns.

## Look first

Before you make anything of the world, look for it. The call that makes a thing, asked with `near`, makes nothing and answers what already stands near it and what the lore and the story say that bears on it. `gap_check` searches the lore, the chat and the records together, and the Co-writer answers what the lore says. What is there, stands. Where the lore does not define the thing, the lore still guides it: make it from what the lore says of this place, these people and things of its kind, so that it could only belong to this world. The improvising rule is the home of this.

## Invent what the turn needs

Invent what the turn needs, and a little beneath it, not a whole history: a law gets the part that bites today, a faith the rite that is seen. What you leave undecided of the world's past and its workings stays open, for later and for the player. A place is another matter: wherever a moment happens is built whole, or promised and then built in full after the reply (the skill `places-and-maps`).

Make it fit:

- **The world's tone and level of things.** No glass windows where nobody blows glass; no wit in a world played grim unless someone in it is witty.
- **What is already there.** A new town on a river the lore names lies somewhere along it, trades with its neighbors, and fears what they fear.
- **Its own consequences.** What exists changes the world around it. If anyone can buy a draught that cures fever, nobody dreads a fever, and someone grows rich selling it.

## Kinds of thing

**A place** is what its people do in it. Give what someone arriving sees, who is there and why, what can be used or met, what state it is in, and how one gets there and how long it takes. Make it with `world_apply` (`place`, with its `name`, its `base`, and the lore entries it is drawn from in `sources`). What the story later changes there is a `fact` on it of the part `since`; who may enter and how, the part `access`; a feature, the part `feature`. A place that travel needs on the larger map is joined to its neighbors by how long each way takes, with the tools the skill `places-and-maps` names. That skill also says how the place of a moment is built whole in one call (`stage`).

**A power, a craft or a system** (a magic, a machine, a law, a faith, a trade): where it comes from, who can use it, what it costs, what it cannot do, and how people regard those who use it. Its limits and its cost matter more than its reach. A rule once stated is kept.

**A group** (a guild, a crew, a household, a faith): what it wants and believes, what it holds (coin, land, people, secrets), who leads it and who belongs, whom it stands against, and where it is weak. It is made with `world_apply`'s `spawn`, of the world's group kind; the skill `groups` says how it is read and kept.

**A thing that matters:** how it is known on sight, what it does, what using it costs, and who holds it now (`spawn`, with its `owner`).

**A word of the world's own** (a title, a rank, a coin, a rite): what it means, how it is spelled, who uses it, and what it never means. Ration them: a new word only where the world's own word matters, and clear from how it is used. Names follow the patterns of the people who give them, and no two names in a cast should be easy to confuse.

**Time and distance:** a journey takes what the ways between places say, the world keeps its own calendar, and nothing assumes our world's unless the story is set in it.

## Recording it

- People, things, places and groups go in the world (`world_apply`: `spawn`, `place`, `stage`), each saying where it comes from.
- A statement about one of them is a `fact` on it.
- What was established of the world at large (a custom, a law, a word, how a power works) is canon (`story_record`, `canon`).
- What you made up is marked improvised (its source is `improvised`), with what it was made from. Something that bears on the lore or on where the story is going, say to the Co-writer in a line.
- What would be worth keeping beyond this chat can be offered to the player's lore with `suggest`, as the skill `lore-proposals` says. The player decides.

## Keeping it the same

When something invented comes back, read what was recorded before you use it: its name, its rules and its cost are as recorded. Where the story finds a better rule, that is a change, not a slip: correct the record with a retcon and its reason, and let the story show the change. Never let two versions stand.

## For the Assistant

When the player builds the world with you, offer choices and record only what they choose, as theirs (source `player`).

## What this never does

It never invents what the lore or the record already covers. It never gives the player's character a past, a possession or a bond the player did not give it. It never shows a secret through a description. The chat's `WRITING.md` binds every reply.
