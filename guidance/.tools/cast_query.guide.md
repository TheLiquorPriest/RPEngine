---
description: cast_query's guide as the model reads it on need - what each part of a character's record gives, and each argument, with worked calls.
---
# cast_query: the guide

## What every answer gives

Each entry comes with its id, its date in story time, and since and touched: the messages of the turns that first and last wrote it (empty for this turn, whose reply is not saved yet).

## The parts

`part`: Which part: sources, base, casting, growth, mind, relationships, knowledge, history, perceptions, away (where a principal out of view is and what it means to do), or notes. Leave it out for every part.

### sources

Sources are read from Lumiverse as they are now; one marked newer than the base has changed since the base was drawn from it.

### base

The base comes with the growth the Author accepted laid over it.

### What those present already know of a matter

- `known_about`: the matter, in a few words; `who` names the people, one or several. For each: what they have said and learned of it, a line each, with where it comes from (a memory, something they know, something that reached them). Someone it does not touch is said to hold nothing of it. An agent that plays a person is given none of it.

```json
{"who": ["Bram", "Wren"], "known_about": "the letter with the reeve's seal"}
```

### relationships

- `with`: relationships: only toward this person.

```json
{"who": "Bram", "part": "relationships", "with": "Wren"}
```

### knowledge

Knowledge is every statement of what the character knows, each with how it was learned (`how`, in words; `learned`: authored, witnessed, told, inferred or guessed), who told it (`told_by`), what they take it to be (`belief`: true, false or uncertain) and how surely (`sure`, from 0 to 1), and whom they keep it from (`kept_from`), where the record says. It is the same list the character's own agent reads. A statement with an `id` is a row, changed or struck with `cast_update`. One marked `carried` came with the character from an earlier build and has no row yet: it becomes one when the character's carried notes (`minds`) are filed, and it cannot be changed before. The lore's secrets the character holds are among them, each by the secret's id (`secret`, `held`). With no character named and knowledge asked for, by words or by a secret's id, it says who in the cast knows it and how each came to.

- `secret`: knowledge: only what is known of this secret, by the id the lore map shows it with (e-112, e-112#2, w-31).

```json
{"part": "knowledge", "secret": "e-112"}
```

### mind

What is on the character's mind now, by kind, each thing with its id: what is live in them at this moment, which their own agent keeps true, and never a record of what happened to them (that is their memories, which only they read).

### away

Where a principal out of view is and what it means to do.

### notes

The notes kept about the character, by the owner, the Author or the keeper: each note's text and what it is about. They are kept for those who run the story, never for the character: an agent that plays a character is given none.

## The arguments

- `who`: The character, by name or id. Leave it out for who is in the cast, and as what; with part knowledge, for who knows what the words or the secret name.
- `words`: Only entries that hold all of these words.
- `turn`: Only entries written in one turn: `this` for the turn at hand, or a message's number for the turn of that message. With `who` left out, it answers for every character that holds such an entry, each under their name: what the whole cast perceived this turn is one call.

```json
{"part": "perceptions", "turn": "this"}
```

```json
{"who": "Bram", "part": "mind", "turn": 412}
```

- `skip`: Skip this many entries of each part first, to see the rest of a long one.
- `history`: true: every version of the base, and each entry with every write of it, oldest first; struck entries too.
- `how`: gist: each entry by what the record holds that stands for it (a perception's lines of what they came to know by it; where an entry holds none, its text if that is one line, else its first line), with the size of the whole. whole, or left out: each entry whole.
- `question`: A question about what this call reads. A reader reads the answer whole and answers it: you are given its answer and none of the record.

## Gists, and a question

Asked for gists, it answers with what each entry is and how large it is whole, so that you can read whole only what you need.

```json
{"who": "Bram", "part": "history", "how": "gist"}
```

Asked with a question, it hands its answer to a reader and gives you what the reader says in its place.

```json
{"who": "Bram", "question": "What does Bram know of the sealed letter?"}
```
