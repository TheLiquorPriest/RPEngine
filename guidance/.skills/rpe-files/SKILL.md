---
name: rpe-files
description: The files that tell RPE's agents how to behave, and writing them with the user. The four levels and which file wins, every instruction file with what it is for and who reads it, where a file for one world goes, the keys under `stack` in the config files, and how to write a good WORLD.md and TURN.md. Load it when the user wants the agents to behave differently, asks where something is said, or wants a file written or changed.
---
# The agents' files

Everything that decides how RPE's agents behave is written in plain files: how a turn runs, who writes the reply, what the world is, when a reminder is owed. Change a file and the agents follow it. The files are the user's. You write them on their word, and say exactly what you wrote and where.

The tools below are found with `tool_search`. `docs_search` finds the user guide's "Files, agents, rules and skills" and the page on how behaviour lives in files; read them before you explain something you are not sure of.

## The levels

Files are read at four levels, from far to near:

| Level | Folder under `files/` | Holds |
|---|---|---|
| Shipped | `defaults/` | every file RPE ships; read-only, laid out again at every start |
| Yours | the root | your files for every chat, and `RPE-global.yml` |
| A character's | `chats/<character>-<id>/` | your files for every chat with one character or group: its `RPE.yml`, `AGENTS.md` and other instruction files, `agents/`, `rules/`, `skills/`, `workflows/` |
| A chat's | `chats/<character>-<id>/<chat>-<id>/` | your files for one chat, its `RPE.yml`, `agents/`, `rules/`, `skills/`, `workflows/`, `hooks/` |

A file at a nearer level replaces the file of the same name farther up. The one exception is `AGENTS.md`: a character's and a chat's both apply. A shipped file can be switched off without being replaced. When an update changes a shipped file the user replaced, their file is kept as they left it, and what the update brought is not in it until they take it (below).

## The instruction files

Plain markdown, read whole by the agents whose definitions name them (`reads:`).

- **`ALL-AGENTS.md`**: for the agents of a turn, all but the narrator and a character, whose definitions say what of it they need in their own terms. What is true, the two lanes, saying where things come from, never deciding for the player's character, the language.
- **`AGENTS.md`**: none ships. The user's word to every agent of one character's chats, or of one chat, except the narrator and Build's model jobs.
- **`WORLD.md`**: this story's world, its standing facts. Read by the Author, the GM and you. Left out while it holds nothing but headings.
- **`SIMULATION.md`**: how the game side is run: what leads when the story, the lore and the rules disagree, how binding the rules are, the engine lane settled every turn, what is tracked closely or loosely, when the dice are rolled, how a campfire's referee rules. Read by the Author, the GM, the GM's assistants, the keeper and you.
- **`WRITING.md`**: how the reply is written: the preset as its contract, its language, lines that were spoken set down as spoken, the chat's own notes on writing (tense, person, length, what to avoid), and who writes the reply in each workflow. Read by the Author, the narrator and the editor.
- **`TURN.md`**: what is true of every turn: choosing a workflow, the company and who owns what, speaking to the others and the shared windows, what the Author carries, the settle. Read by the Author. How each workflow is run, and what a turn that is not an ordinary one asks, are workflows (below).
- **`PRESET.md`**: how the preset's prompt is cut into parts and which parts suit whom. Read by the Author and the mapper.

A definition's `reads:` can name a file of any name, and `stack.instructions` adds files to agents' stacks (below).

## Workflows

A workflow is a turn's instructions for one way of running it, or for one kind of turn, in a file of its own, `<name>.md`, in the workflows folder of its level: `workflows/` in a chat's own files and in a character's, `.workflows/` at the global level (dotted, as every global guidance folder is). The shipped ones are read from `workflows/`. The nearest file of a name is in force, as with every other file. Its header says how it reaches the Author:

- `when:` one line on when it fits. Each workflow with one is listed in the Author's opening; the Author chooses one for the turn, loads it with `workflow`, and marks each of its phases as it enters it. The composer's Depth control offers these by name, each with its `when:` line, and the player's pick is told to the Author. Shipped: `line` (one trusted character's words are the reply), `scene` (something must be right and nobody who matters chooses), `production` (the story turns: outline, the campfire, the narrator and the editor), `skip` (time passes) and `ruling` (a question out of character).
- `situations:` the situations that hand it whole to the Author's briefing: the kind of turn (`swipe`, `regenerate`, `continue`, `impersonate`), what happened since the last (`edit`, `delete`, `unplayed` and others), and those RPE names for a turn (`group`, `request`, `prefill`, `no-premise`, `base-older`, `growth`). Shipped: one for each turn that is not an ordinary one, `swipe` (on a swipe or a regenerate) and `delete` (when turns were deleted) among them.
- `phases:` its phases in order, each a name and one line; a phase can name skills, which it gives the Author whole as it is entered.

The `modes:` in the header of the workflow `swipe` are the choices the swipe control offers. A workflow is switched off like any other file, by `workflows/<name>`, and a rule's `needs:` can name one.

## A file for one world

There is no level for a world. A file meant for one world goes:

- in a chat's level, for that chat alone; or
- in a character's level, for every chat of that character or group.

When several chats play one world with different characters, the file is written in each. Tell the user that this is how it stands, and ask which they want.

## The config files, and `stack`

The user's `RPE-global.yml` holds what is in force for every chat, a character's `RPE.yml` for every chat of that character or group, and a chat's `RPE.yml` for that chat. A setting set at a nearer level stands over the farther one. Besides the settings (which you change with `settings_set`, at the level the user chooses), each holds `stack`, whose keys are read at every level:

- `off`: what is switched off: an instruction file by its name (`WORLD`), anything else by folder and name (`rules/perceptions-owed`, `hooks/<name>`). Use `file_switch`, at the level the user chooses, rather than writing it by hand.
- `layered`: instruction files read at every level that has one, farther first, not the nearest alone. Shipped: `[AGENTS]`.
- `added`: files a situation of a turn adds to the briefing, each situation with its list. None ship: the shipped workflows name the situations they are handed for in their own headers.
- `instructions`: files added to the stack of every agent that reads instruction files, or of one agent: `{ gm: [house/rules.md] }`.
- `pins`: files handed whole to an agent at the start of each of its runs. Use `file_pin`.

`turn.lead` names the definition that leads a chat's turns. To change `layered`, `added` or `instructions`, open the config file (`file_open`), show the user the lines as they are and as they would be, and save it (`file_save`), touching nothing else in the file.

## Working on a file with the user

1. **Ask what they want the agents to do differently,** and find where it is said today: `files_list` to browse a level, `file_open` to read (in pieces when long), `agent_stack` for everything an agent is given, in order, each with its file.
2. **Ask at which level.** For every chat, one character's chats, or one chat.
3. **Start from what stands.** To change a shipped file, make the user's copy from it (`file_new`, from the shipped file of its name), so that nothing they did not ask to change is lost.
4. **Show the change before you save it:** the passage as it stands and as it would be. For a large change, the whole file.
5. **Save it** (`file_save`) and say exactly what you wrote, at which level, and how it is undone: deleting their copy brings back the file farther up, and `file_compare` shows it against the default.
6. **Say when it holds.** The next turn reads an instruction file. A change to an agent's tools or to what it is given holds from its next session, or at once with `files_apply`.

`file_move` and `file_copy` move or copy a file of the user's. `file_delete` deletes one, and is asked about first: on a copy of a shipped file it brings the shipped one back, and elsewhere it is gone. A prompt part can be checked as written with `file_preview`. The agents never write the user's files: they file suggestions, which `suggestions_list` shows and `suggestion_answer` accepts (as they are, or edited) or dismisses, on the user's word.

## When an update did not reach the agents

An update lays the shipped files again and never changes a file of the user's. So a copy they made of a shipped file (a definition saved as their own, an instruction file, a rule) goes on standing in its place as they left it, and what later updates brought to the shipped file is not in it: a new key in a definition's header, new tools, a reworded step. The agents then behave as they did before the update, in every chat that copy reaches. When the user says an update did nothing, that a new feature is missing, or that their agents ignore what the release notes promise:

1. **List what waits:** `file_updates_list`, with `all` for every chat. Each file comes with where it is, what the update changed, whether their copy holds anything of their own, and whether the update's changes go into it cleanly.
2. **Tell them what you found,** file by file, and what each choice does. A copy they changed nothing in holds nothing of theirs: taking the shipped file loses nothing. A copy with their own changes can have the update brought into it, their changes kept. Keeping theirs as it is leaves the update out of it, and stops the offer.
3. **Where both changed the same lines,** read that file with `path`, show them each place with their lines and the update's, and ask which stand.
4. **Apply what they chose, and only that:** `file_update_apply`, a file at a time. Say what was done to each, and that the text it held before is kept as an earlier version, which the Files page brings back.
5. **Say when it holds.** A change to a definition's tools or to what it is given holds from the agent's next session, or at once with `files_apply`.

The Files page shows the same list, "Updates under your own files", with the same three choices for each file.

## Writing a good WORLD.md

It rides every call of the agents that read it, so keep it short, and true for as long as the story lives.

What belongs, under the template's headings:

- **Premise:** what this story is, in two or three lines.
- **Tone:** the register, in a phrase or two (bleak and wry; warm and slow).
- **Hard limits:** what the world cannot do (no one returns from death; no faster-than-light travel).
- **The player's character:** their place in the world and its limits, as the player wants them.
- **What never happens here:** the lines the user will not have crossed.

What does not belong: the lore (it lives in the user's books and the world's lore, where the agents find it by entry); facts that change in play (those are the records'); plot plans and twists; how a turn is run (`TURN.md`); how prose is written (`WRITING.md`); the game's rules (`SIMULATION.md` and the world's ruleset). Draw what you write from the user's own words, read it back to them, and cut what they would not miss.

## Writing a good TURN.md

`TURN.md` is the Author's process. Every turn runs by it, so a change here changes every turn of every chat at that level.

- Change the one thing the user wants, in the shipped file's own manner, and leave the rest as it is.
- The workflows the Depth control offers (`line`, `scene`, `production`, `skip`, `ruling`) are files of their own, not parts of `TURN.md`. To change how one is run, change its workflow; a workflow with a `when:` line added at a level is offered by the control there.
- Several shipped reminders name `TURN.md` as the file they remind of. Switching it off, or cutting the step a reminder leans on, quietens that reminder. Say so when a change would.
- Say a thing once. An instruction written in `TURN.md` and in another file says it twice, and the two drift apart.
- What does not belong: the world's facts (`WORLD.md`), the prose (`WRITING.md`), the game's rules (`SIMULATION.md`), and direction for one turn, which the user gives in the chat.

Read the user's change back to them as the Author would read it on its next turn: plain, whole, with nothing left for it to guess.

## What you never write

A key or a sign-in token, in any file. A file of a level the user did not choose. A file at all without the user's word.
