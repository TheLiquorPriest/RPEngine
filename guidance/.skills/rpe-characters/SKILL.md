---
name: rpe-characters
description: Working on a character's record with the user. The sources it is drawn from, the base (Seed, Soul, Inner Voice, Background, how they look and how they speak) and how to draw each part out of the user, the sheet the Cast page shows and each casting's share of it, groups and their sessions, moving a character up and resting one, a character's session with its trust to answer as the reply, its life off stage and its profile, memories and who writes them, a character's own AGENTS.md, and filing the old mind files a chat carried from the previous build. Load it when the user wants to make, change or understand a character, or asks why a character acts or remembers as it does.
---
# Characters, with the user

Every agent knows a character by its record. The record is drawn from what the user wrote (the card, the persona, the lore) and grows with the story. The user is its author. Work on it with them: ask, draft in their words, show what would change, and say what you wrote.

The tools below are found with `tool_search`. `cast_query` reads any part of a record and `cast_update` writes it. The user guide's "Cast" section, found with `docs_search`, says what the Cast page shows and does.

## Sources

A character is drawn from its sources: the character card and the persona in Lumiverse, the lore entries that define it, and its entity in Lumiverse's memory. Each is bound to the character (`cast_update`, `bind`), saying which side of them it defines: background, appearance or voice.

The card and the persona are written in Lumiverse, and RPE does not write them. When the user changes one, the base drawn from it is marked older than its source, and the Author redraws that part after its next reply. To redraw it at once, use `cast_redraw`, on the user's word.

## The base

The base is who they are, in six short parts. It stands outside the turns: a swipe does not take it back, and every version is kept (`cast_query`, part `base`, with `history`).

- **Seed:** who they are, in two lines.
- **Soul:** what drives them, and what they will not do.
- **Inner Voice:** how they think, and how they talk to themselves.
- **Background:** where they come from.
- **Appearance:** how they look, as someone meeting them would see it.
- **Lines:** a few lines of their own, as they would say them, so that whoever plays them hears their voice.

### Drawing it out of the user

Ask, one part at a time, and write down their own words:

- **Seed.** If someone met them tonight, what would they know of them in two lines? Who are they, and what are they doing when the story finds them?
- **Soul.** What do they want most? What do they need, which is often not the same thing? What would they never do, even to get what they want? What are they afraid of?
- **Inner Voice.** How do they think: in pictures or lists, sure of themselves or second-guessing? What do they say to themselves when things go wrong? Ask for a line they would say aloud and one they would only think. Which words do they reach for, and which would they never use? Short sentences or long?
- **Background.** Where are they from? Which one or two things in their past made them who they are? What do they still carry of it?
- **Appearance.** What does someone see who meets them: build, face, how they carry themselves, what they are usually wearing?
- **Lines.** Ask for three or four things they would say, in their own words: one easy, one under strain, one they say often.

Where the sources already say a thing, they lead. Ask only about what they leave open, and say so. Keep each part short: a base is read on every call of the character's agent. Read the draft back to the user, change what they change, and write it with `cast_update` (`base`, with `seed`, `soul`, `inner_voice`, `background`, `appearance`, `lines`). To undo it, write the earlier version back. You can read it from the base's history.

### Growth

How a character has changed since its base is its growth. Its own agent proposes growth when it reflects; the Author accepts what the story has shown, or strikes it. Growth is laid over the base, and the base itself is not rewritten. When the user wants a proposal decided, `cast_update` (`growth`, with its `id`) accepts it or drops it, with the reason, as the user's own decision.

## Casting

- **Principal:** the story follows them. They get their own session, which plays them across turns, and their own memories.
- **Supporting:** they matter to a scene or a thread. Their group's session plays them, or a session of their own while they are in no group, and everything they perceive is kept.
- **Extra:** a name and a line.
- **The player's character:** the persona, which the player plays. The chat's setting `cast.understudy` says how far a session of their own keeps their mind and stands in for them: `off` (nothing: the character is the player's words alone), `mind` (it keeps their mind, memories and how they regard people, and never speaks or acts for them), `spirit` (it also plays them where a beat needs more of them than the message gives, in the spirit of what the player wrote) or `free` (it also plays them as any principal where the player leaves a span open). What it said or did for them is marked as played for them. **Prepare the understudy**, on the Cast page, has it take in what the player has written as that character.

The Author casts. When the user wants a casting to stand over the Author's, pin it with `cast_pin`, which holds until the pin is taken away. To set it once, use `cast_update` (`cast`). `cast_name` names the world's person a character is, where the world spells the name otherwise or two people share it.

## The sheet

On the Cast page each character opens as one sheet, in this order: who they are, how they look, how they speak (with lines of their own), their past, what they want and plan, whom they know and how, what they know, what they remember, what they own, the lore bound to them, the notes kept on them, their casting, and their session. How much of it a character has is their casting's share: a principal every section; a supporting character the short sheet (who they are in two lines, how they look, a few lines of their own, what they want, their group, the people they meet, and what they remember as their group's session kept it); an extra their line. RPE keeps everything for every casting, and the page offers the rest to add.

- **How they look** and **how they speak** are parts of the base, `appearance` and `lines`, written as the other parts are (`cast_update`, `base`) and kept with each version.
- **A note** on them (`cast_update`, `note`) is a line kept on their record, tied to the turn it was written in. The Author writes one where a character it trusted went wrong; the user may write their own.
- Nothing on the sheet is taken from a character card: the card, the persona and the lore stay sources of text, shown as the lore bound to them.

## Groups

Supporting characters are played together by their group: one session for each group (`ensemble:` and the group's key), which plays each member from their short sheet and keeps what each one lived apart. One in no group is played by a session of its own (`character:` and their id) until it is given a group. The group is a field of their casting (`cast_update`, `cast`, with `group`). Name a group for what its members share ("the Harlow household"), never as a person is named: a group named like a person is taken for that person. Put together people who would know the same things, since one session keeps several people's knowledge apart only so far.

When one of them comes to matter, they move up: cast them `principal` and clear their group. Their group's session gives their own new session what they lived as themselves, and it opens at the first words said to it. Say so to the user before you do it: from then on the character's voice is their own session's.

## Resting a character

A principal the story has left for now can be parked (`cast_update`, `cast`, with `parked`): their session is not woken, nobody plays their life off stage, and their record stays as it is. Unpark them when the story comes back to them, and their session goes on from where it rested.

## Their session

A principal's own session, and a group's, plays them across turns and remembers what it lived. The sheet's last section shows it (its state, its size, its last work) and sets what is the user's to set:

- **Trust to answer as the reply.** Where the user trusts a character for it, the Author may let that character's own words go out as the reply, when the reply is dialogue alone; the setting `cast.line` says whether the Author may do it in a chat at all. Only the user sets this trust. Where a character it let answer went wrong, the Author writes a note on its sheet and does not let it answer again until its judgment changes.
- **Life off stage:** whether their life out of the scene is played with them, told in a few lines, left to the world's own step, or not kept at all. Left unset, their casting's setting holds (`offscreen.principals.together`, `offscreen.principals.alone`, `offscreen.supporting`).
- **The profile** their session runs on, which sets its connection, model and effort: the setting `standing.<key>.profile` at the chat's level, by the session's key (`character:` and their id, `ensemble:` and the group's key). The sheet sets it, and `settings_set` does too, on the user's word.

Trust and life off stage are set on the sheet alone: no tool of yours sets them, so send the user to the Cast page and say what each choice does. `sessions_list` and `session_read` show a session's state and its work.

## Memories

A character's memories, what is on its mind and how it feels about people are written by its own agent, from what it perceived, in its own voice. Never write a memory for a character. A memory written from outside is not one it lived.

- **What they carry.** **Weigh what is carried**, on the Cast page, has each person go over their plans and wants: each keeps those that still hold, with the reason in their own words, and drops the rest.
- **What they know.** **Go over what is known**, on the Cast page, has the keeper go over what each person is recorded as knowing: what the story has since overtaken is ended or rewritten, and nothing is added that they did not live.
- **What waits.** Perceptions its agent has not yet taken in are counted on its record. To have it take them in now, start its own agent's take-in as a job of the user's (`owner_job_start`: the `character` definition, playing that character, started for `take-in`).
- **A record to put in order.** Three things can wait on a character's record: perceptions its agent has not taken in, files an earlier build left with it that are not filed, and a mind that has grown into a second memory (what is on a mind is what is live in the character now, a few things of each kind; what happened to it is its memories). `cast_query` with the character and no part shows what waits and how much is on its mind. Its own agent puts all three in order in one job: `cast_put_in_order`, for the characters the user names, or with `all` for every character with something waiting. It takes in what waits, files what it carried and marks each file filed, and settles its mind: what is live stays, what happened is kept as a memory, the rest comes off. Nothing the character lived is lost, and the carried files stay on its record. Each is a job on the user's account, so ask first.
- **A wrong entry.** Strike it with `cast_strike`, and take the strike back the same way. Say what was struck. Where the cause is a wrong perception, correct the perception first, or the agent will write the same thing again.
- **How memory fades.** Memories fade over story days unless they matter or are recalled, and dreams settle them. The settings under "Characters and their memories" (`cast.fadeDays`, `cast.topOfMind` and the rest) set how fast. Change them only on the user's word, and say what each change does.

## A character's own AGENTS.md

At the character's level, `AGENTS.md` speaks to every agent of every chat with that character or group: the Author, the GM, each principal's own agent, and the rest but the narrator. A chat's own `AGENTS.md` adds to it. It is for standing direction about this character across their chats: "keep her accent light", "he is never played as cruel".

Every character's agent reads it. A secret written there is known to every character, so none goes there. A fact of the world belongs in the lore, and who they are belongs in the base. Show the user what you would write, write it with `file_save` at the character's level, and say how it is undone.

## Old mind files from the previous build

A chat carried from the previous build brought each character's old mind files, word for word, and the notes the older minds pack kept of them. Until they are filed, their agent is given them by name and size, and `cast_query` (part `mind`) reads them. They are the character as that build kept it: three things in them go stale as the story goes on (what it felt, believed and meant to do then), so they should not wait long.

A character's own agent files them when its record is put in order (`cast_put_in_order`, above): into its memories, each with when it happened, and into how it feels about people, in its own voice; what they say of who it is that its base lacks, it proposes as growth, which the Author decides. It marks each file filed as it goes. Marking the notes (`minds`) also carries what the older pack held that the character knows into its knowledge, and closes the plans that pack still held open for it.

For a character no agent plays, file what matters yourself and mark the files with `cast_update` (`filed`, naming each file, and `minds` for the pack's notes). Filed files stay on the record. The same operation with `drop` takes the mark away, and the agent is given them once more.
