---
description: storage_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what RPE keeps
arguments:
  by: "What to read: kinds (each kind RPE keeps), chats (every chat's folder by area and its rows of the database, a page at a time) or notes (a chat's largest notes, and those agents rewrote most); kinds when left out."
  chat: "For notes: the chat whose notes are read, as chats_list gives its id."
  limit: "For chats: how many chats a page holds; for notes: how many of each are listed; the Storage page's own settings when left out."
  after: "For chats: the chat after which the page starts, the `next` of the page before."
---
Reads what RPE keeps, as the Storage page shows it. By kinds: each kind (notes, the lasting workspace, versions of notes, suggestions, turn folders, sessions' databases and files, jobs' sessions, empty folders, the user's own files, what the migration carried, the shipped level, the database, the migration's backups, copies of the database, archives) with how many it holds, how big it is, the oldest, how long it is kept and by which setting, and what its press prunes by that setting; when the user last pruned, and what the tidy that runs by itself took last. By chats: each chat by its id with its folder by area and its rows of the database, the user's own level, the shipped level and the database. Nothing is changed and nothing is removed.
