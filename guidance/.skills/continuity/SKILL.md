---
name: continuity
description: Auditing the record against the chat and mending what disagrees (who is alive, who holds what, who knows what, where everyone is, when things happened), settling a chat that contradicts itself, and carrying a chat's cast into a new chat. Load it when the player reports a slip, before a turn leans on something long past, after an edit or a stretch played without you, or when the player wants a new chat to go on from this one.
brief: >-
  The chat is what happened: the replies as the player read them, and the player's own messages.
  Where the record disagrees with the chat, the record is mended to the chat, never toward what was
  planned. A mend gives nobody what they could not know, gives the player's character nothing that
  neither the player nor their understudy gave them, and never pretends a reply said what it did not. The whole skill is for when the player reports a slip,
  before a turn leans on something long past, after an edit or a stretch played without you, or when
  the player wants a new chat to go on from this one: it gives what to check and where each thing is
  kept, the tool that mends each kind of slip, what to do when the chat contradicts itself, and how a
  cast is carried into a new chat.
---
# Keeping the story continuous

The player remembers the story. A dead man who speaks, a sword back in the hand that lost it, a stranger who knows what nobody told her: each says that nobody was keeping track. Continuity is keeping the record and the chat in agreement, so that every reply agrees with both.

The chat is what happened: the replies as the player read them, and the player's own messages. Where the record disagrees with the chat, the record is mended to the chat.

In play, two keep it after each reply: the keeper for the story's record and the cast's, and the Clerk for the world's. The keeper keeps what is established, the questions still open and the names in use in its window `record/continuity`, which the Author and the heads read. The Clerk keeps what is open in the world's record in its window `clerk/desk`. When a turn leans on something long past, the Author asks the keeper what is established that the moment touches.

## When to audit

- When the player says something is wrong.
- Before a turn that leans on something far back: someone returning, an old promise falling due, a place revisited.
- After the player edited an earlier message, or after replies you did not write.
- After a long skip of time, where slips breed.

Audit what the moment asks about: one person, one thing, one stretch. A long stretch is heavy reading; ask a reading tool a `question` about it, or give it to a helper of your own.

## What to check, and where it is kept

- **Alive or dead.** A person's life state is in the world (`world_query` at them). The dead, the dying and the gone do not act, speak or turn up, unless the story brought them back and the record says how. Their letters and the memory of them are another matter.
- **What each holds.** Who holds, wears or stored a thing, and on what terms (`world_query` at the person or the place). What was lost, spent, broken or given away stays so. Coin too.
- **What each knows.** A person's knowledge is in their record (`cast_query`, part `knowledge`; with `secret`, who holds a secret and how they came by it). Nobody acts on what they have not learned, however obvious it seems.
- **Where each is.** Where everyone stands, and where a principal off stage is and means to be (`cast_query`, part `away`). Nobody is in two places, and nobody covers a distance faster than the ways between places allow (`world_query` at a place gives its ways and their minutes).
- **When.** The clock (`world_query`, `world`) and the beats in order with their story time (`story_query`, part `beat`). Night and day, the season, how long a wound takes, how long a road takes, a deadline: each agrees with the last.
- **The body and the bond.** An injury or a condition that should carry; how one person stands with another (`cast_query`, part `relationships`). Wounds do not vanish by the next scene; a quarrel is not forgotten without a reason.
- **The world's rules.** What the lore and the world say can and cannot be done stays so. Where the story bent a rule, the record says so.
- **What the record holds open.** Threads and futures (`story_query`, part `thread` or `future`, `open`): one paid in the chat and still open in the record, one closed in the record and still open in the chat.

Where you hold `gap_check`, it searches the chat, the lore and the records together for one thing by its names, which is often the quickest way to see everything said of it.

## Mending

Mend each slip with the tool that keeps that kind of thing, and say which message the truth comes from:

- **The story record** (`story_record`): correct the beat, the thread's state or the summary, and record the correction as a retcon (`retcon`, `of` the item it corrects, with `why`).
- **The world** (`world_apply`): `move`, `give`, `place`, `store`, `set` or `fact`, saying where it comes from and, where the operation takes one, its `why`. A life state is set by a tool you find with `tool_search` and call with `tool_use`.
- **A character's record** (`cast_update`): knowledge, with the secret's id where it is one and who told them; a relationship; a piece of their history.

What you hold no tool for goes to whoever does: the keeper says it to the Clerk where it is the world's to mend, the Clerk says it to the keeper where it is the story's or a person's, each says to the Author what is the Author's to decide, and the Assistant tells the player what it could not mend and why. Say each mend where it can be seen: the Assistant in its answer, the keeper and the Clerk in their line to the Author.

## When the chat contradicts itself

Sometimes the slip is in the chat: a reply put a lost ring back on her finger. The record cannot make both true, and a reply the player read cannot be unwritten.

- Decide which holds. What was established first and told most usually stands, unless the player's own words chose the other.
- Record the decision as a retcon with its reason, and keep every later reply to it.
- Where the story can carry the slip (the ring was its twin), let it only where the lore allows it and the Author means it. An explanation made up to cover a slip is the Author's to decide, and is made as the improvising rule says.
- The Assistant puts it to the player when the choice is theirs: their own character, their own words. The player can also edit or swipe the reply.

## What a mend never does

- It never bends the record toward what was planned, against what the chat shows.
- It never gives a character what they could not know: a correction to someone's knowledge holds only what reached them.
- It never gives the player's character a deed, a word or a feeling that neither the player nor their understudy gave them.
- It never pretends a reply said something it did not.

## Carrying a cast into a new chat

A chat's records are its own: its story, and its characters' memories, growth and relationships. A new chat knows what its world, the player's lore and the player's files give it. Carrying is choosing what of this chat the next one starts from and putting it where the next one reads it, on the player's word.

1. **Ask how the new chat stands to this one.** After it: it starts where this one left off. Before it: this chat's events have not happened yet, and are ends the new one must still reach. Beside it: the same people told again, with nothing carried but what the lore holds. Ask, too, how much time lies between.
2. **Carry only what the new chat will use.** For each person who returns: where they stand at its start, what they hold, whom they are bound to and how, what they know (a secret by the id the lore gives it), how they have grown. For a place, what the story changed there. For the story, the promises still owed and the questions still open.
3. **Keep names exactly.** Each person, place and thing goes by the same name there as here. A new title or nickname is added as another name, never put in place of the first: a renamed person is a stranger to whoever reads the entry.
4. **Write the state at the new start, not at this chat's end.** After: from where this chat ended. Before: from the earlier situation, with this chat's facts written as what must still come true, so that nobody dies there who lives here, and nobody learns early what they first learn here.
5. **Offer it where the new chat reads it,** as suggestions the player accepts, edits or rejects (`suggest`): a new entry for one of the player's books or the world's own lore (`new_lore`, with its `book`, `title` and `keys`), an edit of the entry that defines a character (`lore`, with `was` and `text`), or a change to a file of the player's that the new chat reads. Write it as that book's entries are written. If characters read the book's entries, leave out what one of them must not know, and say that you left it out.
6. **Do not carry** this chat's beats, scenes or turns. The new chat writes its own; what happened here becomes history in an entry, a line for each event.

In the new chat, the company starts from what was carried. The keeper binds the entries that define each returning person (`cast_update`, `bind`), and gives carried knowledge to those who hold it, from the same entry. The Author records the carried past as canon from its entry (`story_record`, `canon`, source lore), and keeps each end the new chat must still reach as canon it plays toward.
