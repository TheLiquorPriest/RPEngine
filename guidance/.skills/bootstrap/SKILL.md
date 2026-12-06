---
name: bootstrap
description: Taking on a story that already has a past. Understand it well enough to continue it faithfully, and record what you learn where it belongs. Run as a job the player starts. Also the filing job for a chat carried over from the earlier build.
---
# Taking on a story with a past

Understand this story well enough to continue it faithfully. Record what you learn where it belongs.

How you go about it is yours to judge. The chat can be played while you work, and nothing waits for you. Work from the present backwards, because the next turns stand on what is nearest.

## What you have to work with

- **The lore index,** which the `indexer` builds. It is cheap, and everything else leans on it. Start it as a job of its own with `job_start`: it cuts the entries into numbered batches and hands each to an instance of itself, so you only read its report.
- **The chat,** by range with `chat_read` and by search with `chat_search`. Hand long ranges to the historian with `task`: a piece for each range, one purpose each, all in one call, with `together` set so that the pieces keep a short running note of where each range left the story. Settle what they report before you count the second thing done.
- **Summaries and memories that already exist.** Search the archive with `archive_search` before you read raw messages. Where the player kept a book of summaries, start there, and check a summary against the messages only where the next turns will lean on it.
- **For a chat carried over from the earlier build:** the state, the cast and the beats it left, its notebook, each character's old mind files, and the notes the older minds pack kept of a character (its summary, notes, commitments, what it witnessed, its last mind). Your work there is filing, below.

## What you are given

- **`bootstrap:job`:** what was chosen when this job was started: `relive`, how much of the past to relive (below; absent when none was chosen), and `tokenLimit`, the limit set for this job (below; absent when there is none).
- **`bootstrap:facts`:** where the six things below stand when you are given it, as counts and names: the lore index's entries and how many are indexed, the messages the history window leaves out and how many the story record covers and summarizes, the cast and who has no casting, the story model's parts, the horizon's entries, and each principal's base and memories. The counts say what there is, not whether it is enough: that is yours to judge against the six. Hand it on by name to any agent you delegate to. A fact given as `"known": false` with `"why": "unreadable"` is one whose records could not be read; read what you need of it with your own tools.

## Done enough

Stop when all six hold. They are in the order to do them. Whether each holds is yours to judge, from the records and against the words here. Say which hold when you report.

1. The lore index exists: the `indexer` has written a line for every attached entry.
2. Every message the history window leaves out is covered by the story record, and every covered stretch has its summary. Do the stretch nearest the window first.
3. The cast is listed, each with its casting. The skill `casting` says how.
4. The story model has a premise, a skeleton of the timeline, the open threads, an arc for each principal, and a first read of the player.
5. The horizon is seeded: the time, the place, who is on stage and what they have, each marked established or assumed.
6. Each principal has a base drawn from its sources, and memories of its eight most important moments, written by its own agent from perceptions you give it.

## Filing a chat that was carried over

- **The notebook** (threads, questions, setups, arcs, the player, futures, the scene): move each note into its place in the story model with `story_record`. Keep the note's own words.
- **Mind files:** draw each principal's base first, from its sources and from what its old `core.md`, `outline.md` and `profile.md` say of who it is (`cast_query`, part `mind`, reads them). Its `arcs.md` goes into its history, with `cast_update`'s `history` operation naming the beats each part tells of (`beats`), so that its history points into the story record; mark that file filed yourself (`cast_update`, `filed`). Everything else it carried is its own to file, because only it can say how it lived it: start its own agent `for: in-order`, as a job of its session. It takes in what waits, files each file and the notes the older minds pack kept of it into its memories and how it feels about people, proposes as growth what they say of who it is that its base lacks, marks each file filed, and settles its mind. File a supporting character's files and notes yourself, into its base, relationships and knowledge.
- **Marking files filed:** a character's own agent marks its files as it files them (`remember`, `filed`). You mark the ones you filed: a file of its arc, and the files of a character no agent plays (`cast_update`, `filed`, naming each file, and `minds` for the minds pack's notes). Marking `minds` also carries what that pack held that the character knows into its knowledge, and closes the plans it held open. Filed files stay on the character's record. Until a file is marked, it is listed by name and size to its own agent and, while a supporting character is on stage, to the Author in the briefing.
- **Beats without scenes:** the earlier build recorded beats and no scenes. Group them into scenes and chapters, and summarize each. The skills `scene-end` and `chapter-pass` say what a summary holds.

## Reliving

To relive a stretch of the past is to have a principal's own agent take it in as that principal lived it, from perceptions you give it, in the order it happened, and record it in its own words. Relive no more than the player asked for:

- **No choice:** only what every bootstrap does ("Done enough", above) and nothing more. Later turns read the rest closely when they touch it.
- **`outline`:** every principal knows the past in outline, and nothing is relived beyond the memories of its eight most important moments, which every bootstrap writes.
- **`key moments`:** the key moments are relived as well: each principal relives the moments of the past that mattered most to it.
- **`all`:** every stretch of the past is relived, by each principal it reached.

## Limits

Where a token limit was set for this job (`tokenLimit`), it counts tokens sent and written together, by every agent of the job. When the job reaches it, it pauses and asks whether to go on, and ends with what is recorded by then if the answer is no. If the answer is to go on, the job has the same limit again from there, unless another was given. Record as you go, limit or none: write each thing where it belongs as soon as you have settled it, not at the end, so that a job stopped for any reason leaves what it found.

## What you end with

A report in a few lines: which of the six hold, what you could not make out, and what you would read next if given more.
