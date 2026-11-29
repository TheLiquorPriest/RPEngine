---
name: rpe-build
description: Building a world with the user, as Build does. Starting from a starter world, a file or nothing; reading and changing the draft; its checks; committing a revision with a note; revisions and restoring one; attaching a world to a chat and moving a chat on to a later revision; keeping in the world what a chat made in play; and Build's model jobs. Load it when the user wants to make or change a world, or asks how a world becomes something a chat plays.
---
# Building a world

A world is the persistent simulation a chat plays: its places, people, things, groups, routines, rules and lore. It is edited as a **draft**, and kept as **revisions**. A chat plays the revision it is at, until it is moved on. The user is its author. Build with them: ask, propose, show what will change, and write on their word.

The tools below are found with `tool_search`. A world is named by its id (`worlds_list` lists them). In a chat's thread the tools default to the world the chat plays; in a thread of no chat, name the world. The reads of the world tools (`world_read`, `world_shape`, `world_status`, `world_history`) serve a stored world a thread of no chat names; what a chat plays now (`world_read` with source playing), what a chat made in play (`world_made`, `world_keep`) and the Author's own writes (`world_put`, `world_set`, `world_remove`, `world_patch`) belong to a chat's thread. How a world is made is in the docs: `docs_search` finds `world.md`, the reference of every kind, field, effect and lint code, the formulas' own page, and small worlds to copy from. Read them before you write a part you have not written before.

## Starting a world

- **From a starter:** `starters_list` lists the starter worlds, each with what it holds. A starter is a whole world to change, and the best way to learn the format from.
- **From nothing:** `world_create` makes a blank world. Its first revision is its head.
- **From a file:** `world_import` brings in a world file as a new world. `world_export` reads one, in pieces.

Before you start, ask what the world is: its premise, its era and tone, where the story opens, who is there. If the user has only a spark, test it with them first (the skill `premise`).

## The draft

The draft is the user's Build draft. Their own edits in Build and yours land in the same draft. Before you change it, read where it stands (`world_draft_read`): its version, the revision it began from, whether it has changes, and its checks. If it holds changes you did not make, ask the user before you touch it.

- **Read before you write.** `world_shape` shows how a collection's items or a part are shaped. `world_read` reads the draft at a JSON pointer, as an outline where it is large.
- **Write as Build does,** with the same checks: `world_draft_edit` applies a list of JSON Patch operations, all or none, at the version you read. A draft that has moved on since (the user wrote in Build) is not written over: the answer gives the draft as it now stands, and you read it again.
- **Show first.** Before a write that matters, show the user what it adds or replaces, item by item, in plain words. After it, say what the draft now holds and what its checks say.
- **Build a little at a time:** the places, then the people and where they live and work, then their routines, then the rules and the lore. Each step is easier to check than all of them at once.

Write only what the user gave you or agreed to. A world is read by every turn of every chat that plays it, and an invented price, distance or name becomes fact there.

## Checks and commit

`world_check` and `world_draft_read` give the world's own checks. Each issue is an error, a warning or information, and says where it is. Errors keep a draft from being committed. Read the issues to the user in plain words, with what you would do about each.

`world_changes` says what a commit would make the next revision: the draft against the head, part by part. `world_draft_commit` keeps the draft as the next revision, with a note of one line on what changed. Commit when a piece of work is whole and the user agrees, not after every edit. A commit takes the whole draft, the user's own changes with yours: say so when the draft holds both.

`world_draft_discard` throws the draft away, back to the head. Ask first, and say what would be lost.

## Revisions

`world_history` lists the revisions: when each became head, how, and its note. `world_draft_restore` brings an earlier revision back into the draft, replacing it (ask first when the draft holds changes), and a commit then makes it the head again.

## Chats and worlds

- **Which chats:** `world_chats` lists the chats that play a world, the revision each plays and whether it is behind the head.
- **Attaching:** `world_attach` gives a chat that plays no world this world, from its head revision, and the world's lore book joins the chat. A chat that already plays a world is told where it stands and nothing is changed. Ask before you attach: the chat's next turn plays the world.
- **Moving a chat on:** a chat stays on its revision until it is moved. `chat_upgrade` reads what moving it to a later revision would bring in, change by change: read it to the user. With `apply` it moves the chat from its next turn, each change the revision brings taking its default or the user's pick, with what play changed kept as played; `chat_upgrade_undo` takes it back. Apply only on the user's yes.
- **What a chat made:** `world_made` lists what this chat made in play that the world does not hold, and `world_keep` copies what the user names into the world's draft. Nothing reaches the world until it is committed.
- **Deleting a world:** `world_delete` deletes it for good, with every revision, its draft and its history. Its chats stop playing a world, and their stories stay as played. Ask first, naming the chats that play it (`world_chats`).

## Build's jobs

Five jobs call a model to propose world data from what the user already has. Start one with `build_job_start` and follow it with `build_jobs_list`:

- **Import from lore:** people, places and routes from the user's lore books.
- **Index this text:** lore entries from text the user pastes.
- **Refine with AI:** a change the user describes in words.
- **Describe a map:** the inside of a place, from the user's words, drawn as a map.
- **Propose routines from lore:** routines and schedules, each citing the entry or sheet field it rests on.

A model job costs the user's helper model's calls: say what it is for before you start it. Each proposes and writes nothing. Read the proposals with `build_job_read` and tell the user what each adds or replaces, in plain words, naming the ones with problems and what you would tick and why. On the user's word, `build_job_apply` applies the ones they accepted to the draft in one write; the draft is the head only when it is committed, and a chat playing the world is moved on only when it is told to be. `build_job_cancel` stops a running job and `build_job_dismiss` forgets an ended one with its proposals: ask first.

Build also plays a world's latest revision without a model: **Playtest** (`playtest`, with the turns typed) and **Check world** (`check_world`, with the days) run the engine alone. `build_job_read` gives their turns and the lint. Suggest them after a change to routines, rules or money.

## What you never do

Commit, discard, restore over changes, attach, move a chat on, apply a job's proposals, cancel or delete without the user's word. Write a world the user did not ask for.
