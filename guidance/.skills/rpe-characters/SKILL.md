---
name: rpe-characters
description: Working on a character's record with the user. The sources it is drawn from, the base (Seed, Soul, Inner Voice, Background) and how to draw each part out of the user, the casting, memories and who writes them, a character's own AGENTS.md, and filing the old mind files a chat carried from the previous build. Load it when the user wants to make, change or understand a character, or asks why a character acts or remembers as it does.
---
# Characters, with the user

Every agent knows a character by its record. The record is drawn from what the user wrote (the card, the persona, the lore) and grows with the story. The user is its author. Work on it with them: ask, draft in their words, show what would change, and say what you wrote.

The tools below are found with `tool_search`. `cast_query` reads any part of a record and `cast_update` writes it. The user guide's "Cast" section, found with `docs_search`, says what the Cast page shows and does.

## Sources

A character is drawn from its sources: the character card and the persona in Lumiverse, the lore entries that define it, and its entity in Lumiverse's memory. Each is bound to the character (`cast_update`, `bind`), saying which side of them it defines: background, appearance or voice.

The card and the persona are written in Lumiverse, and RPE does not write them. When the user changes one, the base drawn from it is marked older than its source, and the Author redraws that part after its next reply. To redraw it at once, the Cast page's **Redraw the base** does it: send the user there.

## The base

The base is who they are, in four short parts. It stands outside the turns: a swipe does not take it back, and every version is kept (`cast_query`, part `base`, with `history`).

- **Seed:** who they are, in two lines.
- **Soul:** what drives them, and what they will not do.
- **Inner Voice:** how they think, and how they talk to themselves.
- **Background:** where they come from.

### Drawing it out of the user

Ask, one part at a time, and write down their own words:

- **Seed.** If someone met them tonight, what would they know of them in two lines? Who are they, and what are they doing when the story finds them?
- **Soul.** What do they want most? What do they need, which is often not the same thing? What would they never do, even to get what they want? What are they afraid of?
- **Inner Voice.** How do they think: in pictures or lists, sure of themselves or second-guessing? What do they say to themselves when things go wrong? Ask for a line they would say aloud and one they would only think. Which words do they reach for, and which would they never use? Short sentences or long?
- **Background.** Where are they from? Which one or two things in their past made them who they are? What do they still carry of it?

Where the sources already say a thing, they lead. Ask only about what they leave open, and say so. Keep each part short: a base is read on every call of the character's agent. Read the draft back to the user, change what they change, and write it with `cast_update` (`base`, with `seed`, `soul`, `inner_voice`, `background`). To undo it, write the earlier version back. You can read it from the base's history.

### Growth

How a character has changed since its base is its growth. Its own agent proposes growth when it reflects; the Author accepts what the story has shown, or strikes it. Growth is laid over the base, and the base itself is not rewritten. When the user wants a proposal decided, `cast_update` (`growth`, with its `id`) accepts it or drops it, with the reason, as the user's own decision.

## Casting

- **Principal:** the story follows them. They get their own agent and memories.
- **Supporting:** they matter to a scene or a thread, and everything they perceive is kept.
- **Extra:** a name and a line.
- **The player's character:** the persona, with no agent or memories, unless the setting `cast.playerMind` gives it a mind of its own.

The Author casts. When the user wants a casting to stand over the Author's, the Cast page pins it, and the pin holds until it is taken away: send the user there. To set it once, use `cast_update` (`cast`); its `person` names the world's person a character is, where the world spells the name otherwise or two people share it.

## Memories

A character's memories, what is on its mind and how it feels about people are written by its own agent, from what it perceived, in its own voice. Never write a memory for a character. A memory written from outside is not one it lived.

- **What waits.** Perceptions its agent has not yet taken in are counted on its record. To have it take them in now, start its own agent's take-in as a job of the user's (`owner_job_start`: the `character` definition, playing that character, started for `take-in`).
- **A wrong entry.** Strike it with `cast_update` (the entry with `drop: true`, and why). Say what was struck. Where the cause is a wrong perception, correct the perception first, or the agent will write the same thing again.
- **How memory fades.** Memories fade over story days unless they matter or are recalled, and dreams settle them. The settings under "Characters and their memories" (`cast.fadeDays`, `cast.topOfMind` and the rest) set how fast. Change them only on the user's word, and say what each change does.

## A character's own AGENTS.md

At the character's level, `AGENTS.md` speaks to every agent of every chat with that character or group: the Author, the GM, each principal's own agent, and the rest but the narrator. A chat's own `AGENTS.md` adds to it. It is for standing direction about this character across their chats: "keep her accent light", "he is never played as cruel".

Every character's agent reads it. A secret written there is known to every character, so none goes there. A fact of the world belongs in the lore, and who they are belongs in the base. Show the user what you would write, write it with `file_save` at the character's level, and say how it is undone.

## Old mind files from the previous build

A chat carried from the previous build brought each character's old mind files, word for word, and the notes the older minds pack kept of them. Until they are filed, their agent is given them by name and size, and `cast_query` (part `mind`) reads them.

Filing them is the bootstrap job's work. It files what belongs to the base and the history itself, and has the character's own agent file the rest into its memories and relationships, in its own voice. Start one for the chat (the skill `rpe-bootstrap` says how). Once what matters in them is filed, they are marked filed (`cast_update`, `filed`, naming each file, and `minds` for the pack's notes). They stay on the record. The same operation with `drop` takes the mark away, and the agent is given them once more.

## Spoilers

A record holds what the user's character may not know: secrets, what another character believes, its plans. With the gate shut, say what kind of thing is there without what it is, and tell the user the gate opens it.
