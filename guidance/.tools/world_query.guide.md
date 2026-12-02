---
description: world_query's guide as the model reads it on need - what each point and part of the world gives, and each argument, with worked calls.
---
# world_query: the guide

## The arguments

- `at`: The point of the tree: a place, someone or something (by name or id), world, groups or elsewhere; or ruleset for the world's ruleset and its bestiary; or quests for one line of data on each quest, or a quest by its name, its id or quest:<id> for its record whole.
- `depth`: How many levels below the point to show, or full for everything beneath it.
- `how`: Where you name no depth. gist: the point alone, with one line on what is beneath it. whole: everything beneath it, as depth full.
- `due`: A span ahead (two hours, until 22:00, until a part of the world's day by its name, or a date and time YYYY-MM-DD HH:MM): what falls due in it at that part of the tree.
- `map`: true to add the place's map as text.
- `part`: For a place: since, feature or access, to read that part of its record whole (what the story changed there, its features, who may enter and how it stands) in place of the newest few the place's lines show.
- `question`: A question about what this call reads. A reader reads the answer whole (everything beneath the point, unless you name a depth or a how) and answers it: you are given its answer and none of the tree.

## What each point gives

### A place

At a place opened in full it also gives the place's record, a line for each entry: its base and the lore entries it comes from, its ways to other places with the minutes and distance by each way of travel, what adjoins it, and the newest few entries of each of what the story changed there (since), its features and its access, with a line saying how many more there are and the query that reads them; a part with nothing in it says so.

```json
{"at": "thornbury", "depth": "full"}
{"at": "thornbury", "part": "since"}
```

### A quest

At a quest it gives its record whole: what it is, each stage with its condition as written, its state and the reason it was last moved, who and where it involves, its stakes and rewards, what the player may see of it, where it comes from, its thread and that thread's state, and the beats that moved it, the newest first, with how many more there are; and for a stage the world built, what the world authored for it: its effects, rewards, gate, truth, cue, hints and the stages it goes on to.

```json
{"at": "quests"}
{"at": "quest:errand"}
```

### A span

Asked for a span, it also lists what falls due in that span there; it applies none of it.

```json
{"at": "thornbury", "depth": 2, "due": "six hours"}
```

## How a question is put

Asked with a question, it hands its answer to a reader and gives you what the reader says in its place.

```json
{"at": "thornbury", "question": "Who here could have seen the letter change hands?"}
```
