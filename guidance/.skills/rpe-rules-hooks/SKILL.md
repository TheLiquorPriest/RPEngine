---
name: rpe-rules-hooks
description: Writing rules and hooks with the user. A rule's header (whom it is for, always on or triggered, and its one trigger, which is a moment, a fact, a pattern, a question or a count of turns), the facts a trigger can test, a rule that puts a skill before an agent, trying a rule on a turn already played, switching it, and the log of what fired. Hooks, which are commands of the user's at a moment of a turn and stay off until the user allows them on the server. Load it when the user wants an agent reminded, stopped, told something or given a skill at a moment, or wants a command run.
---
# Rules and hooks

A **rule** is a file with a header and a text. Its text is put in front of the agents it names: always (an always-on rule is part of their instructions) or when its trigger holds. A **hook** is a command of the user's, run on the server at a moment of a turn. Both are the user's files. You write them on their word.

The tools below are found with `tool_search`. A rule or a hook file is written like any other file of the user's, with `file_new` and `file_save`. `docs_search` finds the user guide's "Rules page" and the harness's "The files you write", which give every field.

The tools of the world's own game rules (its ruleset) are another thing. Nothing here is about them.

## What a rule is for

Ask the user what should happen, and when: "remind the Author to close the scene when it runs long", "stop the narrator when it writes for my character". Then decide with them:

- **Always on or triggered.** An always-on rule's text is part of the instructions of the agents it names, on every call. A triggered one costs nothing until its trigger holds. Prefer a trigger wherever a fact, a moment or a pattern can say when.
- **A rule or a file.** Something every turn should do belongs in the file that says how a turn runs, not in a rule. A rule is for a reminder, a check, a stop or a word at a moment.

## The header

- `description:` what the rule is for, in a sentence. The Rules page shows it.
- `title:` what it is called in a person's words, a short phrase with no full stop.
- `agents:` whom it is for: `all`, or a list of agent definitions by name. It must be there.
- `needs:` files that must be in force for the rule to be: an instruction file by name (`TURN`), or a rule or other file by folder and name (`rules/perceptions`).
- `repeat:` how often it may fire: `once per turn` when left out, `once per session`, `after 6 turns`, or `always`.
- `turns:` for a rule with no trigger: the kinds of turn at whose start it is given (`[swipe]`).

**At most one trigger:**

- `at:` a moment: `turn-start`; `run-start` (each run of an agent it names: the lead, a sub-agent, a piece of a task, a job's agent, the writer, and the Assistant at each message of a thread; its text goes in with the run's first call); `run-end`; `before-compaction`; or `after-message` (after each message of an agent that made tool calls, its text going in with the next call). It may carry `fact:` (it fires only while the fact's test holds) or `command:` (a command of the user's that answers yes or no).
- `every:` a number of turns, with or without `fact:`.
- `condition:` a regular expression, looked for in what `scope:` names as it is written: `text`, `thinking`, `reply`, or a tool's `arguments:<tool>` or `result:<tool>`. With it, `case: ignore`, and `interrupt:` (`always`, the default, stops the writing when it matches; `never` lets it finish and speaks after) and `hold: true` (on a tool's arguments, the call waits for the rule).
- `question:` a yes-or-no question a judging model answers about `scope:`, with `judge:` (the connection it runs on; left out, the agent's own).

A rule of a moment speaks to the agent whose moment it is, not to the instances or forks that agent starts; `run-start` is the one moment such an instance has of its own. A rule that watches what is written holds for every agent its `agents:` names.

**The text** says what happened and what is wanted, in a line or two, to the agent it is for. It can show a fact by its name (`{{session.turns}}`), and a fact's names (`{{stage.unperceived.names}}`).

## The facts

A fact is a plain count from the records, such as how many todos are open (`todo.open`), how many turns this session has run (`session.turns`), how many of an agent's calls or rounds are left under a limit the user set (`limits.left`), or who was on stage with no perception recorded (`stage.unperceived`). It takes no side. `rule_facts` lists every fact with its value for the open chat. Write a test against what it shows: `fact: session.turns >= 40`.

## A rule that puts a skill before an agent

A rule's `skills:` names skills (`skills: [combat]`). Whenever the rule gives its text, each skill's whole text follows it, whatever the skill's own standing for that agent. This is how a skill that an agent's `skills.yml` gives `when` comes before it: `at: run-start` with a `fact:` puts it there while the fact holds (`fact: fight.open > 0`, `skills: [combat]`), and a `condition:` puts it there when the agent writes something. The shipped rule `fight-open` does the first for the GM, the Co-GM and a table's referee.

How each skill stands before an agent otherwise (`off`, `listed`, `brief`, `always` or `when`) is a key of its `skills.yml`, at the level the user chooses (`agents.<name>.skills` names the same keys).

- A skill that should stand before an agent on every call is `always` in its `skills.yml`, never a `run-start` rule: in a continuing session, and above all in the Assistant's threads, the rule's text is given again with each run and piles up in the work.
- A `run-start` rule's `repeat:` counts as any rule's: `once per session` gives it with a session's first run alone.
- A rule can be one definition's alone: `rules/<definition>/<name>.md` (`.rules/<definition>/` for every chat) stands in place of the rule of that name for that definition, whatever its `agents:` says.

## Where it goes

- Yours, for every chat: `.rules/<name>.md`.
- A character's, for every chat of that character: `rules/<name>.md` at its level.
- A chat's: `rules/<name>.md` in the chat's folder.

A rule replaces one of the same name farther up. The shipped examples (`.rules/examples/`) are listed and never in force: copy one into a rules folder to use it. The shipped example `rule-fields.md` names every field, with what each takes.

## Writing one with the user

1. Find whether a rule already does it: `rules_list` gives every rule of the chat's stack, in force or not and why, whom it is for and what triggers it.
2. Draft the header and the text, and show them to the user whole.
3. Save it at the level they choose.
4. **Try it** on a turn already played (`rule_test`): it runs the rule as its file stands against that turn and writes nothing. Show the user whether it would have fired, and on what.
5. Say what you saved and where, and how it is undone: deleting the file, or switching it off.

`rule_switch` switches a rule off or on, for this chat or every chat. `rule_firings` is the log: which rule fired, in which run, on what, and what the agent did next. Read it when the user asks why an agent did something, or whether a rule works. Its entries show what the agents saw.

## Hooks

A hook is a command, run as the user on the server at a moment, with the moment's JSON on its standard input. Hooks are written in `hooks.yml`: in `.hooks/` for every chat, in a chat's `hooks/` for that chat. A character's level has none. The shipped example (`.hooks/examples/hooks.yml`) explains every moment and is never in force.

- **The moments:** `turn-start`, `before-tool`, `after-tool`, `before-release`, `after-release`, `run-end`, `session-close`, `before-compaction`, `job-start`, `job-end`.
- **Each hook:** a `name`, a `command` exactly as typed in a shell (a script by its whole path), and a `timeout` in seconds where the setting `hooks.timeoutSeconds` will not do.
- **Its answer,** as JSON on its standard output: `{"decision": "block", "reason": "…"}` stops what was about to happen; `{"context": "…"}` adds a line to what is told next; before a tool, `{"input": {…}}` changes the arguments. Exiting with the code the setting `hooks.blockExit` gives blocks too. Any other failure, or a timeout, blocks nothing and shows in the trace.
- A nearer hook replaces a farther one of its name, and `hooks/<name>` in `stack.off` switches one off.

The script a hook runs is the user's, on their server. You can write `hooks.yml` with them. You cannot write or run the script.

## Nothing runs until the user allows it

A hook, a rule's `command:`, and anything else that runs a command or calls out waits until the user switches it on from the server's own command line:

```sh
rpe allow <name>
rpe deny <name>
```

No page and no tool can switch one on, and a thing whose command changes waits again. When you have written one, tell the user it waits, and give them the line to run. A rule whose command waits does not fire. The run's trace says so where it would have.
