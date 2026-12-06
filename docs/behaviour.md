# How behaviour lives in files

Everything that decides how RPE's agents behave is written in plain files. How a turn is run, who writes the reply, when a reminder is owed, what a tool is said to do: each is in a file you can read, copy and change. The code supplies tools, records, dice and arithmetic. It does not decide what an agent does.

So to change what the agents do, change a file. The next turn reads it.

## Where the files are

The files are under `files/` in RPE's data folder (see [Install](install.md#the-data-folder)). You can edit them in any editor, keep them under git, or use the **Files** page.

There are four levels, from far to near:

| Level | Folder | What it is |
|---|---|---|
| Shipped | `files/defaults/` | Every file RPE ships. Read-only, and laid out again at every start, so an update's defaults arrive by themselves. Read and copy from it. |
| Yours | `files/` | Your own files for every chat: `.agents/`, `.rules/`, `.skills/`, `.workflows/`, `.prompts/`, `.tools/` and the rest, under the same names as the shipped ones. |
| A character's | `files/chats/<character>-<id>/` | Your files for every chat with one character or group: `AGENTS.md`, `agents/`, `rules/`, `skills/`, `workflows/`, and its config file `RPE.yml`, the settings for every chat of that character. The folder is named for the character in lower-case letters, digits and hyphens, then a dash and the first eight letters and digits of its id; a character renamed later keeps its folder. |
| A chat's | `files/chats/<character>-<id>/<chat>-<id>/` | Your files for one chat (`agents/`, `rules/`, `skills/`, `workflows/`, `hooks/`, and a prompt part in `prompts/` or a tool's description in `tools/` for this chat alone), and its config file `RPE.yml`. Named the same way, for the chat. |

The shipped files come from this repository's `guidance/` folder and from the harness's own. The instruction files in `guidance/chat-defaults/` are laid at the root of `files/defaults/`, beside `ALL-AGENTS.md`, and its workflows in `files/defaults/workflows/`.

**A file at a nearer level replaces the file of the same name at a farther one.** Your `files/.rules/consent.md` replaces the shipped one, and a chat's `rules/consent.md` replaces yours for that chat. The one exception is `AGENTS.md`: a character's and a chat's both apply (the `stack.layered` list in `guidance/RPE-global.yml`).

**A shipped file can be switched off** without replacing it: name it in the `stack.off` list of your `files/RPE-global.yml`, or of a chat's `RPE.yml`. An instruction file is named by its own name (`WORLD`); anything else by its folder and name (`rules/perceptions-owed`, `workflows/swipe`). "Delete" on a shipped file in the Files page writes that entry for you.

When an update changes a shipped file you have replaced, your file is kept. The Files page says the default changed and shows the difference. When an update moves a shipped file to a new name, as `SWIPE.md` and `DELETE.md` moved into the workflows, your copy stays where it was and is offered carried to the new name, with the update's changes merged in, at your press alone; so are the settings of yours that name it. The update's moves are listed in `files/defaults/moves/` ([Shipped files that moved](USER-GUIDE.md#shipped-files-that-moved)).

## The kinds of file

### Instruction files

Plain markdown, with no header. Each agent reads the ones its definition names, in this order, general first:

1. `ALL-AGENTS.md`: for every agent. ([shipped](../guidance/ALL-AGENTS.md))
2. The rules that are always on (see below).
3. `AGENTS.md`: the character's, then the chat's. None ships; write one to speak to the agents of one character or chat. As shipped, every agent reads it but the narrator, which reads `WRITING.md` alone, the reader, and Build's five model jobs, which read no file.
4. `WORLD.md`, `SIMULATION.md` and `WRITING.md`: this story's world, how its game side is run, and how its reply is written.
5. The agent's own definition.
6. `TURN.md` and `PRESET.md`: how a turn is run, and how the preset's prompt is used. As shipped, the Author reads both every turn. `TURN.md` holds what holds on every turn: who in the company owns what, how they speak to one another, the windows they share; how each kind of turn is played is a workflow the Author chooses from the list in its opening (below).
7. For the turn at hand: each workflow whose `situations:` the turn holds, handed to the briefing whole (`workflows/swipe.md` on a swipe or a regenerate, `workflows/delete.md` when turns were deleted since the last one, and the rest), with any files the `stack.added` list of your config adds for that situation, which ships empty. They are read with `TURN.md`, not in place of it.

The turn's process is written in `TURN.md` ([shipped](../guidance/chat-defaults/TURN.md)) and in the workflows ([shipped](../guidance/chat-defaults/workflows/)). Change them and the turn runs differently.

### Workflows

A workflow is a turn's instructions for one way of running it, or for one kind of turn, in a file of its own, `<name>.md`: in `.workflows/` among yours, in `workflows/` in a character's or a chat's folder, and in `workflows/` among the shipped files. The nearest file of a name is in force. Its header says how it reaches the Author:

- `when:`, one line on when it fits. Every workflow with one is listed in the Author's opening with that line and its phases; the Author chooses one for the turn, loads it with the tool `workflow`, and marks each phase with the same tool as it enters it. The composer's **Depth** offers these by name, each with its `when:` line, and the player's pick is told to the Author in its briefing. Shipped: `line`, `scene`, `production` ([shipped](../guidance/chat-defaults/workflows/production.md)), `skip` and `ruling` ([How a turn is played](USER-GUIDE.md#how-a-turn-is-played)). The three depths an earlier update shipped, `direct`, `assisted` and `full`, are withdrawn, and the skill `sandbox` with them; a copy of yours stays yours, and the Files page lists it with the shipped files its parts went to ([Shipped files that moved](USER-GUIDE.md#shipped-files-that-moved)).
- `phases:`, its phases in order, each a name and one line, or a name with a `line:` and the `skills:` it gives the Author whole as it is entered (`production`'s `outline` gives `outline`, and its `fill` gives `campfire`).
- `situations:`, the situations that hand it whole to the Author's briefing: the kind of turn (`swipe`, `regenerate`, `continue`, `impersonate`), what happened since the last (`edit`, `delete`, `unplayed`, `restacked`, `saved-differs`, `cut-short`, `migrated`), and those RPE names for a turn (`group`, `request`, `prefill`, `no-premise`, `base-older`, `growth`, and `revise` in a revision of a past turn). Shipped: one for each turn that is not an ordinary one, from `swipe` and `delete` to `growth`, and `revise`, which has no `when:` and is never chosen, only handed ([Revising a past turn](USER-GUIDE.md#revising-a-past-turn)).
- `modes:`, in the workflow `swipe` alone: the ways a swipe can be played, which the composer's **Swipe** offers.

A workflow is switched off as any file, by `workflows/<name>`, and a rule's `needs:` can name one. The Turn page and Live show the workflow the Author chose, each phase it entered, and each workflow handed for a situation.

### Rules

A rule is a file in `.rules/` (yours and the shipped ones) or `rules/` (a character's or a chat's), with a header and a text. A rule is one of two kinds:

- **Always on.** Its text is part of the instructions of the agents its header names (`agents:`). The shipped `guidance/.rules/consent.md` and `guidance/.rules/perceptions.md` are of this kind.
- **Triggered.** Its header adds a condition. It costs nothing until the condition holds; then its text is put in front of the agent. A condition is a moment (`at:`: `turn-start`, `run-start` and `run-end` (as a run of the agent, a standing session's stretch among them, begins and ends), `before-compaction`, or `after-message`, which is after each message of the agent that made tool calls), alone or with a fact drawn from the records (`fact:`); a pattern in what the agent writes (`condition:`); a yes-or-no question a small model answers (`question:`); or a count of turns (`every:`). `repeat:` says how often it may fire, once per turn unless it says otherwise. `needs:` ties it to another file: while that file is off, so is the rule. A rule's `skills:` puts those skills before the agent when it fires. The example `rule-fields.md` in `.rules/examples/` names every field a rule's header takes.

A fact is a plain count from the records, such as who was on stage this turn and has no perception recorded. It takes no side. The rule's header says what counts.

Shipped rules in force (`agents:` in each header says whom it is for):

| Rule | What it does |
|---|---|
| `guidance/.rules/consent.md` | No agent improvises without the Author's consent, and only where no lore or continuity covers the gap. |
| `guidance/.rules/character/consent.md` | The consent rule as a character has it, in a person's terms: do not make up what you would not know; ask. |
| `guidance/.rules/assistant/consent.md` | The consent rule as the Assistant has it: it fills no gap in your story or world on its own, and only you consent to what is added. |
| `guidance/.rules/perceptions.md` | For the keeper, the GM and its assistants: why perceptions matter, who gets one, what goes in it, what is kept from a character even when the line only says it does not know, who writes it and when (the keeper at a turn's settle, from what happened; an off-screen scene's referee for its scene), and that it reaches its character at its next stretch without waking it. |
| `guidance/.rules/perceptions-owed.md` | Reminds the keeper, as a stretch of its work ends, when someone on stage has no perception for this turn. |
| `guidance/.rules/perceptions-missing.md` | Tells the keeper, as a stretch of its work starts, when someone on stage in an earlier turn has no perception for it, naming each such turn by its message, its story time and its place. On stage is the open scene's own list of who is in it, as it was recorded; with no scene recorded, who the world places where your character stands. A perception of the same moment (the same story time and place) under another turn counts, and one that says nothing reached them settles the turn. |
| `guidance/.rules/memory-owed.md` | Reminds the keeper, as a stretch of its work ends, when a principal on stage this turn holds perceptions the session that plays it has not taken in, with how many and how large they are, and which session plays each. |
| `guidance/.rules/memory-late.md` | Tells the keeper, as a stretch of its work starts, when a principal has held such perceptions for as many turns as its header says (one, as shipped). |
| `guidance/.rules/memory-scene-end.md` | Tells the keeper, as a stretch of its work starts, when a scene has closed and a principal or a supporting character still holds perceptions of it that the session that plays it has not taken in: a principal's own session, or a supporting character's group's, which takes in for all of its members in one job. |
| `guidance/.rules/history-owed.md` | Reminds the keeper, as a stretch of its work ends, when the turn closed a scene and a principal who was in it has no entry in their history for it. It comes in the turn that closed the scene and in no later one. |
| `guidance/.rules/dream-due.md` | Reminds the keeper, as a stretch of its work ends, when a principal has begun a sleep, or lived the story hours of `cast.dreamAfterHours`, since it last dreamt. |
| `guidance/.rules/base-lacking.md` | Tells the keeper, as a stretch of its work starts, when a principal or a supporting character on stage has a base that lacks one or more of its six parts, naming who and which parts, so that it draws them. |
| `guidance/.rules/group-lacking.md` | Tells the keeper, as a stretch of its work starts, when a supporting character on stage belongs to no group and so is played by no session, so that it gives it one. |
| `guidance/.rules/style-at-hand.md` | Tells the session of a character or of an ensemble, once in the session's life, that the teller's guidance on how the story is written is at hand in its window, a line for each part, and that the parts on how people speak are read whole before its first words. |
| `guidance/.rules/engine-silent.md` | Tells the GM, as a stretch of its work starts, when nothing has been recorded in the engine lane for six turns. |
| `guidance/.rules/aboard.md` | While someone in the scene is aboard a vehicle, puts the skill `vehicles` before the GM and its assistants at the start of each of their runs. |
| `guidance/.rules/fight-open.md` | While a fight is under way in the chat's world, puts the skill `combat` before the GM and its assistants at the start of each of their runs. |
| `guidance/.rules/history-leaving.md` | Warns the keeper, as a stretch of its work starts, when messages are about to leave the prompt and the story record does not cover them, so that what they hold is recorded before they go. |
| `guidance/.rules/window-open.md` | Tells the Author, once in a turn and as its first calls come back, when its window is larger than the size its header names (100,000 tokens, as shipped), so that it trims to what the turn needs before the turn's work piles on top of it. `TURN.md`, part 5, is the home of what a turn keeps and lets go. |
| `guidance/.rules/window-heavy.md` | Tells the Author, once in a turn, when the answers to its calls have grown past the size its header names (30,000 tokens, as shipped), with how large its window now is: the answers it has taken what it needed from go with a note, and a stage that is done and written down can be gone on from in a fresh window. |
| `guidance/.rules/window-working.md` | Tells the GM, its assistants, the director, the Author's assistant, the keeper, the historian or the assistant, once in a turn, when the answers to its own calls have grown past the size its header names (15,000 tokens, as shipped), so that it lets go of what it has taken what it needed from. `ALL-AGENTS.md` is the home of what a window is and how it is kept. |
| `guidance/.rules/intent-owed.md` | Reminds the Author, as the calls of a message come back, when it has written no intent record for the turn and its reply has not gone out; it says too how many turns before went without one. |
| `guidance/.rules/intent-owed-end.md` | The same, as the Author's run is about to end, with the other reminders of that moment, so that the one more call it is given can write the record; where the reply has gone out, it asks for the record alone. Whichever of the two says it first in a run, the other keeps quiet. |
| `guidance/.rules/press-owed.md` | Reminds the Author, as its run is about to end, of each press of one of the world's actions you made from a panel for this turn that no `act` or `pass_time` has carried out or had refused, by what you pressed. |
| `guidance/.rules/growth-waiting.md` | Tells the Author at a turn's start when growth a character's own reflection proposed has waited for its decision for as many turns as its header says (one, as shipped), naming each proposal: who, its words, what caused it and since when. |
| `guidance/.rules/verse-in-brief.md` | When the Author's brief for the narrator asks for a song, a poem or a rhyme, holds the call and puts the skill `verse` before the Author, so that the verse's words are in the brief before the narrator tells it. |
| `guidance/.rules/unsourced.md` | Points out to any agent, as its run is about to end, its own writes that named no source. |
| `guidance/.rules/reply-missing.md` | Catches a turn that is about to end without a reply. |
| `guidance/.rules/skills-due.md` | Reminds the Author, once in a turn and as its first calls come back, to read the list of skills against the turn it has just weighed and to load each whose moment the turn holds, before the turn's work goes on. |
| `guidance/.rules/skills-at-start.md` | Reminds the GM, its assistants, the director, the Author's assistant and the keeper, with the first call of each of its runs (a head's stretch is a run), to read its task against the skills listed for it and to load each whose moment the work holds. |
| `guidance/.rules/save-before-compaction.md` | Gives the Author the chance to save what matters before a session's earlier turns are summarized. |

Examples to copy from are in `guidance/.rules/examples/`. Nothing there is in force: `no-player-voice`, `banned-phrases`, `memory-nudge`, `scene-too-long`, and three the build added, `intent-missing` (the last reply went out with no intent record before it), `turn-unrecorded` (a turn is about to end with nothing recorded) and `limits-left` (the Author has two or fewer calls or tool rounds left, a limit the player set; it is told so with its next call, and the rule names the fact `limits.left`). `TURN.md` is the one home of what `intent-missing` and `turn-unrecorded` remind of.

### Skills

A skill is a folder in `.skills/` with a `SKILL.md`: a name, a description, and a body, and, where it has one, a brief (`brief:`): a few lines of what the skill holds and when its whole text is wanted. Every agent that holds `skill_load` is shown the list of skills in force, each by its name and description: the lead at the end of its opening block, any other agent at the end of its instructions. A skill switched off is not listed, and one replaced at a nearer level is listed as that file has it. When the list changes during a session, the next briefing says so and gives the list as it stands. The list is laid out by `files/defaults/.prompts/skills.md`; take it out and no list is given. An agent loads a skill's body when it needs it (`skill_load`); a skill a definition sets out whole in front of its agent (the Author's `scene-craft`, `player-agency` and `prose-craft`, for one) is already before it and is not loaded again. A skill a definition puts **in brief** stands before its agent by its brief on every call, and `skill_load` gives its whole text; one with no brief stands by its description. As shipped, the GM and its assistant have `ruleset-and-sheets` and `places-and-maps` in brief, the keeper `continuity` and the narrator `player-agency`. A workflow's phase can give a skill whole to the Author as it enters it. As shipped, the Author, the GM and its assistant, the director, the keeper, the narrator, the editor, a character, an ensemble, the Author's assistant and the assistant hold `skill_load`. The shipped skills cover combat, time, economy, places and maps, quests, casting, a turn's outline, the campfire, off-screen life, realities and more: see `guidance/.skills/`. For example, `guidance/.skills/time/SKILL.md` says how to let time pass.

### Agent definitions

Each agent is a file in `.agents/` (yours and the shipped ones) or `agents/` (a character's or a chat's). Its header says:

- `model`: the connection it uses, by name, or `default`;
- `tier` and `lane`: where it stands in the company (`top`, `head`, `staff`, `cast`, or `none` outside it) and the lane of its work (`gm`, `story`, `record`, `reply`, `cast`, `build`, `none`). A profile's `tier:` and `lane:` rows select agents by them, and the Agents page groups its table by them;
- `effort`: how hard its model thinks, from `off` to `max`; a level its model does not have is the nearest it has. The shipped Author is at `max`; the other shipped agents' efforts are in their files;
- `tools`: the tools it holds, whose descriptions go with every call; with `tool_search` and `tool_use` it can reach the rest, but for the families its `out_of_reach` names. Each shipped definition holds the tools its role uses in most turns and reaches the rest by search;
- `skills`: how each skill stands before it, by name (`"*"` for every skill not named): `off`, `listed`, `brief`, `always` or `when` (when a rule puts it). Your own choices, set on the Agents page's Skills grid (`agents.<definition>.skills`), stand over these;
- `reads`: which instruction files it reads;
- `given`: what it is handed at the start of a run (the prompt or parts of it, the briefing, ranges of the chat, views of the world and of its character). The lead's names are found the same way a sub-agent's are, and laid out after its briefing by `files/defaults/.prompts/given.md`; a name nothing could be found for gets one line saying so. An item written `first:<name>` is handed on a standing session's first stretch alone, its own work holding it after; any other run is handed it as any item;
- `opening`: what it is handed once, as its session opens, by the same names. A standing session's opening is made again at each stretch, from what the names find then, so it holds what changes seldom;
- `standing`: `true` makes the definition a session of the chat that lasts across turns: one session for a head, keyed by the definition's name (`gm`), and one for each character or group it plays (`character:c-12`, `ensemble:the-ferry-crew`). It goes on from its own work, and each of its stretches is handed its `given:` list, what is new since it last worked. As shipped, the GM, the director, the keeper and the narrator stand, and so do a character and an ensemble ([The company's sessions](USER-GUIDE.md#the-companys-sessions), [Characters' own sessions](USER-GUIDE.md#characters-own-sessions)). A definition of yours without it keeps no session: the Author reaches its agent as one started for the turn;
- `speaks`: whom its agents may speak to with `say`: sessions by key (`@gm`, `@character:*`) and shared windows by name (`campfire`, `offscreen/*`), and `[]` for nobody. Every shipped definition has the line, and none names the player;
- `limits`: what it may spend, as `limits: { toolRounds: 12, calls: 12 }`, with any of `calls`, `toolRounds` (answers that call tools), `toolsPerAnswer`, `toolsAtOnce`, `messages` (a sub-agent's, after its first answer), `tokensIn`, `tokensOut`, `time`, `callTokensIn`, `callTokensOut` and `callTime` (times in seconds). No shipped agent sets one, the narrator included: it loads what the brief calls for, then writes the reply or one part of it, and is asked again for each further part. No agent's work is cut short unless you set a limit. Each limit, and the effort, is a setting of the agent's too, set on the Agents page for every chat or for one: `agents.<definition>.effort` and `agents.<definition>.limits.<limit>`, with `seconds` and `callSeconds` for `time` and `callTime`. A value set there stands over the header's, and `~` lifts the header's limit.

Its text is its instructions. The shipped agents are a company. The Author leads (`guidance/.agents/author.md`). The heads keep their own areas across turns, each a standing session: the game master, the world (`guidance/.agents/gm.md`); the director, the story's shape (`guidance/.agents/director.md`); the keeper, the record and what the replies established (`guidance/.agents/keeper.md`); and the narrator, the prose (`guidance/.agents/narrator.md`). The cast: a character, a session of the chat for each principal character, which goes on from its own work and lasts as long as the chat (`guidance/.agents/character.md`), and an ensemble, one session for the supporting characters of a group, which plays each as themselves (`guidance/.agents/ensemble.md`). The staff, started for one piece of work: the GM's assistant (`guidance/.agents/gm-assistant.md`), for one ruling, a campfire's refereeing, an off-screen scene or the extras; the editor (`guidance/.agents/editor.md`), which reads a draft of the reply before it goes; the Author's assistant (`guidance/.agents/author-assistant.md`), the Author's own kind for one part of its work, which holds the tools that read and record and none that writes to the player; the historian, the indexer and the mapper, started as jobs; and the reader (`guidance/.agents/reader.md`), which answers a question a reading tool was asked with (`lore_read`, `chat_read`, `file_read`, `story_query`, `cast_query` and `world_query` each take `question`) from what the tool read, so that only its answer reaches whoever asked: it holds no tool, and the setting `tools.reader` names the definition that does this. Outside the company: the assistant (`guidance/.agents/assistant.md`), your own agent outside the story, on the Assistant page and in the jobs you give it, and Build's five model jobs (below). The indexing job is meant for a small model: the indexer's `model:` is `default`, and naming your smaller connection there runs it on that. The agent that leads a turn is the setting `turn.lead`.

An agent that asks another with `delegate` or `agent_message` gets a long answer as a receipt: past **An agent's receipt** (`tools.answerReceiptTokens`) it is given that much with a line naming the file that keeps the whole, as a piece of `task` answers within **A piece's receipt** (`tools.taskReceiptTokens`). Where the caller cannot read that file, it is given the whole.

Build's five model jobs run as agents of their own: Import from lore (`guidance/.agents/build-import-lore.md`), Index this text (`build-index-text.md`), Refine with AI (`build-refine.md`), Describe a map (`build-describe-map.md`) and Propose routines (`build-propose-routines.md`). Each holds the world's reads, `world_propose` and `task`, and no tool that writes: it proposes, and you apply what you want in Build. With more input than one agent goes through well, it first sets the names the work will use, then gives the batches to pieces of itself (`task`), each proposing under those names, and settles what they return; Describe a map keeps its map one agent's drawing and has a piece check it. The mapper works the same way on a long preset. The brief each is started with is a line of `guidance/.prompts/build-jobs.md`, and `propose_replaced` there is what a piece is told when its proposal stood over another agent's of the same job.

### Tool descriptions

What each tool is said to do, and what each of its arguments means, is a file in `.tools/`, named after the tool. For example `guidance/.tools/roll.md`. Replace one to change how a tool is described to the agents, for every chat among yours, or for one chat in its own `tools/` folder. [The engine's operations](operations.md) lists them all. A file named after a family of tools (`guidance/.tools/things.md`, `world.md`, `cast.md`) is that family's guide: how its tools are called, with a worked call. An agent is given it beside the tools of that family it holds, or when `tool_search` finds them; delete it and none is given.

A long description is cut to what a call needs and ends by naming its own guide, `<tool>.guide.md` beside it: every word the description leaves out, by operation or part, with worked calls. An agent reads it whole with `tool_search` and `guide` (a tool's name or a family's) before a call it has not made; it is never in an opening. RPE ships guides for `world_apply`, `world_query`, `cast_query`, `cast_update`, `story_query`, `story_record`, `perceive` and `realities`, which `reality_open` and `travel` name too (`guidance/.tools/world_apply.guide.md` and the rest), and the harness for `delegate`, `prompt`, `lore_read`, `file_write`, `task` and `window` (`files/defaults/.tools/task.guide.md` and the rest).

### Prompt parts

The files in `.prompts/` lay out what the agents are given, and word what RPE answers. They lay facts out; they ask for no behaviour. Replace one, as any shipped file, to change it: among yours for every chat, or in a chat's own `prompts/` folder for that chat alone (the Agents page writes either from what an agent is handed). Among them:

| File | What it holds |
|---|---|
| `guidance/.prompts/briefing.md` | The briefing the Author is given at the start of every turn. Take a part out of its layout and it is no longer shown. Its header's `on_stage_views` names which views of the characters on stage it shows (see the fourth example below). |
| `guidance/.prompts/world-state.md` | The world state, and the words of each line of the world's tree. |
| `guidance/.prompts/reply-contract.md` | How a reply and an intent record are marked, and what ends a run. |
| `guidance/.prompts/delegate-brief.md` | The frame around every brief a sub-agent is sent. |
| `guidance/.prompts/compaction.md` | What a summary of a session's earlier turns keeps and drops. |
| `guidance/.prompts/notices.md` | Every notice an agent can be shown. |
| `guidance/.prompts/engine-answers.md`, `guidance/.prompts/cast-answers.md`, `guidance/.prompts/story-answers.md`, `guidance/.prompts/lore-answers.md`, `guidance/.prompts/map-answers.md` | The sentences the engine's, the cast's, the story record's, the lore's and the map's tools answer agents with. The Cast and Story pages answer you in the words of the cast's and the story's files too. |
| `guidance/.prompts/lore-map.md`, `guidance/.prompts/activated-lore.md`, `guidance/.prompts/turn-lore.md` | The lore map of the briefing, each entry with its size and how it stands against the turn before; the scene's list of the lore its prompts have held, `ACTIVATED-LORE.md` in the session's cache folder; and a turn folder's own list of what activated, `active-wi-content.md`. |
| `guidance/.prompts/reply-errors.md` | The plain line the chat shows when a turn ends without a reply. Where the turn had already shown its progress or its agents' thinking in the message's thinking block, the line goes there too, so that the message Lumiverse keeps says why. |
| `guidance/.prompts/progress.md` | The lines the chat's thinking block shows while a turn is worked on (the chat read for the briefing, each tool and agent at work, a call made again, the line that keeps a long turn alive), and the line that heads each stretch of an agent's thinking there, by whose it is. Whose thinking goes there at all is the setting `progress.thinking`. |
| `guidance/.prompts/turn-errors.md` | The words a turn gives when it cannot be played, when it is stopped, when an agent's read of Lumiverse cannot be made, and when a Settle now is refused. |
| `guidance/.prompts/play-answers.md` | What the Play page's panels are told when RPE does not do what they asked, or leaves something as it was. |
| `guidance/.prompts/build-jobs.md` | The words of Build's model jobs: the brief each job's agent is started with, what it is told of each proposal it makes, and how a job that was refused, stopped at a limit, failed or was cancelled is said. |
| `guidance/.prompts/cast-jobs.md` | The brief of the job you start from the Cast page ("Have its agent take them in now"), in which a character's own agent takes in what it has perceived and not yet taken in. |
| `guidance/.prompts/cast-take-in.md` | What a character's agent is given when it is started to take in a backlog (`for: take-in`): how much waits, and either the perceptions in full or the batches by name with their sizes. How it hands the batches to instances of itself is in `guidance/.agents/character.md`, under "When a great deal waits". |
| `guidance/.prompts/request-answers.md` | What the panels show when a request from a panel cannot be kept or taken back. |
| `guidance/.prompts/history-*.md` | The sentences the engine itself writes into what the agents and you read: why a change was refused (`history-refusals.md`), what a check of a world or a map finds wrong (`history-lint.md`), the player's journal (`history-journal.md`), the money's notices and what its books record (`history-money.md`), an organization's History (`history-orgs.md`), the narrator's own sections (`history-narrator.md`), a fight's lines, the names and descriptions of actions, and the single words the other lines are filled with. Each file is one family. A line is a name, a colon and its text, with `{{field}}` where the engine puts in what it knows; delete a line and the engine says nothing in its place. |

A chat with no world plays on a blank world. Its clock starts at a date nobody set, so no date is shown (in the briefing, the world state, the engine's answers, the cast's views and the story record) until a change in the story sets the clock to a date and a time. A span or a time of day only moves the clock, and until it is set the engine's answers give a time as how long from now. Memories are still timed, and fade all the same. The time skill tells the agents how a date is set.

### Notes, and what the agents may write

The agents read your files and never write them. They write their notes in the chat's `persistent-workspace/` folder, their lasting working files in its `workspace/` folder, and their working files in the turn's folder; a job, which has no turn, writes its working files in its session's `scratch/` folder, where the pieces of a job split among instances share their notes. Notes follow the turn: a swipe or a deleted turn takes back that turn's notes, and your own edits to notes are kept. The workspace does not follow the turn: what is written in `workspace/` stays through swipes, deleted turns and sessions until you delete it. When an agent thinks one of your files should change, it files a suggestion, which you accept, edit or dismiss on the Files page.

## Four examples

### Hand the prose to the narrator

As shipped, who writes a reply is the Author's call, reply by reply, and the workflow it plays mostly decides it: in `line` the trusted character writes its own words, and nothing else; in `ruling` the Author writes the answer; in `scene` the Author writes it from the outline when it can hold it in one piece, and hands it to the narrator when it is long or the turn's working has grown large; in `production` and `skip` the narrator writes it, a part at a time, with the Author directing, and the editor reads it before it goes. Wherever this chat's notes on writing ask for a separate voice or a different model for the prose, the narrator writes it. That is written in `WRITING.md` ([shipped](../guidance/chat-defaults/WRITING.md)), under "For the Author: who writes".

A reply written a part at a time goes into the turn's draft through `write_reply`, each part under its name. The Author reads the draft, has a part written again in its place, or mends a part with `reply_edit`; the editor, which reads the draft before it goes, mends a part in place the same way where its brief asks. `reply_release` sends the whole draft out as one reply. How the parts are joined is the setting `reply.partsJoin`. The narrator is a standing session: it keeps the chat's voice, and the names it gave things, from reply to reply.

To have the narrator write every reply of one chat:

1. Copy `files/defaults/WRITING.md` into the chat's folder, `files/chats/<character>-<id>/<chat>-<id>/WRITING.md`.
2. Under "This chat's notes on writing", write: "Use a separate voice for the prose: hand every reply to the narrator."

For every chat, put the copy in `files/` instead, or change the list of who writes under "For the Author: who writes" itself.

To give the narrator another model, copy `files/defaults/.agents/narrator.md` to `files/.agents/narrator.md` and set its `model:` to the name of one of your connections, or give its session a profile of its own (`standing.narrator.profile`, [A session's own profile](settings.md#a-sessions-own-profile)).

### Change when perceptions are owed

As a stretch of the keeper's work ends, the keeper is reminded of each principal and supporting character who was on stage and has no perception recorded, so that it writes them before its work on the turn is over. The reminder is the rule `perceptions-owed` ([shipped](../guidance/.rules/perceptions-owed.md)). Its header holds the condition:

```
fact: stage.unperceived(principal, supporting) > 0
```

To be reminded only for principal characters, copy it to `files/.rules/perceptions-owed.md` and change that line to:

```
fact: stage.unperceived(principal) > 0
```

The same goes for `perceptions-missing.md`, which reminds the keeper as its next stretch starts. Who is owed a perception at all is written in the rule `perceptions` ([shipped](../guidance/.rules/perceptions.md)), under "For whom": change that, and the agents write them for whom you say.

### Switch off a shipped rule

The rule `engine-silent` tells the GM when nothing has been recorded in the engine lane for a while. To switch it off for every chat, add it to the `stack.off` list of your `files/RPE-global.yml`:

```yaml
stack:
  off: [rules/engine-silent]
```

For one chat only, put the same line in that chat's `RPE.yml`. Take the name out of the list to switch it on again. A rule tied to a file with `needs:` goes off with that file: switch off `rules/perceptions` and `perceptions-owed`, `perceptions-missing`, `memory-owed`, `memory-late`, `memory-scene-end` and `dream-due` go off with it.

### Change what the Author is shown of the characters on stage

At the start of every turn, the Author's briefing has an **On stage** part: views of the characters on stage, from the cast's records. Which views, of which characters, is the `on_stage_views` list in the header of `briefing.md` ([shipped](../guidance/.prompts/briefing.md)):

```
on_stage_views:
  - history-outline:principal
  - imported-outline:supporting
```

As shipped, that is the history of each principal character on stage, newest first up to a size (`cast.outlineTokens`) with the earlier entries counted, and a list, by name and size, of the old mind files of each supporting one that were carried from the previous build and are not yet filed. Their whole forms are the views `history` and `imported`. A name alone (`history`) gives that view of everyone on stage the cast holds; a name and a casting (`history:principal`) gives it of those cast so (`principal`, `supporting` or `extra`).

To be shown the whole history of principal and supporting characters, what is on a principal's mind now, and the old mind files word for word, copy `files/defaults/.prompts/briefing.md` to `files/.prompts/briefing.md` and change the list to:

```
on_stage_views:
  - history:principal
  - history:supporting
  - mind:principal
  - imported:supporting
```

The views it can name are the cast's: `base`, `growth`, `mind`, `what-comes-to-mind`, `relationships:present`, `unprocessed-perceptions`, `imported`, `game-side`, `history`, `history-outline` and `imported-outline`, each laid out by its own file in `.prompts/` (`guidance/.prompts/cast-mind.md` for `mind`, and so on). A name that is none of these is passed over. Take a name out and that view is no longer given. The cast has one more view, `outline`: the rest of a character's record in outline, written for the agent that plays the character, which `guidance/.agents/character.md` gives it. Its lines name `self_read`, the tool only that agent holds; the Author reads the same record with `cast_query`.

A definition's own `cast:self(…)` takes five more, which are for a character's own agent: `perceived-since`, what has reached it since the stretch its session goes on from, or, on its first stretch, all it has perceived and not yet taken in (`guidance/.prompts/cast-perceived-since.md`); `present`, who is with it now, as it can see them, a stranger by what can be seen of them (`guidance/.prompts/cast-present.md`); `take-in`, what waits for it as work (`guidance/.prompts/cast-take-in.md`); `unprocessed-perceptions[<from>..<to>]`, the perceptions from one id to another that it has still not taken in; and `imported[<name>]`, one of its old mind files. The shipped character definition hands it `perceived-since` and `present` at every stretch, names `take-in` under `purposes:`, for a start `for: take-in`, and hands the last two to instances of itself.
