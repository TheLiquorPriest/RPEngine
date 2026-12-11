# How behaviour lives in files

Everything that decides how RPE's agents behave is written in plain files. How a turn is run, who writes the reply, when a reminder is owed, what a tool is said to do: each is in a file you can read, copy and change. The code supplies tools, records, dice and arithmetic. It does not decide what an agent does.

So to change what the agents do, change a file. The next turn reads it.

## Where the files are

The files are under `files/` in RPE's data folder (see [Install](install.md#the-data-folder)). You can edit them in any editor, keep them under git, or use the **Files** page.

There are four levels, from far to near:

| Level | Folder | What it is |
|---|---|---|
| Shipped | `files/defaults/` | Every file RPE ships. Read-only, and laid out again at every start, so an update's defaults arrive by themselves. Read and copy from it. |
| Yours | `files/` | Your own files for every chat: `.agents/`, `.profiles/`, `.rules/`, `.skills/`, `.workflows/`, `.prompts/`, `.tools/` and the rest, under the same names as the shipped ones. |
| A character's | `files/chats/<character>-<id>/` | Your files for every chat with one character or group: `AGENTS.md`, `agents/`, `rules/`, `skills/`, `workflows/`, and its config file `RPE.yml`, the settings for every chat of that character. The folder is named for the character in lower-case letters, digits and hyphens, then a dash and the first eight letters and digits of its id; a character renamed later keeps its folder. |
| A chat's | `files/chats/<character>-<id>/<chat>-<id>/` | Your files for one chat (`agents/`, `rules/`, `skills/`, `workflows/`, `hooks/`, and a prompt part in `prompts/` or a tool's description in `tools/` for this chat alone), and its config file `RPE.yml`. Named the same way, for the chat. |

The shipped files come from this repository's `guidance/` folder and from the harness's own. The instruction files in `guidance/chat-defaults/` are laid at the root of `files/defaults/`, beside `ALL-AGENTS.md`, and its workflows in `files/defaults/workflows/`.

**A file at a nearer level replaces the file of the same name at a farther one.** Your `files/.rules/improvising.md` replaces the shipped one, and a chat's `rules/improvising.md` replaces yours for that chat. Two things layer across levels instead of replacing: `AGENTS.md` (the `stack.layered` list in `guidance/RPE-global.yml`), where a character's and a chat's both apply, and an agent's own folder files — YAML files override key by key across levels, and `<name>.md` in an agent's folder lays your own words after ours from every level that has one, farther first.

**A shipped file can be switched off** without replacing it: name it in the `stack.off` list of your `files/RPE-global.yml`, or of a chat's `RPE.yml`. An instruction file is named by its own name (`WORLD`); anything else by its folder and name (`rules/perceptions-owed`, `workflows/swipe`). "Delete" on a shipped file in the Files page writes that entry for you.

**Updates and files that moved.** When an update changes a shipped file you have replaced — an instruction file, rule, skill, workflow, prompt part, tool description, or a markdown part of an agent's folder (`identity.md`, `system-prompt.md`, `play.md` and the rest) — your file is kept and waits under **Updates under your own files** on the Files page, which shows the difference and offers to merge it. An agent folder's YAML files (`agent.yml`, `config.yml`, `context.yml`, `tools.yml`, `permissions.yml`, `skills.yml`) and your own additive `<name>.md` never wait: your keys stand over ours key by key while our new keys and prose updates arrive beneath them.

Whole-file agent definitions from earlier builds (`<name>.md` with a YAML header) continue to run as they stand until you split them with **Split into its own files** or **Bring all up to date** on the Files or Agents page (or **Bring the files up to date** at the first-message gate in a chat). When an update moves a shipped file or renames a definition, skill, window, tool family, source kind or argument, `guidance/moves/rpe.yml` (`files/defaults/moves/rpe.yml`) maps every old name to its new one — `author-assistant` to `co-writer`, `gm-assistant` to `co-gm`, `skills/campfire` to `skills/table`, `rules/consent` to `rules/improvising`, `SWIPE.md` to `workflows/swipe.md`, `DELETE.md` to `workflows/delete.md`, `invented` to `improvised`, and `near` naming someone to `beside` — so existing files, settings, standing sessions and working folders keep working until you choose to carry them ([Shipped files that moved](USER-GUIDE.md#shipped-files-that-moved)).

## The kinds of file

### Instruction files

Plain markdown, with no header. Each agent reads the ones its `context.yml` (`reads:`) names, in this order, general first:

1. `ALL-AGENTS.md`: for every agent. ([shipped](../guidance/ALL-AGENTS.md))
2. The rules that are always on (see below).
3. `AGENTS.md`: the character's, then the chat's. None ships; write one to speak to the agents of one character or chat. As shipped, every agent reads it except the narrator (which reads `WRITING.md` alone), the reader, and Build's five model jobs (which read no instruction file).
4. `WORLD.md`, `SIMULATION.md` and `WRITING.md`: this story's world, how its game side is run, and how its reply is written.
5. The agent's own definition (its markdown parts from its folder, in order: `identity.md`, `system-prompt.md` or the scenario's part, and any `<name>.md` you added).
6. `TURN.md` and `PRESET.md`: how a turn is run, and how the preset's prompt is used. As shipped, the standing Author reads both; `TURN.md` holds what holds on every turn (who in the company owns what, how they speak to one another, the windows they share), while how each kind of turn is played is a workflow the Author chooses from the list in its opening (below).
7. For the turn at hand: each workflow whose `situations:` the turn holds (`workflows/swipe.md` on a swipe or a regenerate, `workflows/delete.md` when turns were deleted since the last one, and the rest), named in the Author's turn start (or handed whole to the briefing for a lead kept as a whole file from an earlier build), alongside any files the `stack.added` list of your config adds for that situation, which ships empty. They are read with `TURN.md`, not in place of it.

The turn's process is written in `TURN.md` ([shipped](../guidance/chat-defaults/TURN.md)) and in the workflows ([shipped](../guidance/chat-defaults/workflows/)). Change them and the turn runs differently.

### Workflows

A workflow is a turn's instructions for one way of running it, or for one kind of turn, in a file of its own, `<name>.md`: in `.workflows/` among yours, in `workflows/` in a character's or a chat's folder, and in `workflows/` among the shipped files. The nearest file of a name is in force. Its header says how it reaches the Author:

- `when:`, one line on when it fits. Every workflow with one is listed in the Author's opening with that line and its phases; the Author chooses one for the turn, loads it with the tool `workflow`, and marks each phase with the same tool as it enters it. The composer's **Depth** offers these by name, each with its `when:` line, and the player's pick is told to the Author at the turn's start. Shipped: `line`, `scene`, `production` ([shipped](../guidance/chat-defaults/workflows/production.md)), `skip` and `ruling` ([How a turn is played](USER-GUIDE.md#how-a-turn-is-played)). The three depths an earlier update shipped (`direct`, `assisted` and `full`) and the skill `sandbox` are withdrawn; a copy of yours stays yours, and the Files page lists it with the shipped files its parts went to ([Shipped files that moved](USER-GUIDE.md#shipped-files-that-moved)).
- `phases:`, its phases in order, each a name and one line, or a name with a `line:` and the `skills:` it gives the Author whole as it is entered (`scene`, `production` and `skip` give `outline` on entering `plan`, and `production` and `skip` give `table` on entering `play`).
- `situations:`, the situations for which the workflow reaches the Author automatically: the kind of turn (`swipe`, `regenerate`, `continue`, `impersonate`), what happened since the last (`edit`, `delete`, `unplayed`, `restacked`, `saved-differs`, `cut-short`, `migrated`), and those RPE names for a turn (`group`, `request`, `prefill`, `no-premise`, `base-older`, `growth`, and `revise` in a revision of a past turn). Shipped: one for each turn that is not an ordinary one, from `swipe` and `delete` to `growth`, and `revise`, which has no `when:` and is never chosen, only handed ([Revising a past turn](USER-GUIDE.md#revising-a-past-turn)).
- `modes:`, in the workflow `swipe` alone: the ways a swipe can be played, which the composer's **Swipe** offers (`another-telling` and `afresh`).

A workflow is switched off as any file, by `workflows/<name>`, and a rule's `needs:` can name one. The Turn page and Live show the workflow the Author chose, each phase it entered, and each workflow handed for a situation.

### Rules

A rule is a file in `.rules/` (yours and the shipped ones) or `rules/` (a character's or a chat's), with a header and a text. A rule is one of two kinds:

- **Always on.** Its text is part of the instructions of the agents its header names (`agents:`). `guidance/.rules/improvising.md` and `guidance/.rules/perceptions.md` are of this kind.
- **Triggered.** Its header adds a condition. It costs nothing until the condition holds; then its text is put in front of the agent. A condition is a moment (`at:`: `turn-start`, `run-start` and `run-end` — as a run of the agent, a standing session's piece among them, begins and ends — `before-compaction`, or `after-message`, which is after each message of the agent that made tool calls), alone or with a fact drawn from the records (`fact:`); a pattern in what the agent writes (`condition:`); a yes-or-no question a small model or a classifier (`rules.classifier.connection`) answers (`question:`); or a count of turns (`every:`). `repeat:` says how often it may fire, once per turn unless it says otherwise. `needs:` ties it to another file: while that file is off, so is the rule. A rule's `skills:` puts those skills before the agent when it fires. The example `rule-fields.md` in `.rules/examples/` names every field a rule's header takes.

A fact is a plain count from the records, such as who was on stage this turn and has no perception recorded, or whether a session's window has passed its size threshold (`window.over`). It takes no side. The rule's header says what counts.

All 32 shipped rules in force (`agents:` in each header says whom it is for):

| Rule | What it does |
|---|---|
| `guidance/.rules/improvising.md` | Always on for the company: how anything is made up — look before making, let lore guide what it does not define, and record what is made in the world as well as in the story. Replaces the retired `consent` and `unsourced` rules. |
| `guidance/.rules/character/improvising.md` | Always on for `character`: the improvising rule in a person's own terms — what they know, what they may say of their own past, and what they do when they do not know. |
| `guidance/.rules/ensemble/improvising.md` | Always on for `ensemble`: the same, for each person a group plays. |
| `guidance/.rules/assistant/improvising.md` | Always on for `assistant`: adds nothing to the user's story or world without the user's word. |
| `guidance/.rules/improvising-bounds.md` | Once per session at `run-start` when `improvise.set > 0`: lays this chat's own `improvise.*` bounds before the Author, heads and staff where you changed any box from its default. |
| `guidance/.rules/raised.md` | Tells the Author (`raised.waiting > 0`), once the reply's draft stands and before release, when something raised to the Co-writer has not been weighed, or something a person took on waits on the Author's word. |
| `guidance/.rules/owed.md` | Reminds the Author (`turn.owed.untold > 0`) when a turn closed with owed post-reply work still untold to the keeper, the Clerk or the director. |
| `guidance/.rules/carried.md` | Tells `character` or `ensemble` (`scene.opened.carried > 0`) when a scene opens with people its person carries something toward, so it goes over what it carries before speaking. |
| `guidance/.rules/window-size.md` | Tells any session (`window.over > 0`), once in a turn, when what it holds has passed its definition's `sizes.tellTokens`, listing its largest things so it can tidy its window. Replaces the retired `window-open`, `window-heavy` and `window-working` rules. |
| `guidance/.rules/perceptions.md` | Always on for `keeper` and `director`: why perceptions matter, who gets one, what goes in it, what is kept from a person, who writes it and when (the keeper after reply, a referee for a table off stage), and that it reaches its character at its next piece without waking it. |
| `guidance/.rules/perceptions-owed.md` | Reminds the keeper, as a piece of its work ends, when someone on stage has no perception for this turn. |
| `guidance/.rules/perceptions-missing.md` | Tells the keeper, as a piece of its work starts, when someone on stage in an earlier turn has no perception for it, naming each such turn by its message, its story time and its place. |
| `guidance/.rules/memory-owed.md` | Reminds the keeper, as a piece of its work ends, when a principal on stage this turn holds perceptions the session that plays it has not taken in, with how many and how large they are, and which session plays each. |
| `guidance/.rules/memory-late.md` | Tells the keeper, as a piece of its work starts, when a principal has held such perceptions for as many turns as its header says (one, as shipped). |
| `guidance/.rules/memory-scene-end.md` | Tells the keeper, as a piece of its work starts, when a scene has closed and a principal or a supporting character still holds perceptions of it that the session that plays it has not taken in. |
| `guidance/.rules/history-owed.md` | Reminds the keeper, as a piece of its work ends, when the turn closed a scene and a principal who was in it has no entry in their history for it. |
| `guidance/.rules/dream-due.md` | Reminds the keeper, as a piece of its work ends, when a principal has begun a sleep, or lived the story hours of `cast.dreamAfterHours`, since it last dreamt. |
| `guidance/.rules/base-lacking.md` | Tells the keeper, as a piece of its work starts, when a principal or a supporting character on stage has a base that lacks one or more of its six parts, naming who and which parts. |
| `guidance/.rules/style-at-hand.md` | Tells `character` or `ensemble`, once in the session's life, that the teller's guidance on how the story is written is at hand in its window, and that the parts on how people speak are read whole before its first words. |
| `guidance/.rules/engine-silent.md` | Tells the Clerk, as a piece of its work starts, when nothing has been recorded in the engine lane for six turns. |
| `guidance/.rules/aboard.md` | While someone in the scene is aboard a vehicle, puts the skill `vehicles` before `gm`, `co-gm` and `director` at the start of each of their runs. |
| `guidance/.rules/fight-open.md` | While a fight is under way in the chat's world, puts the skill `combat` before `gm`, `co-gm` and `director` at the start of each of their runs. |
| `guidance/.rules/history-leaving.md` | Warns the keeper, as a piece of its work starts, when messages are about to leave the prompt and the story record does not cover them, so that what they hold is recorded before they go. |
| `guidance/.rules/intent-owed.md` | Reminds the Author, as the calls of a message come back, when it has written no intent record for the turn and its reply has not gone out; it says too how many turns before went without one. |
| `guidance/.rules/intent-owed-end.md` | The same, as the Author's run is about to end, so that the one more call it is given can write the record; whichever of the two fires first in a run, the other keeps quiet. |
| `guidance/.rules/press-owed.md` | Reminds the Author, as its run is about to end, of each press of one of the world's actions you made from a panel for this turn that no `act` or `pass_time` has carried out or had refused. |
| `guidance/.rules/growth-waiting.md` | Tells the Author at a turn's start when growth a character's own reflection proposed has waited for its decision for as many turns as its header says (one, as shipped). |
| `guidance/.rules/verse-in-brief.md` | When the Author's call to `write_reply` asks for a song, a poem or a rhyme, holds the call and puts the skill `verse` before the Author, so that the verse's words are in the brief before the narrator tells it. |
| `guidance/.rules/reply-missing.md` | Catches a turn that is about to end without a reply. |
| `guidance/.rules/skills-due.md` | Reminds the Author, once in a turn and as its first calls come back, to read the list of skills against the turn it has just weighed and to load each whose moment the turn holds. |
| `guidance/.rules/skills-at-start.md` | Reminds `co-writer`, `gm`, `co-gm`, `director`, `keeper` and `clerk`, with the first call of each turn's work, to read their task against the skills listed for them and load each whose moment the work holds. |
| `guidance/.rules/save-before-compaction.md` | Gives any session (`agents: all`) the chance to save what matters before its older work is summarized. |

Examples to copy from are in `guidance/.rules/examples/`. Nothing there is in force: `no-player-voice`, `banned-phrases`, `memory-nudge`, `scene-too-long`, `intent-missing`, `turn-unrecorded` and `limits-left` (naming the fact `limits.left`). `TURN.md` is the one home of what `intent-missing` and `turn-unrecorded` remind of.

### Skills

A skill is a folder in `.skills/` with a `SKILL.md`: a name, a description, and a body, and, where it has one, a brief (`brief:`): a few lines of what the skill holds and when its whole text is wanted. Every agent that holds `skill_load` is shown the list of skills in force for it, each by its name and description. A skill switched off is not listed, and one replaced at a nearer level is listed as that file has it. When the list changes during a session, the next start says so and gives the list as it stands. The list is laid out by `files/defaults/.prompts/skills.md`; take it out and no list is given.

An agent loads a skill's body when it needs it (`skill_load`). A skill set to `always` in an agent's `skills.yml` stands whole in its opening on every call; one set to `brief` stands by its brief on every call and loads whole on `skill_load`. As shipped:

- the Author has `scene-craft`, `player-agency` and `prose-craft` always;
- the narrator has `prose-craft` and `voice` always, and `player-agency` in brief; the editor has `prose-craft` always;
- `gm`, `co-gm` (through `_lane.gm`) and `director` have `ruleset-and-sheets` and `places-and-maps` in brief;
- the keeper has `continuity` in brief (and `scene-end` or `chapter-pass` always in those purposes), and the Clerk loads `economy` always when started for `books`;
- `character` and `ensemble` (through `_tier.cast`) have `voice` always.

A workflow's phase can give a skill whole to the Author as it enters it (`outline` in `plan`, `table` in `play`). The shipped skills cover combat, time, weather (`guidance/.skills/weather/SKILL.md`), economy, places and maps, quests, casting, a turn's outline, played tables (`guidance/.skills/table/SKILL.md`, which replaced `campfire`), off-screen life, realities and more: see `guidance/.skills/`. For example, `guidance/.skills/time/SKILL.md` says how to let time pass.

### Agent definitions

Each shipped agent is a **folder** under `guidance/.agents/` (at your levels: `files/.agents/<name>/`, `files/chats/<character>-<id>/agents/<name>/`, and `files/chats/<character>-<id>/<chat>-<id>/agents/<name>/`). Splitting a definition into small files means changing one setting or adding your own note never forks the whole definition or blocks future updates.

There are **21 agent folders** and **5 shared folders** (`_all`, `_tier.head`, `_tier.cast`, `_lane.gm`, `_lane.build`):

- **Six YAML files** hold everything structured (shared folders hold YAML only, never markdown):
  - `agent.yml`: what the agent is (`description`, `tier`, `lane`, `standing`, `hearsAtWork`, `enabled`). `agent.yml` takes no scenario sections, and `tier` and `lane` come from the agent's own folder alone.
  - `config.yml`: what it runs on (`connection`, `model`, `effort`, `toolsAs`, `cacheRetention`, `deferred`, `profile`, `weightyProfile`, `sampling.*`, `limits.*`, `jobs.*`).
  - `context.yml`: what it reads and is laid before it (`reads`, `opening`, `given`, `prompt`, and context `sizes`: `thinkingCrosses`, `tellTokens`, `tellAtSceneEnd`, `compactAtCloseTokens`, `compactAtWorkTokens`).
  - `tools.yml`: which tools are `"held"`, `"reach"` (found via `tool_search`) or `"off"`, and which `families` are `"reach"` or `"out"`.
  - `permissions.yml`: explicit rights — `speak`, `start`, `windows`, `reply` (`mend`, `release`), `sessions` (`read`, `pause`, `stop`, `tidy`), `records` (`world`, `story`, `cast`), and `draw` (`"no"`, `"yes"`, or `"reply"`). Every tool that writes names the right it asks for; closing a right removes those tools from reach.
  - `skills.yml`: how each skill stands before the agent (`"off"`, `"listed"`, `"brief"`, `"always"`, `"when"`, with `"*"` as the catch-all).
- **Markdown parts** (plain prose with no YAML header) hold the agent's instructions: `identity.md`, `system-prompt.md`, scenario-specific parts (`helper.md`, `play.md`, `understudy.md`, `take-in.md`, `table.md`, `deliver.md`, `build-further.md`, `books.md`, `referee.md`, `lore.md`, `told.md`, `bootstrap.md`, and the rest), and your own `<name>.md`, which layers after ours from every level without replacing ours.

**Scenario sections and resolution order.** Every YAML file except `agent.yml` accepts scenario sections that apply only when an agent is run that way:

- `as.<way>`: how the run was started (`session`, `helper`, `fork`, `job`, `job-helper`, `reader`, `talk`);
- `for.<purpose>`: what the run was started for (such as `table`, `asked`, `take-in`, `batch`, `in-order`, `weigh`, `prepare`, `owed`, `referee`, `offscreen`, `lore`, `told`, `ruling`, `spot`, `deliver`, `build-further`, `books`, `map`, `part`, `scene-end`, `chapter`, `known`, `bootstrap`, `tidy`, `mend-turn`);
- `playing.user`: a run of the session that plays your own character (the understudy);
- `session.<key>` (in `config.yml` alone): overrides for one standing session by key.

For any key in a run, the nearest match wins in one order: the narrowest scenario section, then an exact entry over `"*"`, then the nearer level (chat → character → yours → shipped), then the narrower folder (agent's own → `_lane.<lane>` → `_tier.<tier>` → `_all`). A single-key file at a nearer level — for example `files/chats/<character>-<id>/<chat>-<id>/agents/narrator/config.yml` with just `effort: "high"` — overrides only that key, leaving every other key inherited from farther levels. Writing `~` lifts a value or limit. Profile folders (`.profiles/<slug>/` with `profile.yml` and `config.yml` files under `<name>/`, `_lane.<lane>/`, `_tier.<tier>/`, `_all/`) set `connection`, `model` and `effort` across many agents at once.

**Whole-file definitions from earlier builds.** A single-file `<name>.md` with a YAML header at any user level still runs as it stood before this build: it takes the place of our folder for that agent, your settings override what was a setting before, and tools or families listed under `added:` in `guidance/moves/rpe.yml` stay out of its reach unless its own `tools:` names them. Nothing is split until you press **Split into its own files** or **Bring all up to date** on the Files or Agents page, or **Bring the files up to date** at the first-message gate.

**The 21 shipped definitions:**

- **Top (`tier: "top"`):** the **Author** (`guidance/.agents/author/`, standing), leading every turn.
- **Six standing heads (`tier: "head"`):** the **Co-writer** (`guidance/.agents/co-writer/`, lane `story`), keeping the story's shape, arcs, lore and told beats; the **GM** (`guidance/.agents/gm/`, lane `gm`), keeping simulation, rulings, the clock and realities; the **director** (`guidance/.agents/director/`, lane `roleplay`), seating played tables and running life off stage; the **narrator** (`guidance/.agents/narrator/`, lane `reply`), writing the reply's prose in one voice; the **keeper** (`guidance/.agents/keeper/`, lane `record`), settling the story and cast record after reply; and the **Clerk** (`guidance/.agents/clerk/`, lane `gm`), settling the world record, delivering Promises, checking the books and building places further after reply.
- **Cast (`tier: "cast"`, lane `cast`):** a **character** (`guidance/.agents/character/`, standing, one session per principal — and your character's understudy under `playing.user`) and an **ensemble** (`guidance/.agents/ensemble/`, standing, one session per group of supporting characters).
- **Staff (`tier: "staff"`):** the **Co-GM** (`guidance/.agents/co-gm/`, lane `gm`), the GM's second for rulings, spots, deliveries and maps; the **editor** (`guidance/.agents/editor/`, lane `reply`), reading a draft before release; the **historian** (`guidance/.agents/historian/`, lane `record`), **indexer** (`guidance/.agents/indexer/`), **mapper** (`guidance/.agents/mapper/`), and **reader** (`guidance/.agents/reader/`), which answers a question a reading tool was asked with (`tools.reader`) — holding `file_read` and `file_find` so it reads a source past the door a part at a time.
- **Outside the company (`tier: "none"`):** the **assistant** (`guidance/.agents/assistant/`), your own agent on the Assistant page and in jobs you start; and **Build's five model jobs** (`lane: "build"`): Import from lore (`guidance/.agents/build-import-lore/`), Index this text (`guidance/.agents/build-index-text/`), Refine with AI (`guidance/.agents/build-refine/`), Describe a map (`guidance/.agents/build-describe-map/`) and Propose routines (`guidance/.agents/build-propose-routines/`). Each Build job holds the world's reads, `world_propose` and `task`, and writes nothing until you apply its proposals in Build; their briefs live in `guidance/.prompts/build-jobs.md`.

The agent that leads a turn is the setting `turn.lead`. An agent that asks another with `delegate` or `agent_message` gets a long answer as a receipt past `tools.answerReceiptTokens`, and a piece of `task` within `tools.taskReceiptTokens`; any tool answer past **The door** (`results.doorTokens`, 6,000 tokens as shipped) arrives as one line and a short outline with its whole text kept in `cache/results/`.

### Tool descriptions

What each tool is said to do, and what each of its arguments means, is a file in `.tools/`, named after the tool. For example `guidance/.tools/roll.md`. Replace one to change how a tool is described to the agents, for every chat among yours, or for one chat in its own `tools/` folder. [The engine's operations](operations.md) lists them all. A file named after a family of tools (`guidance/.tools/things.md`, `world.md`, `cast.md`, `turn-reads.md`) is that family's guide: how its tools are called, with a worked call. An agent is given it beside the tools of that family it holds, or when `tool_search` finds them; delete it and none is given.

A long description is cut to what a call needs and ends by naming its own guide, `<tool>.guide.md` beside it: every word the description leaves out, by operation or part, with worked calls. An agent reads it whole with `tool_search` and `guide` (a tool's name or a family's) before a call it has not made; it is never in an opening. RPE ships guides for `world_apply`, `world_query`, `cast_query`, `cast_update`, `story_query`, `story_record`, `perceive` and `realities`, which `reality_open` and `travel` name too (`guidance/.tools/world_apply.guide.md` and the rest), and the harness for `delegate`, `prompt`, `lore_read`, `file_write`, `task` and `window` (`files/defaults/.tools/task.guide.md` and the rest).

### Prompt parts

The files in `.prompts/` lay out what the agents are given, and word what RPE answers. They lay facts out; they ask for no behaviour. Replace one, as any shipped file, to change it: among yours for every chat, or in a chat's own `prompts/` folder for that chat alone (the Agents page writes either from what an agent is handed). Among them:

| File | What it holds |
|---|---|
| `guidance/.prompts/start.md` | The standing Author's turn start (`turn:start`): the message, the last reply where needed, what changed since, new or changed lore whole, unchanged lore as lines, and lines with sizes for everything else. |
| `guidance/.prompts/briefing.md` | The full briefing laid before a lead kept as a whole file from an earlier build; its header's `on_stage_views` chooses which views of characters on stage it shows (see the fourth example below). |
| `guidance/.prompts/turn-owed.md`, `guidance/.prompts/turn-staged.md` | What post-reply owed work is laid (`turn:owed(<lane>)` and `turn:staged`): every unrecorded reply oldest first, its outline and tables by name, told beats, what was staged and what a later turn changed. |
| `guidance/.prompts/part-given.md` | What the narrator is laid for each part of a reply (`reply:part(<part>)`): its beats from the outline, each beat's hour, its tables by name, told beats, Promises on its places, how each person speaks and what was played for your character. |
| `guidance/.prompts/company-jobs.md` | The briefs for company jobs: post-reply owed work (`owed_story`, `owed_engine`, `owed_offstage`), delivering a Promise, building a place further, checking the books, going over what is known, and housekeeping. |
| `guidance/.prompts/world-state.md`, `guidance/.prompts/world-promises.md` | The world state, spots (`world:spot`), the GM's due list, and outstanding Promises (`world:promises`). |
| `guidance/.prompts/cast-beat.md`, `guidance/.prompts/cast-carried.md` | The cast view for a beat's named people (`cast:beat`) and what a person carries toward those present when a scene opens (`cast:self(carried)`). |
| `guidance/.prompts/offscreen-due.md` | Who is out of the scene, where, how far their time was played, how your dials play each, and which tables off stage are under way (`offscreen:due`). |
| `guidance/.prompts/reply-contract.md` | How a reply and an intent record are marked, and what ends a run. |
| `guidance/.prompts/delegate-brief.md` | The frame around every brief a helper or sub-agent is sent. |
| `guidance/.prompts/compaction.md` | What a summary of a session's earlier work keeps and drops. |
| `guidance/.prompts/notices.md` | Every notice an agent or the chat can be shown. |
| `guidance/.prompts/engine-answers.md`, `guidance/.prompts/cast-answers.md`, `guidance/.prompts/story-answers.md`, `guidance/.prompts/lore-answers.md`, `guidance/.prompts/map-answers.md` | The sentences the engine's, cast's, story record's, lore's and map's tools answer agents with. |
| `guidance/.prompts/lore-map.md`, `guidance/.prompts/activated-lore.md`, `guidance/.prompts/turn-lore.md` | The lore map, the scene's list of activated lore (`ACTIVATED-LORE.md`), and a turn folder's `active-wi-content.md`. |
| `guidance/.prompts/reply-errors.md`, `guidance/.prompts/turn-errors.md` | Plain lines shown when a turn ends without a reply, cannot be played, is stopped, or is held past `reply.wholeHoldSeconds`. |
| `guidance/.prompts/progress.md` | Progress lines and thinking headings shown in the chat's thinking block while a turn runs (`progress.thinking`). |
| `guidance/.prompts/play-answers.md`, `guidance/.prompts/request-answers.md` | What the Play page's panels show when a press cannot be carried out, kept or taken back. |
| `guidance/.prompts/build-jobs.md`, `guidance/.prompts/cast-jobs.md`, `guidance/.prompts/cast-take-in.md` | Briefs and layouts for Build's model jobs and the Cast page's jobs (taking in perceptions, weighing what is carried, preparing the understudy). |
| `guidance/.prompts/history-*.md` | Sentences the engine writes into what agents and you read: refusals (`history-refusals.md`), lint (`history-lint.md`), the player's journal (`history-journal.md`), money (`history-money.md`), organizations (`history-orgs.md`), the narrator (`history-narrator.md`), fights, actions, vehicles, routines and single words. |

A chat with no world plays on a blank world. Its clock starts at a date nobody set, so no date is shown until a change in the story sets the clock to a date and a time. Memories are still timed, and fade all the same. The `time` skill tells the agents how a date is set.

### Notes, and what the agents may write

The agents read your files and never write them. They write their notes in the chat's `persistent-workspace/` folder, their lasting working files in its `workspace/` folder, and their working files in the turn's folder; a job, which has no turn, writes its working files in its session's `scratch/` folder, where the pieces of a job split among instances share their notes. Notes follow the turn: a swipe or a deleted turn takes back that turn's notes, and your own edits to notes are kept. The workspace does not follow the turn: what is written in `workspace/` stays through swipes, deleted turns and sessions until you delete it. When an agent thinks one of your files should change, it files a suggestion, which you accept, edit or dismiss on the Files page.

## Four examples

### Hand the prose to the narrator

As shipped, who writes a reply is the Author's call, reply by reply, and the workflow it plays mostly decides it: in `line` the trusted character writes its own words, and nothing else; in `ruling` the Author writes the answer; in `scene` the Author writes it from the outline when it can hold it in one piece, and hands it to the narrator when it is long or the turn's working has grown large; in `production` and `skip` the narrator writes it, a part at a time, with the Author directing, and the editor reads it before it goes. Wherever this chat's notes on writing ask for a separate voice or a different model for the prose, the narrator writes it. That is written in `WRITING.md` ([shipped](../guidance/chat-defaults/WRITING.md)), under "For the Author: who writes".

A reply written a part at a time goes into the turn's draft through `write_reply`, each part under its name and naming the `beats` it tells. The Author reads the draft, has a part written again in its place, or mends a part with `reply_edit`; the editor mends a part in place the same way where its brief asks. `reply_release` sends the draft out (whole, or part by part when `reply.releaseParts` is on). How the parts are joined is `reply.partsJoin`, and how many parts may be written at once is `reply.partsAtOnce`. The narrator is a standing session: it keeps the chat's voice, and the names it gave things, from reply to reply.

To have the narrator write every reply of one chat:

1. Copy `files/defaults/WRITING.md` into the chat's folder, `files/chats/<character>-<id>/<chat>-<id>/WRITING.md`.
2. Under "This chat's notes on writing", write: "Use a separate voice for the prose: hand every reply to the narrator."

For every chat, put the copy in `files/` instead, or change the list of who writes under "For the Author: who writes" itself.

To give the narrator another connection, model or effort across all chats, write only the keys you want to change in `files/.agents/narrator/config.yml` (or set them on the Agents page, which writes the same file):

```yaml
connection: "prose"
effort: "high"
```

Every other key of `guidance/.agents/narrator/config.yml` and `_all/config.yml` stays inherited, and updates to the narrator's prose parts arrive untouched. You can also give its session a profile of its own (`standing.narrator.profile`, [A session's own profile](settings.md#a-sessions-own-profile)), or set `session.narrator.profile` in `config.yml`.

### Change when perceptions are owed

As a piece of the keeper's work ends, the keeper is reminded of each principal and supporting character who was on stage and has no perception recorded, so that it writes them before its work on the turn is over. The reminder is the rule `perceptions-owed` ([shipped](../guidance/.rules/perceptions-owed.md)). Its header holds the condition:

```
fact: stage.unperceived(principal, supporting) > 0
```

To be reminded only for principal characters, copy it to `files/.rules/perceptions-owed.md` and change that line to:

```
fact: stage.unperceived(principal) > 0
```

The same goes for `perceptions-missing.md`, which reminds the keeper as its next piece starts. Who is owed a perception at all is written in the rule `perceptions` ([shipped](../guidance/.rules/perceptions.md)), under "For whom": change that, and the agents write them for whom you say.

### Switch off a shipped rule

The rule `engine-silent` tells the Clerk when nothing has been recorded in the engine lane for a while. To switch it off for every chat, add it to the `stack.off` list of your `files/RPE-global.yml`:

```yaml
stack:
  off: [rules/engine-silent]
```

For one chat only, put the same line in that chat's `RPE.yml`. Take the name out of the list to switch it on again. A rule tied to a file with `needs:` goes off with that file: switch off `rules/perceptions` and `perceptions-owed`, `perceptions-missing`, `memory-owed`, `memory-late`, `memory-scene-end` and `dream-due` go off with it.

### Change what an agent is shown of the characters on stage

The standing Author starts each turn from `guidance/.prompts/start.md` (`turn:start`) and opens a beat's or character's record when it needs it (`cast_query`, `cast:beat`). For a lead kept as a whole file from an earlier build, its briefing (`guidance/.prompts/briefing.md`) has an **On stage** part governed by `on_stage_views` in its header:

```
on_stage_views:
  - history-outline:principal
  - imported-outline:supporting
```

As shipped, that is the history of each principal character on stage, newest first up to a size (`cast.outlineTokens`) with the earlier entries counted, and a list, by name and size, of the old mind files of each supporting one carried from the previous build and not yet filed. Their whole forms are `history` and `imported`. A name alone (`history`) gives that view of everyone on stage the cast holds; a name and a casting (`history:principal`) gives it of those cast so (`principal`, `supporting` or `extra`).

To show the whole history of principal and supporting characters, what is on a principal's mind now, and the old mind files word for word, copy `files/defaults/.prompts/briefing.md` to `files/.prompts/briefing.md` and change the list to:

```
on_stage_views:
  - history:principal
  - history:supporting
  - mind:principal
  - imported:supporting
```

The views it can name are the cast's: `base`, `growth`, `mind`, `what-comes-to-mind`, `relationships:present`, `unprocessed-perceptions`, `imported`, `game-side`, `history`, `history-outline` and `imported-outline`, each laid out by its own file in `.prompts/` (`guidance/.prompts/cast-mind.md` for `mind`, and so on). A name that is none of these is passed over. The cast has one more view, `outline`: the rest of a character's record in outline, written for the agent that plays the character, which `guidance/.agents/character/context.yml` gives it at its first piece.

A character folder's `context.yml` (`cast:self(…)`) takes six more views for a character's own session: `perceived-since` (`guidance/.prompts/cast-perceived-since.md`), `present` (`guidance/.prompts/cast-present.md`), `carried` (`guidance/.prompts/cast-carried.md`, laid when a scene opens with people the character carries plans or regards toward), `take-in` (`guidance/.prompts/cast-take-in.md`, laid under `for: take-in` and `for: in-order`), `unprocessed-perceptions[<from>..<to>]`, and `imported[<name>]`. To turn one off or change when it is laid, put only that key in `files/.agents/character/context.yml`:

```yaml
given:
  "cast:self(carried)": "off"
```
