---
name: rpe-lore-import
description: The user's lore and RPE, with the user. Where lore lives, turning the user's books into world data with Import from lore, the lore index the agents read lore by, the proposals the agents make for the user's books and what RPE wrote to them, the notes where the story moved past an entry, and an entry's own fields and secrets. Load it when the user wants their lore in a world, asks what RPE knows of their lore, or wants an entry changed, kept secret or put back.
---
# Lore

RPE uses the user's lore and does not replace it. Lore lives in two places:

- **The user's books,** Lumiverse's World Info: every book the chat reads, or the ones the setting `lore.books` names. An entry's id starts `e-`.
- **The world's own lore,** the entries a world's document holds, which Build writes. An id starts `w-`.

Lumiverse still puts activated entries into the prompt as it always does, and the agents read and search the rest. RPE never writes the user's books by itself. It writes only what the user approves.

The tools below are found with `tool_search`. `lore_read` and `lore_search` read and search the lore. The user guide's "Lore" and "Lore in Build" sections are found with `docs_search`.

## Import from lore

Import from lore turns entries of the user's books into data for one of their worlds: people and other entities, places, and the routes between them. It is one of Build's model jobs.

1. Ask which world, and which books. Read what the world's draft already holds, so that you can say what the import would add (an import only adds; something the world has already is left as it is).
2. Start it with `build_job_start`, the kind `import_lore`, with the books the user chose. Follow it with `build_jobs_list`.
3. It proposes and writes nothing. It proposes only what the entries state, never the player's character, and each proposal names the entry it comes from. Read the proposals with `build_job_read` and tell the user what each adds, in plain words, with the ones that have problems named. The user chooses which they want: the page's review is theirs too, and applying is the user's call. On their word, apply the ones they chose to the draft with `build_job_apply`. Then the draft is committed, and a chat playing the world is moved on to the new revision. Tell the user each of these steps as it comes.

To make lore entries from text the user pastes, the job is Index this text (the kind `index_text`).

## The lore index

The agents find their way through the lore by its index: a line for each entry saying what it is and what it defines, and the records it is bound to. The Author's briefing maps the activated lore from it on every turn. An entry not yet indexed shows only its title and keys.

- `lore_index_read` reads the index of the books a world reads: each book with how many entries it lists, and whether its index entry is out of date. Indexing the entries not yet indexed is the Lore page's **Index now**, on the connection the indexer's definition names: send the user there. The Author also starts an indexing job when its briefing says entries are not indexed.
- An entry whose line was written for an earlier version of it is marked out of date. Index it again.

## Proposals, and what RPE wrote

When the story makes something that belongs in the user's books, an agent drafts the entry or the edit and offers it. Nothing is written until the user answers.

- `lore_proposals_list` lists the proposals waiting: each with the passage as it stands beside what would replace it. Read each to the user.
- `lore_proposal_answer` approves one, approves it with the user's own edits (its book, title, keys and text), or rejects it, on the user's word.
- RPE keeps every write it made to the user's lore, newest first, with a copy of what the entry was. The Lore page lists them, and its **Put back** puts an entry back as that copy holds it: send the user there, and say what putting it back would take out of the entry as it stands now.

A write is made only if the entry is as it was when it was read. One that changed since is refused, and the proposal is drafted again against the entry as it stands.

To offer a new entry or an edit yourself, draft it as the book's own entries are written and offer it with `suggest`. The user approves it, edits it, or dismisses it. The skill `lore-proposals` says how a good entry is drafted.

## Where the story moved past an entry

When a turn leaves an entry behind (the inn it describes has burned), the Author writes an **overlay**: a note tied to that turn, which the lore map gives from then on. The entry is not touched, and a swipe takes the note back with its turn. The Lore page lists those on the chat's path. A change that is true for every story belongs in the book, as a proposal. A change true only in this chat stays an overlay.

`lore_save` saves the chat's latest reply, or an excerpt of a message, as a new entry in the draft of the chat's world, on the user's word.

## An entry's own fields, and secrets

RPE keeps a few fields of its own on an entry of the user's: whether it shows only once the player knows the people or places it links to, and the other names it goes by. `lore_fields_set` sets them on the user's word, and only those fields are written.

A secret is a line in the entry's own text, which Lumiverse leaves out of every prompt by itself:

- `{{// Secret: …}}` is kept from everyone;
- `{{// Secret (known to Name): …}}` is known to those named;
- `{{// Secret (kept from Name): …}}` is kept from those named.

Secret lines are written in the entry's text. The user writes them in Build's World Info (Make this entry secret, Add a secret line), or approves an edit you offer that holds them. Never move a secret into text a character reads, and never show a secret line to the user while the spoiler gate is shut.

## Settings the user may ask about

- `lore.books`: the books the lore reads, when not every book the chat reads.
- `lore.index.bound`: how many entries bound to who and what is on the horizon the lore map lists besides those that activated.
- `lore.projection`: a book of the chat's own, kept by RPE, that carries what the story changed and made into Lumiverse's own activation. The user's books are never touched by it.

Read a setting's value with `settings_read` before you explain it, and change one only on the user's word.
