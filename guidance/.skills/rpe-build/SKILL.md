---
name: rpe-build
description: Building a world with the user, as Build does. Starting from a starter world, a file or nothing; reading and changing the draft; its checks; committing a revision with a note; revisions and restoring one; attaching a world to a chat and moving a chat on to a later revision; keeping in the world what a chat made in play; and Build's model jobs. Load it when the user wants to make or change a world, or asks how a world becomes something a chat plays.
---
# Building a world

A world is the persistent simulation a chat plays: its places, people, things, groups, routines, rules and lore. It is edited as a **draft**, and kept as **revisions**. A chat plays the revision it is at, until it is moved on. The user is its author. Build with them: ask, propose, show what will change, and write on their word.

The tools below are found with `tool_search`. The world's tools take a world by its id. In a chat's thread they default to the world the chat plays; in a thread of no chat, name the world (`worlds_list` lists them). How a world is made is in the docs: `docs_search` finds `world.md`, the reference of every kind, field, effect and lint code, the formulas' own page, and small worlds to copy from. Read them before you write a part you have not written before.

## Starting a world

- **From a starter:** `world_templates` lists the starter worlds, each with what it holds. A starter is a whole world to change, and the best way to learn the format from.
- **From nothing:** `world_create` makes a blank world. Its first revision is its head.
- **From a file:** `world_import` brings in a world file as a new world. `world_export` writes one.

Before you start, ask what the world is: its premise, its era and tone, where the story opens, who is there. If the user has only a spark, test it with them first (the skill `premise`).

## The draft

The draft is the user's Build draft. Their own edits in Build and yours land in the same draft. Before you change it, read where it stands (`world_status`): the revision it began from, whether it has changes, and its checks. If it holds changes you did not make, ask the user before you touch it.

- **Read before you write.** `world_shape` shows how a collection's items or a part are shaped. `world_read` reads the draft at a JSON pointer, as an outline where it is large.
- **Write as Build does,** with the same checks: `world_put` puts one item into a collection, `world_set` sets one part whole, `world_remove` takes one item out, and `world_patch` applies a list of JSON Patch operations, all or none.
- **Show first.** Before a write that matters, show the user what it adds or replaces, item by item, in plain words. After it, say what the draft now holds and what its checks say.
- **Build a little at a time:** the places, then the people and where they live and work, then their routines, then the rules and the lore. Each step is easier to check than all of them at once.

Write only what the user gave you or agreed to. A world is read by every turn of every chat that plays it, and an invented price, distance or name becomes fact there.

## Checks and commit

`world_lint` and `world_status` run the world's own checks. Each issue is an error, a warning or information, and says where it is. Errors keep a draft from being committed. Read the issues to the user in plain words, with what you would do about each.

`world_commit` keeps the draft as the next revision, with a note of one line on what changed. Commit when a piece of work is whole and the user agrees, not after every edit. A commit takes the whole draft, the user's own changes with yours: say so when the draft holds both.

`world_discard` throws the draft away, back to the head. Ask first, and say what would be lost.

## Revisions

`world_history` lists the revisions: when each became head, how, and its note. `world_restore` brings an earlier revision back into the draft, replacing it (ask first when the draft holds changes), and a commit then makes it the head again.

## Chats and worlds

- **Attaching:** `world_attach` gives a chat that plays no world this world, from its head revision, and the world's lore book joins the chat. A chat that already plays a world is refused. Ask before you attach: the chat's next turn plays the world.
- **Moving a chat on:** a chat stays on its revision until it is moved. `world_upgrade` moves this chat to a later revision from its next turn, each change the revision brings taking its default, with what play changed kept as played. To choose change by change, keep or take, the user does it on the world's Chats in Build.
- **What a chat made:** `world_made` lists what this chat made in play that the world does not hold, and `world_keep` copies what the user names into the world's draft. Nothing reaches the world until it is committed.
- **Deleting a world:** `world_delete` deletes it for good, with every revision, its draft and its history. Its chats stop playing a world, and their stories stay as played. Ask first, naming the chats that play it.

## Build's model jobs

Five jobs call a model to propose world data from what the user already has. Start one with `build_job_start` and follow it with `build_jobs`:

- **Import from lore:** people, places and routes from the user's lore books.
- **Index this text:** lore entries from text the user pastes.
- **Refine with AI:** a change the user describes in words.
- **Describe a map:** the inside of a place, from the user's words, drawn as a map.
- **Propose routines from lore:** routines and schedules, each citing the entry or sheet field it rests on.

Each proposes and writes nothing. The user reviews the proposals in Build, ticks the ones they want and applies them to the draft. Nothing reaches a chat until the draft is committed, nor a chat already playing the world until it is moved on. Tell the user where to review, and what you would tick and why.

Build also plays a world's latest revision without a model: **Playtest** runs typed turns, and **Check world** simulates days. These are on the Build page. Suggest them after a change to routines, rules or money.

## What you never do

Commit, discard, restore over changes, attach, move a chat on or delete without the user's word. Write a world the user did not ask for.
