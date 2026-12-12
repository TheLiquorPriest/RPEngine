# RPE user guide

This guide is for two kinds of people: players, who want to chat in a world that remembers, and authors, who build those worlds. It follows the order you meet RPE in: a chat first, then its pages, then building worlds and running RPE. If you only want to play, read the first part and dip into the rest when you need it. To install RPE, start with the [README](../README.md) and [Install and run RPE](install.md).

- [How RPE works](#how-rpe-works)
- **Playing:** [Playing in a chat](#playing-in-a-chat) · [The Play page](#the-play-page) · [Time, needs and routines](#time-needs-and-routines) · [Off-screen life](#off-screen-life) · [Realities](#realities) · [Realism](#realism) · [How checks are decided](#how-checks-are-decided) · [Swipes, edits, deletes and branches](#swipes-edits-deletes-and-branches) · [Revising a past turn](#revising-a-past-turn)
- **The story and what feeds it:** [The world's record, and who may see what](#the-worlds-record-and-who-may-see-what) · [The GM page](#the-gm-page) · [Lore](#lore) · [The prompt and its map](#the-prompt-and-its-map)
- **The agents:** [How a turn is played](#how-a-turn-is-played) · [Files, agents, rules and skills](#files-agents-rules-and-skills) · [Models and connections](#models-and-connections) · [Jobs and sessions](#jobs-and-sessions) · [The company's sessions](#the-companys-sessions) · [Characters' own sessions](#characters-own-sessions)
- **Building:** [Authoring](#authoring)
- **Running RPE:** [Settings, storage and the runtime](#settings-storage-and-the-runtime) · [What is not in this build](#what-is-not-in-this-build) · [When something is wrong](#when-something-is-wrong)

## How RPE works

You chat in Lumiverse as you always do. A chat whose connection is "RPE" is played by RPE's agents, and RPE keeps a record of the story and of the world beside the chat, turn by turn.

**The company.** A turn is played by a company of agents, each defined as a folder of small files:

- **The Author** (`author`) leads every turn as a standing session of the chat. It keeps its plans in `author/notebook` (its part `course` holds where the story is going) and `author/scene`, starts each turn from a compact `turn:start` (rather than the full prompt and briefing every turn), weighs what you want, chooses how the turn is played, brings in the lanes it needs, and answers for every word you are shown.
- **The six standing lane heads** each keep an area of their own across turns as a standing session of the chat, going on from their own earlier work and told only what changed in their area since their last piece ([The company's sessions](#the-companys-sessions)):
  - **The Co-writer** (`co-writer`, Story lane) keeps the story's shape, arcs, threads, lore and told beats (`plot` and `told`), weighs improvised things raised to it, and handles objections.
  - **The game master (GM)** (`gm`, Simulation lane) keeps the world: rulings, dice and rolls, spots, the clock, weather, trials (`gm/table` and `sandbox`) and other realities, seconded by its helper **Co-GM** (`co-gm`).
  - **The director** (`director`, Roleplay lane) seats played tables in `play/<name>` windows, referees beats through its helpers, and runs life off stage (`director/tables`).
  - **The narrator** (`narrator`, Reply lane) writes the prose of the reply in one voice from turn to turn, a part at a time via `write_reply` with `beats`, seconded by the **editor** (`editor`).
  - **The keeper** (`keeper`, Record lane) settles the story and cast record after a reply goes out (`record/continuity` and `record/cast`), records perceptions, and runs cast upkeep.
  - **The Clerk** (`clerk`, Simulation lane) settles the world's record after a reply goes out (`clerk/desk`), delivers **Promises**, checks the books, and builds places further in the background.
- **The cast.** Each principal character is played by a standing session of its own (`character`), in its own mind and voice, which lasts as long as the chat and remembers what it lived. The supporting characters of one group share one standing session, an **ensemble** (`ensemble`), which plays each of them as themselves. Your own character can be played by an **understudy** (a `character` session run under `playing.user`, governed by `cast.understudy`). An extra has no session ([Characters' own sessions](#characters-own-sessions)).
- **The staff** are started for one piece of work and are gone after it: the **Co-GM** (`co-gm`), the **editor** (`editor`), the **historian** (`historian`), the **indexer** (`indexer`), the **mapper** (`mapper`) and the **reader** (`reader`), which answers a question about a long text: an agent that wants one thing out of a lore entry, a stretch of the chat, a file or a record asks its reading tool with `question`, a reader reads it (a part at a time when past **The door**), and only the answer goes back. Outside the company stand the **assistant** (`assistant`) and Build's five model jobs.

Each standing session keeps what it works on in its own standing window that the others read, and a turn's work lives in shared windows of the turn: `outline`, `reply`, `play/<name>` for played tables (with `play/<name>/<name>` inside for a knot or aside), `sandbox` (the GM's rulings and each beat's hour) and `told` (settled told beats). **Live** shows them all at work, by lane and by session; **Sessions** and **Storage** list the sessions that last with the chat.

How each agent behaves is written in plain files you can read and change, not fixed in code (see [Files, agents, rules and skills](#files-agents-rules-and-skills)).

**A turn.**

1. **You act.** You send a message, swipe, regenerate or continue a reply, or press something in the play views that plays at once.
2. **Lumiverse builds the prompt** from your preset, character, lore and history, as it does for any chat. RPE's extension leaves the history beyond your window out of it: the latest 40 messages stay (**History window**, `history.window`), and **History window in tokens** (`history.windowTokens`, unset as shipped) can also cap the kept covered history in tokens against the lead's model.
3. **The Author wakes at its start.** A standing Author receives `turn:start` (laid by `.prompts/start.md`): your message and how it came, the last reply if no longer in its window, one line for each change since its last piece (what each lane ended its last owed work with, what earlier turns still owe, edits, deletes or swipes with their workflows), how far the understudy goes, any changed settings that bear on the turn, lore entries that are new or changed this turn whole (every other active entry as one line with its index summary and the Author's note), and lines with sizes for everything else it can open when needed. (A lead kept as a whole file from an earlier build receives the full prompt and `briefing.md` as before.)
4. **Intent first, then the company works.** The Author weighs what you want before it decides anything, writes a short intent record, chooses a workflow (or follows the one you picked in **Depth**), and works with the lane heads and cast. Every tool answer past **The door** (`results.doorTokens`, 6,000 tokens as shipped) arrives as one line and a short outline while the whole is kept in `cache/results/` for `file_read`, `question`, `into` or `whole: true`. Every writing tool checks its explicit right in `permissions.yml`; how deep agents may start agents and how many work at once are settings (`limits.turn.depth`, `limits.turn.agentsAtOnce`, and `limits.chat.agentsAtOnce`, 16 as shipped), and an agent waiting on another holds no place meanwhile.
5. **The reply goes out as soon as the telling is ready.** The narrator (or the Author, or a trusted character in `line`) writes parts into the `reply` window via `write_reply` with `beats`. `reply.partsAtOnce` (1 as shipped) sets whether parts are written one at a time in one voice or several at once; `reply.releaseParts` (off as shipped) lets the Author release finished parts in order before the whole reply is done. When streaming is off and a turn runs past **A reply asked for whole: how long the chat is held** (`reply.wholeHoldSeconds`, 540 seconds as shipped), RPE ends the generation with a notice line (and any released parts) while the turn keeps running, and **Go on** on the Turn page brings the reply. Whoever writes the telling — the narrator, the Author or a character — is bound by `secrets.narrator.knowledge` and `secrets.narrator.secrets`.
6. **Post-reply owed work settles without holding the chat.** Once the reply is released, your chat is free. The Author hands what the turn owes to the **keeper** (story record, cast perceptions, what landed otherwise, memory take-in), the **Clerk** (world record, delivering Promises, building places further) and the **director** (life off stage). Their owed pieces run in the background, resume automatically after a restart, and never block your next message unless you choose to wait (`turn.onNextMessage`: `ask`, `wait` or `go on`).

**Two lanes.** Every change RPE records is marked with its lane. The **story** lane holds beats, threads, arcs, the scene, perceptions and what characters remember and feel. The **engine** lane holds time, places and positions, what people wear, carry and own, money, stats and conditions, quests' stages, rolls, rulings, trials and Promises. When the two disagree, the story is what happened, and the record is brought in line with it.

**The world's rules advise.** The engine applies what an agent records and reports anything that does not add up: a sum that does not balance, a thing in two places, a requirement not met. The report goes to the agent, stays listed as unsettled, and shows on the turn's page. How binding the rules are is written in `SIMULATION.md`, which you can change. RPE refuses only what it cannot use: a name that is nothing it knows, or input it cannot read.

**The record follows the chat.** Each change belongs to the turn that made it, so a swipe, an edit, a deleted message or a branch takes RPE's record with the story (see [Swipes, edits, deletes and branches](#swipes-edits-deletes-and-branches)).

**A world is optional.** A world is a setting RPE keeps in its own database: places, people, belongings, money, rules and a calendar ([Worlds in RPE](world.md)). Attach one to a chat and RPE settles what rules should settle. A chat with no world plays on a blank world, which the agents fill as the story goes.

### How a turn is played

The Author plays a turn in one of five ways, each a [workflow](#workflows) it loads and follows phase by phase. Which, it judges by what the reply carries for the story:

- **`line`**: the reply is one character's words and nothing else, and that character is trusted to say them. The Author lets the character's own session write the reply's part from what its person perceives of the moment, reads their words as you will read them, and releases them. It is played only with a character you trusted on its sheet ([Cast](#cast)), and only while **Trusted characters may answer as the reply** (`cast.line`) is on, as it is as shipped.
- **`scene`**: the moment goes on, and something in it must be right (a fact, a ruling, a roll, the lore, what one or two people would truly say), with no choice at stake that the story will carry. The Author plans what must be right with whoever holds it (entering `plan` gives the skill `outline`), writes the reply itself or hands it to the narrator, and releases it.
- **`production`**: the story turns on this reply: a choice that will be carried, several people acting at once, a contest, a scene opened or closed, or a secret moved. The Author plans the outline with the Co-writer and GM (`plan` gives `outline`); the director seats and plays the beats at tables (`play` gives `table`), the GM rules what is ruled, the Co-writer settles told beats, and the narrator writes the parts (`write_reply` with `beats`) while the editor reads the draft before release.
- **`skip`**: time passes, in your message or by a Timelapse. The GM tries the span and the Co-writer weighs it (`plan` gives `outline`); the clock moves beat by beat while stretches that matter are played at tables at their own hours (`play` gives `table`) and stretches that only pass are told; the narrator tells the span and the arrival.
- **`ruling`**: you step out of the story to ask a rule, a number, or what your character would know. The Author asks the GM or Co-writer, or answers from the record, out of character and without giving a secret away. Nothing is outlined or recorded.

**The outline.** In `scene`, `production` and `skip`, the Author writes the turn's outline in the `outline` window (named by `turn.outlineWindow`), one part per beat (`b01`, `b02`…, and `end`). Each beat names its people by key (`@character:<id>`, `@ensemble:<group>`) and opens with its mark: `told`, `asked`, `campfire`, `tabletop` or `ruled`, with `weighty` added for a table that carries much (a window made with `weighty: true`, which can run cast sessions on `for.table.weightyProfile`). A choice of a principal's is never settled for them. The Author locks the outline, and every lane works from it; where play goes otherwise, the Author amends the beat with its reason and never forces a character back to what it planned.

**Played tables.** Beats marked to be played are run by the **director** (or one of its referee helpers) in a turn window `play/<name>`, using the skill `table` (which replaced `campfire`). Round by round, the referee says into the table what those present perceive (`say` with `hear` naming whom to wake); each character's session answers with what its person says, attempts and shows of what they feel, reading its own spot via `look` (bound by grid line-of-sight and visibility rules) inside the table's `trial`. Private whispers or small side conversations take place in nested windows (`play/<name>/<name>`) for knots or asides, so nobody outside them hears them. Each character's session plays from its own record and never sees the telling; your own character is played there only as far as `cast.understudy` allows. When the table ends, `perceive` with `table` records what reached every member in one call while keeping asides private.

**The editor's read and release.** In `production`, and in a `skip` that carried much, the editor reads the draft before release against the outline, the tables, the chat's style and what each person knows. The Author mends what it found or asks the narrator to rewrite a part, releases the reply, and hands off post-reply owed work to the keeper, Clerk and director.

**Choosing it yourself.** The composer's **Depth** offers the same five, each with its line on when it fits ([The composer](#the-composer-depth-and-swipe)). A turn that is not an ordinary one (a swipe, an edit, a deletion and the rest) brings the workflow written for its situation as well.

## Playing in a chat

### Switching a chat to RPE

In Lumiverse, open a chat and choose the connection "RPE" for it, which `rpe up` made ([Install and run](install.md#rpes-connection-in-lumiverse)). Write a message: RPE plays the turn. A chat on any other connection is not RPE's, and RPE leaves it alone.

What you type is read by the Author, with the rest of the prompt. Write as you would in any chat: an action, speech, a stretch of time, a question, an out-of-character note. The Author decides what it means and what happens. Nothing reads your words for a list of commands.

A request Lumiverse makes on RPE's connection that is not a reply in a chat (a title or a summary of its own) is passed on to a model connection of RPE's: the default one, or the one named by **Connection for requests with no tag** (`turn.passConnection`).

### The composer: Depth and Swipe

RPE adds two controls to the row of tools beside Lumiverse's message box (on a phone, one button that opens both). Each offers what the [workflows](#workflows) in force for the chat list, so they change when you change those files.

- **Depth** asks which workflow the Author plays your next message by. **None** ("The Author chooses") is the default: the Author picks one itself. The others are the workflows in force that say when they fit (a `when:` line in their header), each by its name with that line. As shipped: **line** (one trusted character's words are the whole reply), **scene** (the moment goes on and something in it must be right), **production** (the story turns on this reply), **skip** (time passes) and **ruling** (a question out of character); [How a turn is played](#how-a-turn-is-played) says what each does. A workflow of your own with a `when:` line is offered beside them in the chats it reaches. The choice waits for your next message, the button shows it until that turn takes it, and the Author's briefing tells it your pick.
- **Swipe** asks how the next swipe or regenerate is played. The choices come from the `modes:` list in the header of the workflow `swipe` (`workflows/swipe.md`). As shipped: **another-telling** (the same outcomes, told differently) and **afresh** (the turn run again from the start, with new rolls). You can add a line under "What was wrong with it? (optional)". **Set for the next swipe** keeps it for your next swipe, and **Clear** takes it away. A new message does not take it: it waits for a swipe.

Feedback you type in Lumiverse's own regenerate dialog reaches the Author too. Where RPE can tell it apart, the turn's page shows it under **What you asked for**.

### Under each reply

Under each reply RPE played, a line says:

- the world's date and time when the turn ended, and where your character was, where the chat plays a world;
- **Story** and **Engine**, each with how many changes the turn made in that lane; tap one for the short list;
- the turn's **marks**, where it has any: **edited** (its reply was edited in the chat after it was saved; the Author is told the text before and after at the next turn), **interrupted** (RPE restarted while a run of the turn went on), **saved otherwise** (what Lumiverse saved is not what was released), **an earlier message edited** and **a message inserted before it**. Each is a short word: point at it or press it for what it means, with **See it on the turn's page**;
- **Turn**, which opens the turn's page (see [The Turns page](#the-turns-page)).

A reply RPE did not play says **Made without RPE.** A reply carried over from the previous build says which engine played it.

A reply whose turn's record was not finished (its run failed or was stopped after the reply had begun to go out) says why. Where it can be settled, **Settle now** has the Author finish the record of that reply now; nothing is written to your chat.

An empty reply, which Lumiverse keeps when a turn ended before a word of its reply went out, says so: "Swipe it or delete it in Lumiverse." The button beside it opens the setting **Take away an empty reply a failed or stopped turn left** (`lumiverse.reply.removeEmpty`), which is on as shipped: RPE takes such a reply away itself, through Lumiverse's own routes, once Lumiverse says the generation ended and only while its text is still empty: the whole message, or only the swipe the turn added ([what it does](troubleshooting.md#a-turn-ends-without-a-reply)). One it did not take (a restart cut its turn, or the delete failed) stays with this line, and a turn kept to go on with keeps its reply until you let it go. Switched off, every such reply stays.

**A turn that stopped before it finished.** Where a turn's run failed (a provider's refusal among the failures), was stopped, reached one of your limits, or was cut off when RPE restarted, RPE keeps the turn with all its work, and the line under its reply says why it stopped (a refusal in the provider's own words, with its category), what work stands (its calls, time and tokens, and how much of the reply went out), and what you can do:

- **Resume** goes on with the turn's work from where it stopped; nothing is played again from the start. Lumiverse is asked for the reply again: where part of it had gone out and still shows as it was, the rest is written after it; otherwise it is written whole. At a limit it is **Resume with more**, which gives the turn more of the limit it reached.
- **Resume on…** goes on on another connection, model or effort.
- **From an earlier point…** goes back to one of the lead's calls, each listed with its time and the tools it called. What its tools wrote after that point stays written, and the Author is told so; a story item it writes again word for word is kept once, not twice.
- **Discard this attempt** says in place what it drops, and **Discard it** lets the turn go: an attempt that saved nothing is dropped with its changes that were not yet applied; one whose reply went out in part keeps that reply and its changes, and only the offer ends.
- Or start over as before: swipe the reply for a new attempt, or delete it.

Until you choose, the turn stays open with its changes. Any other turn you start in the chat (a new message, a swipe, a regenerate) lets it go, and so does deleting its reply; Lumiverse's own **Continue** does not go on with it. Where the Assistant tries first (see [The Assistant](#the-assistant)), the line says so and names its job.

**Questions and chips under a reply.** Several kinds of chip can appear under the latest reply, and your approvals survive a restart:

- **Write approvals**: where you set a lane's writes to `confirm` ([Who may write what](#who-may-write-what)), each write that waits shows with **Go ahead** and **No**.
- **When you write before the last turn is recorded** (`turn.onNextMessage`): at `ask` (as shipped), sending a message while post-reply owed work is still running shows "The last turn is still being recorded", what is still owed and how many replies the record is behind, with **Wait** (hold your message until it is recorded), **Go on** (stop owed pieces at their next request, keep what they recorded, play your message now and record the rest after the new reply — nothing owed is ever dropped), and "Do this every time" to save the setting. At `wait` it holds automatically with a **Go on** override; at `go on` it plays at once.
- **Something improvised at `asked`** (`improvise.*`): shows who made it up, what it is and anything that stood near it, with **Accept**, **Mend** and **Strike**; play goes on meanwhile and it stands as improvised until you answer.
- **A person's objection at `ask`** (`cast.objections`): shows who objects to a told beat and why, with **Keep it as theirs** and **Have that part written again**.
- **First message after an update with whole-file definitions**: names each definition still running from an earlier single-file copy and offers **Bring the files up to date** or **Play as they are**.
- **First turn under `cast.understudy`**: a one-time notice stating what your character's understudy is set to and how to change it.

**Drawn pictures.** When you name a connection and model for pictures on the **Connections** page (`pictures.*`) and give an agent the `draw` right (`"reply"` in `permissions.yml`), any picture it draws for the reply appears with the reply in the chat, and every picture drawn during a turn is listed on the Turn page.

**While post-reply work runs** after the reply went out, a marker under the newest reply shows what is still working, with **Live**, and the Turn page offers **Record now** (to begin anything still owed) and **Stop what is owed**.

**Where the window ends.** A thin line stands under the last message the prompt leaves out, and says how many messages lie above the window and how many of those the story record does not cover yet: "40 messages above the window, 12 not covered by the story yet." Where that message is not loaded, the line shows at the top of the chat.

RPE's notices show in the chat's toolbar, so you see them with the drawer shut.

### The HUD

While the chat plays a world, RPE shows the world's status over the chat.

- **On a wider screen**, a small pill floats over the chat. Drag it where you like; it remembers its place, the phone's and the desktop's apart. It shows the time (with a pause sign while the clock is paused, and the time scale when it is not 1×), your place, the weather and your cash, each when the world has it, and ✎ where a value can be fixed. On a screen narrower than 760 px it shows the time and **Show place, weather and cash**. **Paused** shows while a turn is held on the Live page.
- **On a phone**, a status line sits above the message box instead: the time, your place and your cash, **Paused**, and **Act**, which opens the actions sheet.

**While a turn runs**, the HUD says who is at work and the newest progress line it gave, with how long the turn has run (where there is little room, only the time). A turn that failed or stopped at a limit says why, where there is room, in the words of its Turn page: which limit it reached and how far it went (or how little was left under it for an answer), what failed, or how many tries the model's provider was given and what broke the last. Press it to open the turn's page. A turn whose work is kept offers **Resume as it stood** there, and **More ways…**, which opens the turn's page at the rest of its choices (they are under its reply too); it offers them for as long as the turn is kept to go on with, whichever page last opened it. Where a turn ended before a word of its reply went out, it says that the empty reply stays in your chat and what to do with it. This holds when you open the chat while a turn runs, or after one ended.

**While a press waits for your next message**, the HUD shows **With your next message:** and what you pressed and on what, with **Send now** and ✕ (**Take it back**); see [What a press does](#what-a-press-does).

**When a turn did not carry out a press you made for it**, and the world did not refuse it either, the HUD shows **Not carried out:** and what you pressed. **Send again** holds it for your next message once more; ✕ (**Drop it**) lets it go. It stays until you choose one.

Tap either for the **World** details: the time and the part of the day, your place, the scene type and how long the last turn took, the weather and your cash, each with its ✎ where it can be fixed; **This turn**, with its calls, seconds, tokens and lore lookups; **Pause clock** or **Resume clock**; **Map**, where the world has a map; and **Actions**.

While the chat plays a world, the composer's action bar has **World actions…** (the actions sheet), **Timelapse…** (the sheet at its Timelapse tab), **Pause clock** or **Resume clock**, and **World map**.

#### Fixing a value

✎ beside a value corrects it: the time, your place, the scene type, the weather or your cash.

- **Time** sets the date and the time of day, in the world's calendar and as the clock reads where you are. A later time moves the clock on; what the time in between brought is the Author's to decide, at the next turn. An earlier time puts the clock back.
- **Place** moves your character to a place you know: search it by any word of its name, or browse from the top level down.
- **Scene type** lists the scene types you may know of; **Place default** goes back to the type of wherever you are.
- **Weather**, where the world simulates the sky, picks one of the climate's states for where you are.
- **Cash**, from Money level 2, is typed in the world's own money.

A fix is your own change, made at once and kept on the chat's newest turn, with **Undo**. The Author is told of it at the next turn. A fix the world's rules cannot take (a value outside the field's range) is answered with why, and nothing changes.

### The actions sheet

**World actions…**, **Act**, and **Actions** in the World details open the actions sheet over the chat. It lists what your character can do here and now, by tab: **Actions**, **Buy**, **Pay**, **Transfer**, **Lend**, **Drive**, **Timelapse** and, in a world with combat, **Combat**, each where it has something. An action shows its targets, its minutes and its price, and an action with a check shows its odds. One that is not possible here and now stays listed, with why. **Go to** asks who comes along. **Timelapse** offers lengths of time, times to go until, and what may stop it.

What you pick does not play by itself. It waits for your next message, and the Author is told what you pressed and on what, and plays it as what you want, with your words for how. While it waits, the sheet shows it chosen, marked **With your next message**, and its button reads **Take back** …; pick it again to take it back. **Send now**, beside a choice, puts it in the chat as your message at once and starts the reply. See [What a press does](#what-a-press-does).

**World map** opens the map over the chat (see [The map](#the-map)).

### RPE's pages

RPE's pages are in a tab of Lumiverse's drawer called **RPE**, for the chat Lumiverse has open. Its bar holds **Assistant**, **Live**, **Turns**, **World**, **GM** and **Play**, and **More** holds the rest; where the drawer is narrow, the row wraps, so that **More** stays in view. The same pages are in RPE's web app, where the **Chats** page lists the chats RPE plays, the latest played first, and you pick one ([the web app](install.md#the-web-app-and-its-key)).

- For one chat: **Live**, **Turns**, **Sessions**, **World**, **GM**, **Cast**, **Prompt**, **Story**, **Places**, **Quests**, **Lore** and **Play**.
- For everything: **Assistant**, **Jobs**, **Usage**, **Agents**, **Rules**, **Build**, **Files**, **Connections**, **Settings**, **Runtime**, **Storage** and **Migration**.

At the top, a line says how the page reaches RPE: **Direct**, or **Through Lumiverse** (by way of the extension). Where the extension does not hold RPE's registration or lacks a permission, a banner says so, with **Check again**. Where RPE refuses something, the page shows it in RPE's own words.

**Nothing is hidden from you.** RPE's pages show everything they hold at once: the intent record, the agents' work, and what RPE keeps (secrets, the Author's plans, every character's mind). What your own character knows is on the [Play page](#the-play-page).

### Live

**Live** shows what runs in the chat as it runs: every run under way, a turn and the jobs and post-reply owed pieces running beside it. Each shows what it is, how it stands and what it has spent (in tokens and money), with **Stop**, and what went to the chat as it streams; the intent record; and **The agents**, grouped by lane (**Lane: gm** for the GM, Co-GM and Clerk, **Lane: story** for the Co-writer, **Lane: roleplay** for the director and its referees, **Lane: record** for the keeper and historian, **Lane: reply** for the narrator and editor, **Lane: cast** for the characters, ensembles and your character's understudy, and so on), each agent with its tier, its model calls, its tool calls and their results, its `todo` list, the rules that fired, and the workflows of the turn, a line each: the one the Author chose, each phase it entered with the skills that phase gave it whole, and each workflow handed for the turn's situations.

A standing session (the Author's, a head's, a character's, an ensemble's or your character's understudy) is named by whom it plays or by its lane (`The Author`, `The Co-writer`, `The GM`, `The director`, `The keeper`, `The Clerk`, `The narrator`, `Your character's understudy`), with each of its pieces of work in the run: what caused it (a turn, owed work, a job, or your words), the turn it is recorded under, and what it took in; the helpers it started stand inside it, and a piece that failed shows its cause as recorded. What the agents say to one another is drawn in plain words: who said what to whom, whether it woke them, and whether the speaker waited for the answer; who heard what, and when; and every change to a shared window (`outline`, `play/<name>`, `sandbox`, `told`, `reply` and the standing windows).

- **Pause** holds a turn before its next model call (the call in flight finishes), and **Resume** lets it go on.
- **Say something to the Author** sends a line the Author hears at its next call.
- **Standing sessions**, under the runs, lists every session of the chat that lasts across turns: its name, how it stands (**idle**, **working**, **waiting for an answer**, **listening**, or **held by you**), how many pieces it has recorded, the piece at work now, the words waiting for it, and how its last piece ended. On each:
  - **Pause** holds it before its next request, and a piece that begins waits before its first; **Let go** lets it go on where it waited.
  - **Stop its piece**, while one is at work, ends that piece; the words waiting for it and its work so far stay.
  - **Say to it** puts your words to it. With **Wake it** ticked, as it is at first, they begin a piece at once; left unticked, they wait for its next piece. **Urgent** puts them before it at its next request while it works.
- **Shared windows** lists each window the runs on the page changed, with its last change in words and the others under it, and **Say into it**, with **Wake its members**.
- Your own words stay on the page: under the session or the window they went to, in the run they reached, and, where no agent was at work, under **Outside any agent's work**.
- With nothing running, Live shows the last runs as they ended. With no chat open, it shows your jobs of no chat. Live is fed from the harness's durable watches, so a page opened after a restart shows every parked run, waiting approval and active piece as it stands.

### The Assistant

**Assistant** is where you talk with your own agent outside the story. It reads every part of RPE and its documents, and on your word does what a page would: build or change a world, take on a chat with a past, change how the agents behave, read what a turn cost. It says what each change did, asks before anything that destroys, and never writes the story's reply. It is the agent the setting `assistant.agent` names, `assistant` unless you change it.

- **Threads.** The page lists the threads of the chat that is open and the threads of no chat, which is where you work on a world before any chat plays it. Each shows its first line, when it was last at work, and whether it is **at work** now or **closed**. **New thread** starts one: in a chat, choose **Of this chat** or **Of no chat**. With no thread yet, the page says what the Assistant is for and offers a few things to ask it.
- **A thread** opens at its latest words and reads as a conversation: your messages, its answers as they are written, its thinking as it comes (folded once its words begin), and each tool it called, with what it was asked, its answer, and an **Undo** for each thing it changed, which says what that was ("Paused the clock", as GM → Edits words it) and takes back the whole edit it was part of, then says what it undid. Tool calls that changed nothing are folded into one line naming them, opened with a tap. An answer that failed or was stopped says so. While you are at the bottom the thread follows what it writes; reading further up, it stays where you are and **Jump to the latest** takes you down.
- **Writing.** The box grows with what you write, then scrolls inside itself; **Write at length** opens it to the whole page, with **Send** and the way back to the thread. What Enter does is the control beside the box, and the setting `assistant.enter`: as the device suits (on a phone or a tablet typed on by touch Enter makes a new line and only **Send** sends; with a keyboard Enter sends), Enter sends, or Enter makes a new line. Shift-Enter always makes a new line, Ctrl-Enter or Cmd-Enter always sends. The box stays open while it works: what you send then joins that work, as the line under the box says, and the thread marks how (taken into the work going on, or taken up once that work is done, as the setting `talk.whileBusy` says). **Stop** ends its work; what it changed stays, with its Undo. **Close thread** closes it; it stays listed, and a message opens it again.
- **Your draft is kept**, for each thread and for a new thread of each chat and of no chat, in your browser: through another page, a reload, and the browser closed and opened again, until RPE takes the message. A message that is not sent stays in the box with why. In the drawer the browser keeps it with Lumiverse's own page, so it is there wherever you open Lumiverse in that browser; another browser or device has its own.
- **Your word.** Where a lane's writes wait for your word ([Write permission](#who-may-write-what) set to `confirm`), the question shows in the thread with **Go ahead** and **No**, and then your answer.
- **Nothing is kept from you.** Ask the Assistant anything about the world, the cast or the story, secrets and plans included, and it tells you.
- In the drawer the list of threads and a thread are two levels, with **Back**; in the web app at full width they sit side by side. A thread that was at work when RPE restarted is listed again, and shows at work again once its work goes on.
- **Let the Assistant try first** (`assistant.tryFirst`, off as shipped, for every chat or for one). When a turn stops on a failure, a provider's refusal among them (never on a stop, a limit or a restart), RPE starts a job of the Assistant's with the turn as it stopped: it finds why, goes on with the turn once where something it may do would help (as it stood, on another connection, model or effort, or from an earlier point), and ends with a report of what stopped the turn, what it did, and what you can change so it does not stop the same way again. It changes none of your settings or files, and tries a turn once. `assistant.tryFirstEvents` sets how many of the turn's last trace records it is given (20 as shipped).
- **Memory and lore, on your word.** Ask it to free what RPE's memory can give back now, as **Free what can be freed now** on the Runtime page does, or to index a chat's lore, as **Index now** on the Lore page does. Indexing spends tokens, so it says first how much it would index, and starts only once you say yes.
- **A past turn played again.** Ask it to revise a turn, and it does so with you ([Revising a past turn](#revising-a-past-turn)).
- The GM assistant threads you had in the previous build are not carried here; they are kept in the migration's backup.

## The Play page

**Play** holds the play views of the previous build, running on RPE: the scene, your character, money, gear and vehicles, the people you know, organizations, quests and the map, each as the chat's world has them. It is for a chat that plays a world.

A chat with no world shows **Not a world chat** and the worlds Build holds, each with **Attach**; **Open Build** goes to Build. Attach gives the chat that world, and it plays the world's newest revision from then on. A chat plays one world: attaching another is refused with the world and revision it plays.

A bar of six places runs along the page: **Now**, **Me**, **People**, **Orgs**, **Places** and **Story**. A place that holds more than one part shows them as tabs. A place shows only while it has something to show: a place whose packs the world does not use is left out. What each shows follows the world's [realism](#realism) levels: a domain that is off shows nothing, and one at a low level shows less. A dot on a place or a tab means something there wants you. Details open as sheets over the page (a person, a place, a thing, an account, a quest), each with a back button; Escape goes back one level.

Everything here is shown as your character knows it. Someone your character cannot know of is never listed, and a place stays hidden until your character has been there or heard of it. A secret stays out of every place, sheet and Journal line until the story reveals it.

On this page, **Act**, **Timelapse** and **Actions** in the HUD's details open the actions sheet, **Map** in the HUD's details opens the map, and the map's **Full screen** opens it filling the window: the same sheet and map the chat's own entries open (see [The HUD](#the-hud)). In Lumiverse the drawer closes first for the map, which it would cover; in RPE's own web page they open over the page.

### What a press does

A press in the play views (here, in the HUD, in the actions sheet or on the map in the chat) does one of these things.

- **It is done at once.** Every money and organization control (paying, moving money, cards, standing payments, credit, investing, property, invoices, staff, members, structure, votes, the plan), your Belongings' controls, **Show a hint** on a quest, and each ✎ fix. It is your own change, kept on the chat's newest turn. A notice where you pressed says what was done ("Done: …"), with **Undo** in it. No message is sent, no reply is written and no time passes.
- **It waits for your next message.** Everything else: going somewhere, taking or giving a thing, buying, driving, a Timelapse, **Walk here**, an action of the world's own. RPE keeps it with your next message, and the Author is told what you pressed and on what, and plays it as what you want, with your words for how. While it waits, the HUD (and the actions sheet or the map, where you pressed it) shows **With your next message:** and what you pressed, with **Send now** and ✕; the actions sheet shows the action chosen, and the map the square. Press the same thing again, or ✕, to take it back. Once the turn has run, its page lists it under **What you asked for**. Where the turn neither carried it out nor had the world refuse it, the HUD shows **Not carried out:** and what you pressed, through the turns after, until you press **Send again** (it waits for your next message once more) or ✕ (**Drop it**). A swipe that carries it out takes it away; flip back to the one that did not, and it shows again.
- **It plays now.** **Send now**, on what waits or beside a choice in the actions sheet and the Timelapse, puts that line in the chat as your message and starts the reply, as if you had sent it: "Sent as your message: the reply is on its way in the chat." It cannot be pressed while a turn of the chat runs ("A turn is running: send it once the reply is in."), and it needs RPE connected to your Lumiverse. Where it cannot send, it says why, nothing is put in the chat and what waits still waits ([each answer](troubleshooting.md#a-panel-on-the-play-page-refuses)).
- **It reads.** Opening a sheet, a tab or a place changes nothing.

**Telling the Author.** A control that is done at once has **Tell** and **Don't tell**: whether the next turn's Author is told you did it. When you choose neither, its group's setting decides: **Tell the Author: Payments to others**, **Credit**, **Property**, **Business**, **Staff**, **Members**, **Structure** and **Hand-overs and outfits** are on as shipped; **Your own accounts**, **Investing**, **Governance** and **Things** are off (`taps.tell.<group>`). **Payments told from** (`taps.tell.paymentsFrom`) sets the amount from which a payment to someone else is told. The Author is told what you pressed, by its name, and what it changed, in the words the turn's review card gives a change. An **Undo** is told with what it took back: of an edit of yours when that edit was told, and of a change a turn made always. The words are the line `player_edit` in `.prompts/notices.md`.

**When the world's rules say no.** The world's rules advise. Where a press does not add up by them (a requirement not met, someone who is not there), it is done all the same, and the notice says "Done, though the world's rules say: …". It is refused only where it names someone, somewhere or something your character does not know ("Rena isn't anyone you know"), where it would change nothing ("That changes nothing."), or where the world cannot do it at all, and then the notice says why and nothing changes. The words are in `.prompts/play-answers.md`, yours to change.

**Undo** takes back what it still can of a change. Every kind of change a press, a fix or a turn makes has its Undo, but a roll you have seen ("… stays as it is, because you have seen how the roll fell"). Where something has changed part of it since, Undo takes back the rest and says which part stays and why ("… stays as it is, because something has changed it since"); where it took back only some, it says "Undone, but not all of it.". It undoes nothing once the turn it was kept with is no longer part of the chat's story (a swipe or a rewind took that turn away), and nothing of a turn that has not finished yet.

**While a turn runs**, Now says **A turn is running**: "A change you make now applies at once, and the running turn goes on from where it began", with **Watch it work**, which opens Live. While a turn is held on Live, Now says **Paused**, with **Open Live**.

### Now

**Now** is where Play opens. From the top: the banners above; the **scene card** (the time and the part of the day, **Clock paused** while it is, your place, the scene type with how long the last turn took, the weather and your cash, each with ✎ where it can be fixed); **Needs you**, the questions waiting under replies, each opening its reply in the chat; the **Encounter** while a fight is under way (the round and whose turn it is, the order with HP and conditions, what you have left, this round's acts, and **Combat actions** or **The whole fight**, which opens the fight's page; see [Combat and encounters](#combat-and-encounters)); **Here**, the people with you, each opening their sheet; **glances**, short cards from the world's packs (what is coming up, the quest in hand, your vehicles, money alerts, things lent and overdue, your conditions, your organizations), each with **Open**; and **Act**, **Timelapse** and **Map**.

### Me

**Me** has a tab for each part of your own life, each where the world has it:

| Tab | What it shows |
|---|---|
| **You** | Your name, where you are and what you are doing, your tier and your conditions; then your character sheet: stats, skills and derived values, as numbers or in words by the level. A pool such as HP is a bar that turns red at a quarter or less; a level shows its XP. With the tabletop rules on in the chat, **You** is your sheet under them: your classes and levels; hit points, temporary hit points and nonlethal harm, with the state they put you in (disabled, dying); experience toward the next level; defence, touch and flat-footed, and initiative; each attack of what you have readied and of your own, with its damage, when it threatens a critical, its range and the rounds loaded; your saves, abilities and skills with their ranks; what you are under, with what is left of it; your daily gauges; and your traits, each with what it does. Press a total, or hover over it, for where its number comes from: each part, and each bonus with where it came from and whether a better one of its type counted instead. Your abilities, hit points, experience and daily gauges have ✎, each fix with its own Undo. |
| **Needs** | From Cast life 4: hunger, fatigue, social and fun, each a gauge from 0 (met) to 100 (urgent), in words once it is pressing ("hungry"), with the point it is pressing from and what meets it ("Met by eating"). |
| **Money** | Your own money: see [Your money](#your-money). |
| **Garage** | A card for each vehicle: whose it is, its class, fuel, condition, where it is and its home base, its odometer or hours, cargo, **Tires**, **Fluids**, **Service history**, specs, who has it on loan and who may use it, and service due. **Where is it?**, **Home base…**, **Owner & use…**, and **Specs…** (your own lines, "Seats: 5") are done at once; **Drive…** waits for your next message. **+ Add a vehicle** follows the world's claims policy. Agents read vehicles in tiers (`tier`), record tire, fluid and service history updates, and can merge a duplicate vehicle record with `item_merge`. |
| **Belongings** | Everything you have, wear, keep at home and lend: see [Belongings](#belongings). |

#### Belongings

- **At the top:** **Search your things** (inside bags too), **Select**, and **+ Add**, which the chat's claims policy hides under **Hold me to the world** (see [Realism](#realism)).
- **Filter chips:** **All**, **Wearing** (Gear 3+), **Carried**, **Arsenal** (weapons, armor and ammunition), **Home**, **Here** and **Lent**.
- **The outfit bar** (Gear 3+) names the saved outfit you wear now. Tap it for **Outfits & loadouts**: each saved set with its pieces, **Change into**, **Forget**, and **Save what I'm wearing as…** an **Outfit** or a **Loadout**. An outfit dresses you; a loadout is what you carry ready and the arms and armor you wear.
- **Sections:** **Wearing**, **Carried** (bags open in place, with their load), **Here**, **Home storage**, **Elsewhere**, **Lent and borrowed**, and **Vehicles (n)**, which opens the Garage.
- **Each row** has one main verb (**Take off**, **Ready** or **Stow**, **Wear**, **Put in**, **Take**, **Take back** or **Give back**), and **⋯** holds the rest: **Move to…**, **Put away**, **Drop**, **Owner & use…**, **Rename** and **Size**.
- **Every change here is done at once**, with **Undo** in the notice. **Select** lets you pick rows and do one thing to them all, as one change with one Undo.
- **Move to…** offers the places you know, yourself, the people here and every holder you can use, with **Where it's kept**, **Recent**, **On you**, **Here** and **Home** first. A holder too small or too full is greyed, with why.
- **Owner & use…** shows whose a thing is (**Mine**, **Household** or **Nobody's**) and who may use it, each with **Stop**, and offers **Let someone use it…**.
- **+ Add** asks the name, the kind (**Item**, **Clothing**, **Container**, **Kit**, **Weapon**, **Armor**, **Ammo** or **Vehicle**), what it is, how many and where. Under **Make it real** it is made at once; keys, weapons and documents ask first, and so does anything priced over the world's claim cap while that is on. Under **Ask first** it always asks.

Tap a thing for its sheet: where it is and what holds it, whose it is and why you have it, where it is kept, its slot, quantity and condition, whom it is lent to, a kit's pieces and a container's load. **In the story** (**Fetch**, **Put away**, **Give back**, **Hand to…**) waits for your next message; **Change it** (**Move to…**, **Owner & use…**, **Rename**, **Size**) is done at once. A holder of yours opens as its container page, with **Put in from…**, **Add here…** and **Empty into…**.

### Your money

**Me → Money** is your own money. What it shows follows your Money level: at 1 a wealth band; from 2 your cash and accounts; from 3 cards, standing payments, income and bills; at 4 the full books (terms, statements, pending lines and holds, what your net worth is made of, investment lots, your paycheck's taxes and your credit report).

**Money detail.** Below the top Money level the money hub keeps the books simple, and at the top level it shows them all. Under any preset, a world can turn single money features on or off in **Build → Packs → economy** (**Money features** → **Feature switches**). Switched on, a feature runs from the lowest level it can, and the hub shows its own detail there; switched off, it runs at no level, and its detail is gone from the hub at the top level too.

A row of segments sits under Me's tabs, each where you have something in it:

- **Summary**: your net worth and wealth band, cash on hand, your first alerts (**All alerts** opens the rest), what is coming up in the next seven days, and the last 30 days' cash flow.
- **Accounts** (from Money 2): **Move money** (**Transfer**, **Pay a card or loan**, **Cash out**, **Cash in**, and from Money 3 **Lend money**), every account you hold or share, the cards you hold on others' accounts, **Activity** with its filters, and **How you pay**. An account's page has its balance, limit, what is due, its interest (from Money 3), its owners, cards and lines, with **Pay**, **Transfer**, **Autopay** and, for a card, **Change** (**Freeze**, **Unfreeze**, **Report lost**, **Replace**). **Income and spending** opens your statements for a period.
- **In & out** (from Money 3): **Income** (each job, its pay, payslip and deductions, **Pay goes to**, **Quit**), **Standing payments** (**Active**, **Paused**, **Ended**, and **New standing payment or one-off**, with **Edit**, **Pause**, **Resume** and **Delete** on each), **Invoices to pay**, your **Household**'s share, and **Autopay**.
- **Assets**: what your net worth is made of (full books), **Investments** (each holding with **Performance**, **Buy more**, **Sell**, **The market** and **Buy something new**, from Money 4), **Property you own** and **For sale** (**Let it**, **End the lease**, **Sell**, **Buy** with a mortgage), your stakes in organizations, and your vehicles.
- **Credit** (Money 4): your score from 300 to 850 and the credit you could apply for, each opening its **Apply** page.

Each page opens over the page with a back button. A control's page has you fill it in, then press its one button, which says what it does (**Pay** *amount*, **Start the lease**); while something is missing, the button waits and the page says why. Every one is done at once (see [What a press does](#what-a-press-does)), but buying something in a shop, which waits for your next message. A business's or your household's money is on its page in [Orgs](#orgs).

### People

**People** lists **Here** and then **People you know**: each with their role, what they are doing or when and where you last saw them, how they feel about you, and any life state but alive. **Filter and group** groups and filters them by the classifications the world lets players see, by group and by tier. **Your groups** lists the organizations you belong to.

A person's sheet shows where they are, or **Last seen** (from Cast life 2); their **Next** commitment; **Today**, a 24-hour timeline of where their routine and commitments put them, with **Why this plan?**; **Their usual day**, where each block comes from as far as you may know (a private block reads **Busy**); **How they see you**; **What they're after**, their public agendas; their **Organizations**; and **Known as**. Their day is what they would usually do. What the story establishes comes first, and nobody moves by their routine until an agent records it (see [Time, needs and routines](#time-needs-and-routines)). With the tabletop rules on, someone standing where you are, or in the fight, has **Their sheet** too, laid out as yours, with no ✎; their hit points are told as the fight tells them, the numbers where the world's rules show them, else how hurt they look.

**Money between you.** Where your own money holds something with them, a section at the foot of their sheet lists it: the accounts you share with them, each with its balance and the part each of you holds in it, and the payments that run between you (a wage, rent, a debt, any standing payment), each with who pays whom, its amount, how often and when next. It is drawn from your own money, so it shows only what you hold, and nothing of what they keep apart from you. A shared account opens your page for it, and a payment its page in [Your money](#your-money). Where nothing is shared or paid between you, there is no such section.

**Where are they?** corrects where someone is, as ✎ on your own place does: search a place by any word of its name or browse from the top, among the places you may know. It is done at once, with Undo.

### Orgs

**Orgs** is every organization your character belongs to or knows of: your household, the company you work for or own, a group, a trust, and your party. Members, positions, titles, powers and delegation show at every Money level; an organization's money, payroll, ownership and taxes show at its Money level, as yours do. Every control on its pages is done at once, with **Tell** and **Don't tell** and **Undo** (see [What a press does](#what-a-press-does)).

**The home**: **Your party** (who is in it, here and away, and its **Purse**); the organizations you belong to, as a tree (**Households**, **Companies**, **Groups**, **Trusts**), each row with the one figure you may see and your title there, nested by who holds what, four levels deep with **Show from here**; **Known organizations**; and **Start something…**: **Start a company**, **Settle a trust** and **Start a nonprofit** (from Money 3), **Start a group** and **Name your party**.

**An organization's page** has its name, a badge for what it is ("Company · LLC", "Household", "Party") and your title there. **⋯** holds **Rename** where you may govern it, **Leave** where you belong by a link of your own, and **Open in GM**, which opens it on the GM page. Its tabs, those it has and you may see:

| Tab | What it shows |
|---|---|
| **Overview** | Its headline and figure; its alerts, those that ask something of you marked **Needs you**; **Your place here**; **What you may do**, power by power, with what each rests on; **Delegations you hold**; a trust's terms; **Coming up** (paydays, invoices, dues and lease ends); and its **History**. |
| **People** | **Hire someone** and **Admit a member** where you may; each position with its seats and holders, or **Vacant**; staff, members and owners; and a company's **Payroll**. A person's sheet has their positions, powers and job, and the controls you may use on them: **Appoint…**, **Change title…**, **Delegate…**, **Revoke…**, **Raise**, **Change hours**, **Put on leave**, **Let go** and **Remove**. |
| **Chart** | Who reports to whom and who holds each seat, and who owns it up to the top and what it owns, as lists you tap through. |
| **Plan** | Its goals and the orders given for them, with their status (**Open**, **Under way**, **Blocked**, **Done**, **Dropped**, **Refused**), **Late** where their time has passed, and **Add a goal**, **Give an order**, **Edit**, **Done**, **Drop** and **Reopen** where you may. |
| **Money** | Its own money in the same segments as yours, with a company's **Books**, its invoices (**Issue an invoice**, **Void**, **Pay**), **Revenue streams**, and **Pay as…** where you may spend its money. |
| **Projects** | What it builds or works toward over weeks, with **Start a project**, **Pause**, **Resume** and **Drop**. |
| **Ownership** | A company's structure, its cap table and worth, a listed company's market, its structure above and below, **Pay out profit**, **Owner's draw**, **Sell shares**, and the decisions that need the owners' votes: **Issue shares**, **Buy back**, **Classes**, **Start a subsidiary**, **Change structure**, **Merge**, **List on the market**, **Wind up**, each with **Put it to a vote** where your votes fall short. |
| **Taxes** | How its income is taxed, a tax-exempt status with **Donate**, a consolidated return, unemployment taxes, what falls due next, this year and last, and what it carries forward. |
| **Decisions** | **To a vote** (each open motion, with **Your vote**: **For**, **Against** or **Abstain**), **Waiting for approval** (**Approve** or **Deny**), **Decided**, and **How decisions are made**. |
| **Property** | Its premises, each with who may enter, its hours and keys, and **Change entry** where you may. |
| **Rules** | Its positions (with **Add position** and **Edit** where you may govern it), its delegations and its dues (**Set dues**); a party's tiers. |

**Powers.** What anyone may do for an organization is one of its 21 powers, in seven families: **Members**, **Staff**, **Money**, **Things**, **Property**, **Ownership** and **Governance**. A power rests on an owner's role, a position, a delegation, what the organization's type gives a member, or control through an organization that holds this one. A position or a delegation may carry limits (so much a payment, so much a month). An act over your limit can be put to those above you for approval (**Ask for approval to pay**, in **Pay as…**), and waits under **Decisions**.

**Acting for an organization.** Where you may spend for an organization, **Pay** and **Buy** in the actions sheet offer **Paying as**, and its **Money** tab has **Pay as…**.

**In the story.** When the story has someone taken on by an organization, given a title or a position, or leaving it, the Author or the GM carries out the organization's own action for it (`org_admit`, `org_title`, `org_appoint`, `org_leave` and the rest), as it does any of the world's actions ([how](#how-checks-are-decided)). The person then shows here as a member, with their title, and the organization's **History** has the line. Where the one who takes them on may not admit members, the agent is told so, and they are admitted all the same.

**The party.** Your party is the people who travel with you, each in a tier: **Core** and **Companion** come along wherever you go (a companion unless their own commitment is due); **Hired** and **Ally** come only when you take them. Its page lists them by tier. As its leader you have **Add someone you know**, **Change a tier**, **Name the party**, **Start a purse** (from Money 2), **Share out** and **Hire a hand** (from Money 3).

### Story

**Story** has three tabs.

- **Quests**: quests, puzzles, secrets and agendas, sorted into **Active**, **Done** and **Failed**, each with its stage and objectives. A quest's sheet shows where it stands, **Stages gone by** (each stage the quest has been moved past, with whether it was done or failed and why, as the Author gave it), its objectives, each marked done or not yet, what you have learned, and its hints, which stay closed until you open them one at a time (**Show a hint**, then **Show another hint**); opening one is done at once, with Undo. When what moves a quest on has happened, its sheet says so, and the Author moves the quest on at its next turn. Only what you know is shown. To answer a puzzle, say it in the chat. The quests as the Author keeps them, secrets and all, are on the [Quests page](#places-and-quests).
- **Journal**: what each turn recorded that your character may know, newest first, and what took no effect and why, filtered by **All**, **Notes & montages** or **Not applied**. It reads the newest 100 turns at a time (**Turns the Journal reads at a time**, `taps.journalPage`). **Save to lore…** keeps the latest reply, or a part of the chat you select or paste, as a lore entry in the world's draft in Build.
- **Calendar**: the date and the clock, today's holidays and what is coming up, with **Pause clock** or **Resume clock**.

### The map

The map is **Places**. Its bar holds the **breadcrumbs**, **List of places** and **Full screen**. Drag to pan, scroll or pinch to zoom, or use **Zoom in**, **Zoom out** and **Fit map**. The map shows one place at a time, with the places inside it and the routes between them, and opens where you are; the breadcrumbs lead out a level at a time, up to **World**.

Tap a place for its sheet: whether you are here, have been or have only heard of it, and **Getting there**, each way with its mode, time, vehicle and cost, or why there is none. Choosing a way waits for your next message. Where you are, the sheet adds **Things here**, and your own things there have Belongings' controls. **Parked here** lists vehicles, with **Drive…** and **Park here**; **Property here** has **Buy…** and **Live there**; **Make this a property** follows the chat's claims policy.

**Known** and **Fog** choose how the map shows what your character knows, for this chat: **Known** draws a place you have only heard of as a dashed ring; **Fog** dims what you have not been to and covers what you have not seen. Your choice is the chat's setting **How the map panel shows the map** (`map.display`).

Where the world uses the grid system, you stand on a square: tap a square of your grid and its card offers **Walk here** with the time it takes, around the walls and through the doors, or says "No way there from here."; the walk waits for your next message, its square marked on the map, and the card then offers **Take back Walk here**. Walls and doors are drawn as thin lines; a place you know may carry a mark (**Home**, **Yours**, **For sale**), named in the legend under **The map shows**.

In the chat, **World map** and **Map** open the same map over the chat; **Full screen** on Places opens it filling the window. Where Lumiverse's drawer is open, it closes first, since it would cover the map.

Where the chat holds more than one [reality](#realities), the map has a **Reality** picker and a list of **Realities** over it, the scene's first: pick another to see its map. You only look there: nothing on it can be changed, and the ways from where you are are not offered, until you go back to the scene's reality.

## Time, needs and routines

A chat has one clock. With a world, it runs on the world's calendar, and the HUD, the scene card and **Story → Calendar** show it. A chat with no world has a clock with no date until the story sets one: nobody chose its start, so no date is shown, and times are given as how long from now.

**Time passes when an agent passes it.** The Author, or the GM it asks, passes the time the story took: a conversation is minutes, a meal an hour, a night's sleep a night. In a fight on a room grid, time moves in rounds of a few seconds. Nothing moves the clock by itself between turns, and a turn takes no set time of its own.

**What time brings due.** When time passes, what your world's own records arrange over the span happens as the clock passes it, in its order, and is recorded: pay, bills, standing payments, interest, and a schedule that sets something's own value, such as a business's hours. The answer says what happened. What is left is listed, near the scene: where people's routines now put them, who arrives, a need that crossed its point, an effect that ended, something the Author scheduled, a change in the weather or in prices. The engine applies none of that list. Whoever runs the turn decides each item (it happened as scheduled, differently, or not at all) and records what happened. An item nobody decides did not happen: someone listed at school at 8:00 is still at home. For a long skip, the Author asks ahead what will come due, passes the time a stretch at a time (the engine runs your records over a year at most in one go), says what the people off stage did meanwhile, and records totals for the routine remainder (meals and sleep). All of this is written in the shipped skill `time` (`.skills/time/SKILL.md`), which you can change like any file.

**The world's whole step.** As shipped, passing time runs only what the world's own records arrange, as above. An agent can ask for more (`pass_time` with `step: world`): then the world's whole step runs over the span, as a timelapse runs it: its processes, everyone through their routines, the rules of each part of the day and of each day, and its tracks, every change recorded as the turn's own. Your own character goes by their routine where you asked for the skip with **Follow my routine**, and not where the story itself tells the span. On a skip you asked for, it stops where something you set to stop the skip comes due; it stops too at the world's own cap on how much one step works out. The answer says what ran, who moved where, and where the clock stands, and what the step carried out is not listed again as due. Nothing runs it unless the agent asks.

**Your controls.**

- **Pause clock** and **Resume clock** (in the World details, the actions sheet, the composer's action bar and **Story → Calendar**) pause the clock for the scene. The pause is a mark, not a lock: an agent that moves the clock while it is paused is told so, and the move stands.
- **✎ on the time** sets the clock (see [Fixing a value](#fixing-a-value)). Moving it on decides nothing about what the time in between brought: that is the Author's, at the next turn.
- **Timelapse**, in the actions sheet in the chat: **For** (lengths, with **Custom**), **Until** (the next morning or another part of the day, your next shift, the end of a trip, a date), **Follow my routine** for your own character, and **Interrupts for this run**. What you pick goes with your next message: the Author is told the length or the target and your choices, and moves the clock by it with `pass_time`, which answers with what the time brought due. The clock stops short where something you set to stop a skip comes due (an arrival, a need reaching its line, a change in the weather), and the answer says so; what you set to be ignored is not listed, and with **Follow my routine** off, where your own routine would put you is not listed either.

### Needs

From Cast life 4, people get hungry, tired, lonely and bored: hunger, fatigue, social and fun, each from 0 (met) to 100 (urgent). They rise with the clock, and come down when what meets them is played as the world's own action: **eat** for hunger, **sleep** for fatigue, **chat_with** for social, **rest** for fun. When the story has someone eat or sleep, the Author or the GM carries out that action for them, as the world defines it ([how](#how-checks-are-decided)), and the need is met at the action's end: after a thirty-minute meal, hunger reads 0 and grows again from there; a night's sleep takes the sleeper to their bed, where they have one, and meets fatigue when they wake. The action passes no time itself: the agent passes the meal's minutes, or the night, as it passes any time, and minutes passed with no meal carried out meet nothing. As shipped, the `time` skill tells the agents so.

**Me → Needs** shows your own, each from 0 (met) to 100 (urgent), with the point from which it presses ("From 60 you're hungry.", or "You're hungry." once it does) and what meets it. The Author is told the same, in words: the world state it is given each turn gives each of your needs by its name and number, the word it is marked with once it presses and since when by the story's clock, what meets it and from what point it is listed as due ("Hunger 64 of 100, so hungry since …. Met by eating; from 80 it falls due when time passes."). It also lists a need that will reach that point within the time ahead it lists (**Time ahead listed as due**, `worldState.dueAheadMinutes`, 360 minutes), and one that reached it as the last turn moved the clock, in the same words; so does what an agent's tools say falls due when it passes time. The words are the line `need_standing` in `.prompts/history-records.md`. A world sets each need in **Build → Needs**: how fast it grows (**Grows by … points an hour, out of 100**), the point from which the Needs panel marks it as pressing (**Marked as pressing from …**) and the point from which it is listed as due (**Listed as due from …**), with an **On** or **Off** for each and **Use the defaults**. Anyone can have a **bed** (the person's **Bed** field in Build): **sleep** takes them to it.

### Routines and schedules

A **routine** is what someone can be relied on to do on an ordinary day: opening the shop at seven, a walk by the lake on a fair weekend. A **schedule** is a commitment with set hours, such as a shift or school. A world's routines and schedules are written in Build (see [Routines in Build](#routines-in-build)).

They are defaults, never a script. They show what someone would usually do: on a person's sheet in **People** (**Today**, **Their usual day**), and among what falls due when time passes. Nobody moves by their routine until an agent records the move. What the story established always comes first.

An agent can change one character's routine in a chat (the tool `gm_routine_edit`), as a change of that turn, without touching the world.

### Off-screen life

The people of the story do not stop when the scene leaves them. As shipped, after each reply where the clock moved, the **director** looks at everyone out of the scene (`offscreen:due`) for the story time that has passed since their time was last played, and plays it as your dials say:

- **Principals together**, at one place, spend it together, played: the director starts a **table off stage** (`for: offscreen`), a job of its own that runs beside your next turns without moving the chat's clock or opening a trial. Its referee asks each principal's own session what it does with the time, from what it wants and plans, and plays it with them in rounds. What they lived stays with their sessions, `perceive` with `table` and `played_to` records what each perceived and how far their time was played, what they changed in the world is recorded, and the report in `director/tables` says what crosses into the story (a letter, a rumour, someone who walks in).
- **A principal alone**, and **supporting characters**, are told: the Co-writer settles their time in a few lines and the keeper records what each perceived, which reaches them at their next piece.
- **Extras** are not looked at once they leave.
- **The world** takes its own step (`offscreen.world`) when the GM moves the clock: everyone with a routine moves by it, and the world's processes and rules run.

A table off stage runs beside your turns and between them until it is done; where the story needs someone whose table is still running, it ends and what it played stands. A span shorter than the shortest worth playing waits, and grows with the next turns; a span longer than one table plays is played as several, one after another. Tables off stage are shown on **Live** and **Jobs** as jobs of the director. Each belongs to the turn whose owed work started it: a swipe of that turn stops it by its tag and takes its changes back with the turn.

**The dials** are settings, under **Off-screen life** on the Settings page ([each in full](settings.md#off-screen-life)), for every chat, a character's chats or one chat:

| Setting | As shipped | What it sets |
|---|---|---|
| **Off-screen life** (`offscreen.on`) | on | Whether anyone is played off stage at all. |
| **Principals together off-screen** (`offscreen.principals.together`) | `played` | Principals at one place together. |
| **A principal alone off-screen** (`offscreen.principals.alone`) | `told` | A principal with no other principal at its place. |
| **Supporting characters off-screen** (`offscreen.supporting`) | `told` | Supporting characters. |
| **Extras off-screen** (`offscreen.extras`) | `off` | Extras. |
| **The world's own step** (`offscreen.world`) | `engine` | Whether the GM passes each turn's time with the world's whole step. |
| **A reality where no principal stands** (`offscreen.realities`) | `rest` | Its clock waits until the story comes back to it (`rest`), or it runs with the world's step (`engine`). |
| **The shortest span worth playing** (`offscreen.shortestMinutes`) | 60 minutes | Story time that must pass before someone's time is played or told. |
| **The longest span one scene plays** (`offscreen.longestMinutes`) | 480 minutes | Story time one table off stage plays at most. |
| **Tables off stage at once** (`offscreen.atOnce`) | 1 | How many tables off stage play at the same time; one more waits for a place. Each counts among **Jobs at once** (`jobs.atOnce`, 4 as shipped) as well. |
| **Off-screen scenes while you are away** (`offscreen.whileAway`) | on | Whether tables off stage go on while no page of yours follows the chat. |

Each casting's dial takes `played` (their sessions play the span at a table off stage), `told` (the Co-writer settles it in a few lines and the keeper records perceptions), `engine` (the world's step alone: their routine moves them) or `off` (nothing). A character's own sheet can say otherwise for that one character ([Cast](#cast)). A parked character is left out.

**While you are away.** As shipped, tables off stage go on while no page of yours follows the chat. With **Off-screen scenes while you are away** off, once the last page that follows the chat stops following it, its off-stage tables are held where they stand, and one that would begin waits; they go on when a page follows the chat again.

**Weather patterns, money books and vehicles.** Three areas of the world engine also give agents finer control during play:

- **Weather** (`weather_set`, `weather_read`, `weather_clear`): the GM can hold a weather pattern with a temperature (`temp`), an `until` condition, and timed `stages` (each a state, temperature and duration). A held pattern is never overwritten by the world's own step, and `weather_read` answers a region's or place's current weather and course at the staged clock or any hour `at`.
- **Money and orders** (`pay`, `money_journal`, `money_move`, `order`, `calc`): `pay` names on its first line the exact account it drew on and whose it is, flagging when another party's account was charged and naming `money_move` to correct both accounts; `money_journal` reads a party's or account's postings over a span; `order` records an order that falls due and is received in a second call; `calc` handles sums, shares, percentages and tax; and **Check the books** on the [World page](#world) has the Clerk audit each party's postings against the story and propose corrections for your approval.
- **Vehicles**: reads answer in tiers (`tier`), agents can record **Tires**, **Fluids** and **Service history** (shown on your Garage card), `colour` normalizes to `color`, a vehicle's interior can hold a grid (`map_lay` on a vehicle), and `item_merge` merges a vehicle that was recorded once as a thing and once as a vehicle.

## Realities

A chat can hold more than one **reality**: the engine's whole state of a world (its places, people and things, their values and facts) with its own clock and calendar. A chat starts with one, its own world's. Another is opened when the story needs one: another world the characters cross into, or a copy of this one as it stood at an earlier turn. The story's record (its beats and threads, and the cast's records) stays one across them all.

- **Opening one.** The Author or the GM opens a reality with the tool `reality_open`: from one of your stored worlds, at its newest revision, or as a copy of a reality as it stood at the end of a turn of the chat. It is given a name and an id (`r2`, `r3` and on). Nobody is in it but who its world or its copy holds.
- **Linking one to another world.** The GM can link a reality it opened to another of your stored worlds, or to another revision of its world, with the tool `reality_link`: from then on that reality is read against that world, its clock and everyone in it going on as they were. So a copy of the past can be brought up to its world's newest revision, or a reality turned into another world. A thing of a kind the linked world does not define stays as it was, listed as not applying: that world's rules pass over it. The chat's own reality is never linked: it follows the chat's world, which you move on with [Upgrade](#upgrade); for another world or revision, a reality is opened from it. A swipe of the reply takes a link back.
- **The scene's reality.** The scene is in one reality at a time. The world state the Author is given each turn is that reality's, and names it at its top while the chat holds more than one. Every engine tool works in the scene's reality unless the call names another, and the tool `realities` lists them all, the scene's first, each with its world, its clock and who of note is there.
- **Travel.** The tool `travel` moves people from one reality to another as one act, whole or not at all: they arrive at the place named with all they wear and hold (or with what the call names), and can take the scene with them. Where they left, they stay known, marked away, owning what they owned; nothing there sees them, and no routine moves them, until they come back. Money held in accounts does not cross. Where the world they go to has no kind for a traveller or for something carried, nothing travels, and the agent is told which kinds that world lacks.
- **Coming back.** Someone who comes back to a reality comes back as the same person, by the same id: never as a second of themselves. What their kind defines in the reality they return to is taken from them as they arrive, and the rest stays on the self they left behind, marked away there in turn.
- **Its own clock.** A reality's clock moves only when time passes there: one the scene is not in moves on only when an agent passes time in it by name.
- **What a character knows.** A character's own session knows only the realities its character stands in, present or away.

Opening a reality, travel and a move of the scene are changes of their turn like any other: the turn's page lists them ("a reality opened", "someone travelling between realities", "the scene moved to another reality"), and a swipe or a delete of that turn takes them back.

**Looking into another.** Where the chat holds more than one, the [World](#world) page, the [GM](#the-gm-page) page and [the map](#the-map) show a **Reality** picker, the scene's first, marked **(the scene)**. Pick another to look at it: **Looking at** and its name says that the page only looks there, and what changes things is not offered until you pick the scene's reality again (**Back to** and its name). What you change on these pages is changed where the scene is.

**Which reality you see.** While the chat holds more than one, the HUD names the reality the scene is in beside the time (and in its World details, and in the status line on a phone), and the map names the reality it shows at the head of its trail. Someone away in the reality a page looks at is shown away: on the World page by **away in** and the reality they went to, in Browse, in the Tree and on their own page, and a level they left lists them under **Away from here**; on the GM page, by **Away in**.

## Realism

Realism is how closely a world keeps each part of life. It is set per **domain**, each at a level from 0 to 4: **Off**, **Narrative**, **Simple**, **Detailed** or **Simulation**. The domains are **Money**, **Gear**, **Vehicles**, **Cast life**, **Relationships**, **Space & travel**, **Calendar & time**, **Weather** and **Sheets & checks**.

A higher level keeps a domain more exactly, and the play views show and list more of it: Money 1 is a wealth band, Money 4 the full books; Space 2 is places and routes, Space 3 adds grids and positions. A level never decides whether a change is applied: every write is applied, and every report made, at every level. The world state the Author is given each turn opens with the chat's realism, level by level.

**Presets.** A world's realism starts from a preset:

| Preset | Money | Gear | Vehicles | Cast life | Relationships | Space | Calendar | Weather | Sheets | Band caps (Leads / Supporting / Background) |
|---|---|---|---|---|---|---|---|---|---|---|
| **Story** | 1 | 1 | 1 | 1 | 1 | 2 | 2 | 1 | 1 | none |
| **Grounded** | 2 | 2 | 2 | 2 | 2 | 2 | 3 | 2 | 2 | none / none / 1 |
| **Simulation** | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 3 | 3 | 4 / 3 / 2 |

Moving any level yourself makes it **Custom**.

**Tiers and bands.** Not everyone is kept as closely as your own character. Every character has a **tier**, one of the world's own (**Build → Tiers**), and each tier belongs to a **band**: **Leads**, **Supporting** or **Background**. A band can cap each domain, and a character is kept at the lower of the domain's level and their band's cap. Your own character is never capped.

**Where it is set.** A world sets its realism in **Build → Realism defaults**, and a chat takes its realism from its world as it starts. On the World page, **For this chat** sets one chat's own: each part of life's level and each kind of person's cap (a dash is no cap). It holds from now on, as your own edit with **Undo**: nothing already recorded changes, a part you set lower stops working out detail, and setting it back does not fill in what it skipped meanwhile. Where the world's ruleset needs a level (its **Level floors**), the chat cannot be set below it ("This world's rules play … at … or higher, so this chat cannot be set lower.").

**Things you say you have.** The claims policy decides what the **Add** on a panel does when you say you have something the world doesn't: **Make it real** adds it at once (a key, a weapon or a document asks you first), **Ask first** asks before it is added, and **Hold me to the world** hides **+ Add**. **Ask first above the world's claim cap** makes something priced over the cap ask first under Make it real. A world sets it in **Build → Realism defaults**, under **What you add that the world doesn't have**, once **This world sets what the Add on a panel does with them** is on; not set, a chat plays it by its realism preset (Story makes it real at any price, Grounded up to the claim cap, Simulation asks first). **For this chat**, on the World page, sets one chat's own from now on (what you added before stays), and **Follow the world again** goes back to the world's. In what you type, a thing you say you have is the Author's to weigh, with `SIMULATION.md` and the lore.

## How checks are decided

A **check** is the dice an action of the world rolls: a stat or a skill against a difficulty, with outcomes such as success and failure (see [Checks, pools, progression and sheets](#checks-pools-progression-and-sheets)). In RPE the game master rules by the world's actions and checks. They are what it rules with, not gates in code.

- **Who rolls.** As shipped, the GM rolls when an outcome is uncertain and it matters, so that chance decides it, and says what was rolled and why (`SIMULATION.md`, "Dice"). The Author asks the GM when something is contested, costly or risky.
- **How.** The GM carries out one of the world's actions with the operation `act`, naming the outcome it ruled, or leaving it out: then an action of one outcome takes it, and an action with a check has its check rolled by the world's rules. The tool `roll` rolls dice or one of the world's checks for someone, records the roll with what it was for, and gives its id, which a later change can cite as its source. `checks_odds` reads an action's odds and changes nothing.
- **Requirements advise.** An action whose requirement does not hold (you would need something you do not have) is carried out all the same, and the answer says which requirement did not hold. What to do about it is written in `SIMULATION.md`: as shipped, apply it and let the report stand, so that it can be put right later. To make the rules bind, change that paragraph.

**The world's rules for checks.** A world can set how its checks are decided in **Build → Ruleset**, under **How checks are decided**: **When checks roll** (**Every check**, **Only risky ones**, **Only where marked** or **Never**), the lines under which **Sure things pass without a roll** and **Hopeless tries fail without a roll**, and **Retrying a failed check** (with **Time that counts as a change**). **Start from** offers **Narrative-first**, **Balanced** and **Crunchy**; any change makes it **Custom**. **For this chat**, on the World page, sets the same for one chat from now on (a roll already made stands), with **Follow the world again**. These rules apply wherever a check is rolled by the world's rules: an `act` with no outcome, and the odds the actions sheet shows. What a world's file still holds of the previous build's judge (how a described approach counts, who settles a check) is named at the foot of Build's sheet, under **Kept in the file, not used by this build**.

**What you see.** The actions sheet shows each action's odds before you pick it, and what the world's rules will make of it. After the turn, the turn's page lists every roll and ruling in its engine lane.

## Swipes, edits, deletes and branches

A **turn** is one reply attempt. Every change RPE records belongs to the turn that made it, and RPE's record of the chat follows the messages Lumiverse shows. At the start of every turn, RPE compares the chat as Lumiverse has it (which messages, which swipe shows, what each says) with its own record, and tells the Author what it found. What the Author is asked to do on each such turn is a [workflow](#workflows) handed to its briefing whole, beside `TURN.md`: `swipe`, `delete`, `edited`, `earlier`, `continue`, `impersonate` and `unplayed`, each in `workflows/`, to read and change as any file.

### Swipes and regenerates

A swipe or a regenerate is another attempt at the same turn: a new turn beside the earlier one, which starts from the record as it was before the earlier attempt. Its start names the workflow `swipe` (`workflows/swipe.md`). The earlier attempts stay in the turn's folder under `previous-attempts/`, each with its reply, its intent record and anything you typed about why.

- **Keeping outcomes (`another-telling`, via `play_carry`).** As shipped, when you ask for another telling of the same outcomes, the Author calls `play_carry`: RPE carries onto the new attempt what the earlier attempt staged before its reply (the clock as moved, positions, rulings and their exact dice draws, table payments, spots and pre-reply Promises), the turn's windows (`outline`, `play/<name>`, `sandbox`, `told` — never `reply`) as they stood at release, each cast session's played pieces up to release, and what reached each person at each table. Nothing of the earlier telling or post-reply recording (keeper, Clerk, take-in, delivered Promises) is carried, so the narrator tells the same played events afresh and post-reply work runs again on the new telling.
- **Starting afresh (`afresh`).** When you ask for a fresh swipe — or when the Author does not call `play_carry` — nothing is carried and the turn is played again from the start with new rolls.
- The composer's **Swipe** control asks for one way (**another-telling** or **afresh**) with an optional line of what was wrong (see [The composer](#the-composer-depth-and-swipe)).
- What you asked for with the turn you swipe (its **Depth**, a press in the play views) is asked again of the new attempt.
- What you record belongs to the attempt you keep. Show another swipe on the newest reply, and that attempt's record is the chat's, its own changes intact.
- Flip an earlier reply to another of its swipes, with later replies still after it, and the later turns are kept and their changes applied again on top of the swipe now showing. A change that no longer applies there is listed, never dropped silently: the next start tells the Author which stretch to look over, and the world state lists what no longer applies.
- What every session lived in an attempt goes with it, the company's and the characters' alike: each goes on from where it stood before that turn (unless `play_carry` keeps the pre-reply play), and showing the attempt again brings back what it lived there ([Characters' own sessions](#characters-own-sessions)). Any post-reply owed work or table off stage the replaced attempt started is stopped by its tag and leaves with it.

### Edits

- **A reply you edit** in Lumiverse: the turn is marked **edited**, on its page and under the reply, and at the next turn the Author is told the text before and after. The text that stands is what happened, and the Author settles both lanes against it. **Settle now** has it do that at once (below).
- **A message of yours you edit**, with turns after it: the later turns are marked "an earlier message edited", and the next briefing names the stretch after it, for the Author to look over.
- **A reply Lumiverse saved differently** from what RPE released is marked **saved otherwise**.

How much the briefing gives of edited replies is **Edited replies in the briefing** (`briefing.editedTokens`): every one in full, as shipped.

After an edit of either kind the next briefing is handed the workflows `edited` and `earlier` whole; `edited` comes too when a reply was saved otherwise or cut short, and `earlier` when later turns were played again on another swipe of an earlier reply.

### Deletes

Delete a message and its turns leave the chat's story: everything they recorded goes with them (the world's changes, perceptions, memories, beats, the Author's records and notes, and what the characters' own sessions lived in them), and the record is as it was before them. The next turn's briefing names the turns that are gone, and is handed the workflow `delete` (`workflows/delete.md`): as shipped, the Author does not refer to what was deleted, checks the scene, and takes your new message on its own terms.

A deleted turn stays on the Turns page, marked **off the path**, as does an attempt you swiped away from.

### Continue and impersonate

**Continue** extends the same turn: the Author adds to what it recorded and does not start over. The Turns page shows the turn as continued, and **Where a continue went on from**. **Impersonate** has the Author write as your character, briefly, in their voice, and change nothing in the record.

### Branches

A branch in Lumiverse is a new chat whose turns point back into the chat it was branched from, so the history they share is shared, not copied. Turns played in the branch are its own. Until the branch has a turn of its own, what would write to its newest turn (a strike on the Cast page, Settle now) is refused, because it would go into the other chat's history too. The branch's characters start as their own sessions stood in the source chat at the branch point, and go their own way from there.

### A stretch played without RPE

Replies written while the chat was on another connection, after RPE's first turn in it, are a stretch played without RPE: the Author is told the range, and as shipped it records what matters of it, in passing or as a job. The line under each of those replies says **Made without RPE.**

### Revising a past turn

To have a past turn played again with a change ("in that turn, she turns the offer down"), ask the Assistant, in a thread of the chat. It finds the turn with you, says back which one and what will change, says what will happen, and starts only on your yes ([The Assistant](#the-assistant)).

- **What it does.** The Author writes that turn again, on a copy of it: from the prompt that turn had, with your words as what to change and the turn as it was in front of it. It takes out what no longer happens, records what happens instead, and rewrites the reply. It runs as a turn does, and costs a turn's work.
- **Where the text goes.** As shipped (**Where a revised reply goes**, `turn.revise.reply`: `swipe`), the new reply is added in Lumiverse as a new swipe of that turn's message, and shown. Nothing is edited or deleted: the earlier reply stays as the swipe before it, and one revision adds one swipe at most. With the setting at `paste`, or where Lumiverse refuses the swipe, the text is kept for you to paste as the message's text yourself, with Lumiverse's refusal whole; once what it refused is mended, the Assistant can try the swipe again ([the setting](settings.md#revising-a-past-turn)).
- **What follows.** The turns after it are applied again on the new reply, as after any flip of an earlier swipe ([Swipes and regenerates](#swipes-and-regenerates)): what of them no longer applies is listed for you, never dropped. Each session that lived the turn (the heads that worked in it, the characters it touched) is told, without being woken, what that moment was and what it is now, in the terms that one knew.
- **Undoing it.** Flip that message back to its earlier swipe in Lumiverse: the old attempt and its record show again. RPE flips nothing itself. A revision still being written, or one that waits for you or failed, the Assistant discards on your word; one that stands as a swipe is undone by the flip alone.
- **Turns it cannot revise.** A turn while another turn of the chat is going on, a turn not on the chat's path as it shows now, a turn the chat shares with the chat it was branched from, and a turn whose prompt is no longer kept. RPE says why, in its own words.

On the **Turns** page a revision is listed as **A revision of turn** and its number, with where it stands (**Being written**, **Added as a new swipe**, **Waiting for you to paste**, **Failed** or **Discarded**). Under it: what you asked; where its text went (the swipe of which message it was added as, the text to paste with Lumiverse's refusal, or why it failed); the later changes that no longer apply on it, each with its turn; how many later turns were applied again on it; and the sessions told.

### The Turns page

**Turns** lists every turn RPE has played in the chat, newest first: what it was (**New reply**, **Swipe**, **Regenerate**, **Continue**, **Impersonation**, **Settle run**, with **gone on with** where a Resume or **Go on** continued it), when, how long it took, its calls, tokens, cost in money and what its tokens weigh (see [What is spent](#what-is-spent)), the jobs and post-reply work it started, its marks, and where it stands (**Open**, **Replied** while post-reply work is owed, **Settled**, **No reply**, **Stopped**, **Stopped at a limit**, **Failed**). A turn the migration carried is marked **carried**, and opens to what the old engine recorded.

A turn's own page reads directly from the turn's ledger and shows its sections in order (each shown only when it holds something):

- **Waiting on**: while a reply waits, names the one thing it is waiting on (who, what, and for how long), and how many pieces wait on one head.
- **The message**: your message, depth, swipe mode and feedback, and any play-view presses.
- **The outline**: each beat from the `outline` window with its mark, people and any amendment.
- **Work**: every piece of work tagged with the turn — who ran, woken by whom, its status (`working`, `waiting on …`, `done`, `failed`, `stopped`), calls, tokens, cost and time — each row opening that piece's trace on demand. Calls, tokens and timings are yours alone unless **Show the agents what their work took** (`turn.figuresToAgents`, off as shipped) is switched on.
- **The reply**: each part written (`write_reply`), who wrote it, which beats it tells, when it went out, any beat played at a table, anything **Played for your character** by the understudy, and every picture drawn during the turn (including any drawn picture that was paid for but could not be kept to disk).
- **Improvised**: every improvised thing made in the turn, with who made it, anything that stood near it, and its `improvise.*` box, with **Accept**, **Mend** and **Strike** buttons in place.
- **Trials**: every named `trial` opened in the turn, who owned it, whether it was **kept** or **dropped**, and what it drew.
- **Promises**: every Promise made or touched, what is settled and owed, and whether it is delivered or still outstanding.
- **Owed**: every post-reply item (`story`, `cast`, `landed:<person>`, `take-in:<person>`, `engine`, `offstage`, `close`), whether it is `open`, `begun` or `closed by …`, and any person's objection to a told beat.
- **What landed otherwise**: what each person was told had changed or landed differently in the telling.
- **Said to each person**: what lanes and referees said to each character's session during the turn.
- **Written over a later turn**: any post-reply write that overwrote a value a later turn had already set, naming both turns.
- **The engine's faults**: any `friction` lines heads or referees logged where the engine got in the story's way.

Below the ledger sit the detailed views: **Marks on this turn**, **Timings**, **Tokens** and **Cost** (by agent, by request part, cached vs uncached, billed vs reckoned), **What the Author was given**, **The prompt's front**, **Intent record**, **The Author's record of the turn**, **Where the tokens went**, **The review card** (with **Undo it** and **Questions asked on it**), **Who perceived the turn**, **Quests it touched**, **Threads it left open** and **Unsettled**.

At the top of the page, controls let you act on the turn: **Stop**, **Pause**, **Resume**; **Go on** for a turn cut by a restart or held past `reply.wholeHoldSeconds` (tells each session with unfinished work of this turn to go on, and brings the reply); **Record now** (begins whatever post-reply work the turn still owes); and **Stop what is owed** (stops post-reply owed work without touching the reply). Where definitions from an earlier build ran the turn, a banner notes that this build's shape is not in force; where the engine lane is at `never`, a banner notes that nothing is staged, promised or delivered. A turn whose reply ended empty says **Its empty reply is still in your chat**, with the setting that would take such replies away.

### Settle now

**Record now** (on the Turn page) begins whatever post-reply owed work (`story`, `cast`, `engine`, `offstage`) a turn still owes to the keeper, Clerk and director. **Settle now** (on the Turns page, on the newest turn's page, and under a reply whose record was not finished) runs the Author on the chat's newest turn against the chat as it reads now — useful after you edit a reply in Lumiverse. Neither writes a reply or adds anything to your chat; both wait while a turn of the chat runs and are refused in a branch that has no turn of its own yet.

## The world's record, and who may see what

RPE keeps four records for a chat: the world's state, the places and quests, each character's record, and the story record. The Author reads them at every turn, and the agents write them through their tools as the turn's changes, so a swipe or a delete takes them back with the turn. You can read each on its page and correct it, as your own change, which the Author is told of at the next turn.

These pages show the records whole: secrets, the Author's plans, what a character knows that yours does not. What your own character knows is on the [Play page](#the-play-page), which shows only that.

### World

**World** shows the chat's world in five views, chosen on a bar under its header: **Overview**, **Browse**, **Tree**, **As given** and **Between**. It opens on the Overview. **As it stood** picks the turn a view shows the world at, the chat's newest or any turn RPE played, and the choice is kept as you move from view to view; Between has two of its own. Until a turn has been played on RPE, the page says so and shows the world as it stands.

- **Overview** is what stands in the world now, as the Author is given it, drawn as a page and not as the briefing's text. At the top are the clock and sky and where the scene is. Then come **Here** (who is at hand and what they hold, with what is around), **Above**, **Due ahead**, **Fell due**, **Open**, **Changed last turn** and **Unsettled**, and **The rest of the world, in outline**, closed. A line says which turn it is of, how many tokens the sections after Here took of the number they may take, and how many edits of yours were made since. A line opens the level in the Tree, the thing in Browse, or the quest on its page. The number they may take is **Tokens of the World page's Overview** (`pages.worldOverviewTokens`, 16,000 as shipped); the Author is given the chat's own **World state: everything else** (`worldState.tokens`, 4,000 as shipped), so the page can show more than the Author gets, and at that number it shows what the Author would get. Where no turn has been played, or the world state's layout is switched off for the chat, the Overview says so.
- **Browse** is the world a sort at a time: **People**, **Places**, **Things**, **Groups**, **Records** and **Quests**, each a page at a time. **Filters** narrow a list: **Only what is in the scene's place**, **Within a level**, **Held by**, **Tier** and **Gone**. The search box asks the world's own search, the one the Author's `world_search` runs, for a name, a word of a description or a fact, among **Any sort** or one. A row opens the thing's detail: its level as the Tree holds it, each value with where it comes from and the change that wrote it, the facts recorded beside it, what it holds, **Systems**, and **History** of each value turn by turn. The ways on are **In Tree**, **On the Places page**, **On the Cast page**, **Edit in GM → People** (see [The GM page](#the-gm-page)) and, for a quest, which is no level of the tree, **On the Quests page**.
- **Tree** shows the world as one tree: the world, its places, the people and things in them, their groups. Open any level to any depth (**Fewer levels**, **More levels**, **Up a level**, **The whole world**). Each value says where it comes from (its own, inherited from a level above, or kept by a game system) and which change last wrote it; facts recorded on the same key stand beside it and never overwrite it.
- **As given** shows the world state exactly as the Author was given it at the start of a turn, as the text kept in that turn's folder. A turn whose folder was pruned no longer holds it, and the view says so.
- **Between** shows what changed along the chat's path **From** one turn **To** another, or to the chat's head with your edits since. The changes are grouped by the level of the world each is about, each worded by its kind, with its turn, its lane and who made it; **yours** marks your own edit and **not applied** a change that does not apply at the later turn; for each part a change wrote there is a way into that part's history. A level opens in the Tree.

Where the chat holds more than one [reality](#realities), a **Reality** picker stands under the bar, the scene's first. Picking another shows that reality in Browse and in the Tree, to look at only: the Tree shows its values alone, without **For this chat**, the controls on each level and value, or the things browser, and Browse's search finds only in the scene's reality. The Overview and As given stay the scene's, since that is what the Author is given, and say so.

In the Tree, **For this chat**, above the tree, is what this chat plays by on its own: **How closely life is worked out** (each part of life's level, and **Caps for each kind of person**), **When you add something the world doesn't have** (the claims policy) and **How checks are decided**. Each says whether **This chat follows its world** or **This chat sets this for itself**. A change is your own edit from now on, over nothing already recorded, with **Undo**; the claims and the check rules have **Follow the world again** (see [Realism](#realism) and [How checks are decided](#how-checks-are-decided)).

In the Tree too:

- **History** reads a value's changes turn by turn.
- **Change** and **Remove** change a value as your own edit, with **How exact** and **Tell the Author at the next turn**, and **Undo**. **Add a value or fact** adds one to a level.
- **Systems** shows what each game system keeps at a level (money, gear, a person's sheet), as the system keeps it.
- **What the time brought due** shows, where it concerns, what a turn's time listed.
- After you flip an earlier reply to another swipe, the page lists the later changes that no longer apply.
- The things browser stands below the tree: who has what and where, a thing's page with its history, and **Tidy up**, which finds holds that cannot be (a sofa on someone, a coat worn and lying elsewhere) and offers the fix for each, or **Leave it**. Nothing is fixed by itself. Whether each turn's world state lists such holds is **Tidy-up findings in the world state** (`things.tidy`), which follows the world's own switch until you set it. **Keep in the world** copies what the chat made in play into the world's draft in Build.

#### Improvising, trials, spots, Promises and building further

On **World → Overview**, three panels expose the world engine's ongoing upkeep alongside the tree:

- **Promised, and not yet built**: every outstanding **Promise** (`promise` / `deliver`), showing what is settled, what is still owed, which turn made it and how long it has stood, each with **Deliver now** to start a delivery job of the Clerk's immediately.
- **Could be built further**: places the story has played in that can be fleshed out beyond what a moment needed (surrounding rooms, contents, keepers), each with **Build further** and **Leave it**. **Building places further** (`worldState.buildFurther`, `weighed` as shipped; also `all` or `asked`) sets whether the Clerk weighs places against `author/notebook/course`, builds every played place, or waits for your press. Building further only adds — it never moves anyone or anything a turn placed, and RPE holds a `build-further` job while a turn is playing in that place.
- **Check the books**: starts a Clerk job (`for: books`) that goes over each party's money postings against the story and proposes corrections; nothing is posted without your approval.

How these work in play:

- **Look before making, and the six `improvise.*` boxes.** Before making anything new (`spawn`, `place`, `stage`, `promise`, `fact`, `quest`, `story_record`, `cast_update`), an agent checks what already stands near it (`near: true` returns matching world records, lore bound to the place and its parents, lore search hits, people's lore and story records without creating anything; making without `near` returns the same list alongside the new record and names the merge/remove call if it duplicated an existing entry). Anything made up is tagged `improvised` (legacy `invented` reads the same) and governed by six settings under **Story and characters → Improvising**:
  - `improvise.detail` (`free` as shipped; `marked`, `asked`): passing detail with no name (light, a gesture, a passer-by — never a place).
  - `improvise.things` (`marked` as shipped; `raised`, `asked`): people, places, ways, things or prices not in lore, story or world.
  - `improvise.past` (`marked` as shipped; `raised`, `asked`): what a person says of their own past not in their record.
  - `improvise.lore` (`raised` as shipped; `marked`, `asked`): something made up that bears on lore or the story's course.
  - `improvise.commitments` (`raised` as shipped; `marked`, `asked`): a promise, plan, debt or errand reaching past the scene (recorded as a `thread` with `by`, `end` and `told`).
  - `improvise.facts` (`plausible` as shipped; `looked up`, `asked`): real-world facts in a story set in the real world.
  Items set to `raised` are weighed by the Co-writer before release; items set to `asked` put a chip under the reply while play goes on; every improvised item appears on the Turn page under **Improvised** with **Accept**, **Mend** and **Strike**.
- **Trials (`trial`).** Any world-writing tool takes `trial: true` (dry run, keeps nothing) or `trial: "<name>"` (a named working copy of the turn's staged state that survives restarts). The GM and referees open named trials (`trial` with `open`, `keep`, `drop`, `list`) for tables (at a beat's hour, without moving the turn's clock) and for time spans (`keep` with `until` re-runs up to the beat with the trial's exact dice draws, leaving the rest for later). Dropped or unkept trials leave settled world state untouched; every trial and its draws appear on the Turn page under **Trials**.
- **Spots (`world:spot` and `stage`).** Rather than dumping a whole city into context, agents inspect a beat's spot (`world:spot(<beat>)` or `world_query` with `spot`): the spot whole, each parent level in one line, and what lies beside it. Past `worldState.spotLines` (40 as shipped) people and things group by position; past `worldState.besideLines` (20) nearby places show nearest first with a count. `stage` builds a beat's spot in one call (defaulting grid size to `worldState.spotSmall` `8x6`, `spotMedium` `12x8` or `spotLarge` `20x14`), places a spot along a route (`way` and `along`), lays grids inside vehicles (`map_lay` on a vehicle), and marks any detail not yet supplied as a **Promise** rather than refusing or guessing.
- **Friction (`friction`).** Any head, referee or keeper can log an engine fault with `friction` (the surface, what the story needed, and what had to be done instead). It changes nothing in the world and shows on the Turn page under **The engine's faults**.

### Places and quests

**Places** lists every place of the chat, the world's own and those made in play, searchable a page at a time. A place opened shows its record, now or as it stood at a turn, in nine parts: **What defines it** (the lore entries bound to it), **Its base** (which you can write over with **Write it as your base**), **What the story changed there since**, **Its features**, who and what is here, its ways, who may enter and its doors, its history and who knows of it. Its grid, where it has one, shows everyone and everything on it: pick a person or a thing, then tap a square, to move them there at once, with Undo. A grid the chat made has **Keep in the world**. The records are read only while the gate is open.

**Quests** shows every quest, secret, puzzle and agenda as the Author keeps it: what it is, its stages with what moves each on and, for each stage the story has moved it past, how that stage ended (done or failed) and why, who and where, its stakes and rewards, how much of it you are shown, how it closed, and its history, each move with its turn. A quest standing on an end stage reads closed, as that stage ended it. **What you see in your journal** shows each quest as far as it lets you see: the whole quest, only its name and the stages named, or nothing.

### Cast

**Cast** lists every character the chat knows, by casting: the **Principals**; the supporting characters under their group (**Supporting:** and the group's name, with how the ensemble that plays them stands), then those in no group; the **Extras**; and those **Not cast yet**. **Find a character** searches their names, lines and groups. Opened, a character is their **sheet**: everything on their record, struck entries included, secrets and plans shown, in sections:

| Section | What it holds |
|---|---|
| **Who they are** | Their base, drawn from their sources, with growth laid over it as the story changes them. |
| **How they look** | Their appearance, a part of the base: **Write how they look**. |
| **How they speak** | Their inner voice and **lines of their own**, parts of the base: **Write how they speak**. |
| **Their past** | Their background, and their history with its beats. |
| **What they want and plan** | What is on their mind now, wants and plans first, with how many things it holds and their size, what waits on the record (perceptions not taken in, carried files not filed), and **Put in order**. |
| **Whom they know and how** | Their relationships. |
| **What they know** | Their knowledge and their perceptions, and the turns they were on stage in and have no perception of. |
| **What they remember** | Their memories by strength, and what waits for their own agent. |
| **What they own** | The world's person they are, where they are while away, their game side and their money. |
| **The lore bound to them** | The sources their base was drawn from (the card, a persona, lore entries), read live in Lumiverse. They stay sources of text: no part of the sheet is taken from them. |
| **The notes kept on them** | Your notes, each tied to the turn it was written in, and the mind files the migration carried, word for word. |
| **Casting** | Its casting, group and parking, and each casting written of it. |
| **Their session** | The session that plays them, and its settings (below). |

**How much each casting has.** A **principal** has the whole sheet and a session of its own. A **supporting** character has the short sheet: who they are in two lines, how they look, a few lines of their own, what they want, the people they meet, what they remember as the session that plays them kept it, its group, and that session: its group's ensemble, or a session of its own while it is in no group. An **extra** has its line, and the GM's lane voices it. Every section that holds anything shows whatever the casting; an empty one outside its casting's share is offered under **Add to its sheet**.

In the sections:

- **Who they are**: each source marked current, changed, not drawn from yet, or gone. Growth a character's own reflection proposed is laid over the base only once the Author accepts it; until it decides (accepts or strikes it), the entry under **Growth** is marked **proposed: waits for the Author's decision since message …**, and from a turn after, the rule `growth-waiting` reminds the Author at each turn's start.
- **What they want and plan**: a character's mind is what is live in it now: what holds its attention, what it feels, believes, wants, means to do and hides, a few things of each kind. Its own session keeps it true as it plays: it changes a thing that has shifted, takes off what is settled or done, and adds only what newly holds it. What happened to it is no part of its mind: that is a memory. It is shown the newest of its mind whole and a line for each of the rest (`cast.mindTokens`), and reads the rest back when it wants it. **Put in order** starts a job in which the character's own agent brings its whole record in order. It takes in what it has perceived and not taken in. It files what an earlier build left with it (its old mind files and the notes kept of it) into its memories and how it feels about people, and marks each filed: the files stay on its record, and are no longer put before it. And it goes through everything on its mind: what is live stays, what happened is kept as a memory, what is settled comes off. Nothing it lived is lost. A chat played on earlier builds will have all three waiting. The job runs on your account, and only on your press: on one character, or on every character with something waiting.
- **What they remember**: a memory fades over story days unless it matters or is recalled, and a faint one shows as its gist. As shipped, when a principal sleeps or days pass for it, the keeper has its session dream, which settles what it lived into long-term memory. The settings under **Characters and their memories** set how fast (`cast.fadeDays`, `cast.topOfMind` and the rest).
- **What they know**: a perception is what reached the character of a moment it was on stage for. Every principal and supporting character on stage gets one; extras do not. A character's memories and beliefs are built from them, by its own session. As shipped, the rule `perceptions` says who writes one, what goes in it and when, and the rules `perceptions-owed` and `perceptions-missing` remind the keeper of one that is missing.
- **What they own**: the world's person it is, and its game side; **Away**, while a principal is off stage, where it is and what it means to do; its **Money**, as **GM → Money** shows it, with the GM's controls (see [The GM page](#the-gm-page)). Where the character is none of the world's people yet, the section says so and asks you to name the person.
- **The notes kept on them**: **A note on them**, with **What it is about (optional)**, and **Keep the note**; each note shows the turn it was written in, with **Change it** and **Take it away** (or **Bring it back**). A note is your own change, and goes with its turn as any record does.

**Casting.** **How large a part it plays** sets its casting, and **Pin it** keeps your casting over the Author's until you take the pin away. **Its line** is the part it plays, in a few words. **Its group** names the group a supporting character belongs to: the characters whose casting names the same group (written the same, whatever the case) are played together by one ensemble, a session of the chat for that group, which plays each as themselves and keeps each one's knowledge apart. A supporting character in no group is played by a session of its own, as a principal is, until you give it one. **Parked** rests its session: it is not woken, off-screen life leaves it out, and its sheet stays; unparked, it comes back with its window as it rested. **Castings** lists each casting written of it, with who wrote it. When the Author or the GM makes a supporting character a principal and clears its group, its ensemble hands that character's new session what it lived as them.

**Their session.** Who plays them: its own session (`character:` and its id) or its group's ensemble (`ensemble:` and the group); an extra has none. How it stands: **idle**, **at work now**, **waiting on an answer it asked for**, **listening in a window it was given**, **paused by you**, **resting** (the character is parked) or **not opened yet** (it opens at the first words said to it); its definition, tier and lane. **Its window**: how much it holds against what its model takes, as a gauge. What waits for it: things said to it, and payloads, what was handed to it to take up at its next stretch. Its last work: the turn (and the job) it was in, when, how it ended, its calls and tokens, and **Its last words**; where that work failed, its cause as it was recorded. Its settings, each written as you set it:

- **The profile it runs on**: the chat's, or one of your profiles, for this session alone (`standing.<key>.profile`, [A session's own profile](settings.md#a-sessions-own-profile)). A supporting character's is its ensemble's, shared with its group. Once set, it is shown on the Settings page too, where it can be changed.
- **Trusted to answer as the reply**: where the Author judges it serves, this character's own words go out as the reply, by the workflow `line` ([How a turn is played](#how-a-turn-is-played)). It is off until you tick it, and counts only while **Trusted characters may answer as the reply** (`cast.line`, on as shipped) is on in the chat, as the line beside it says.
- **How it is played off-screen**: as its casting's dial (named beside it, with its value), or played, told, the engine's step alone, or not played, for this character alone ([Off-screen life](#off-screen-life)).
- **Its group** and, for a character a session of its own plays, **Parked**, as under Casting.

**What waits on its record** says how many perceptions a character holds that the session that plays it has not made memories of and about how many tokens they are, how many carried files are not filed, and how much is on its mind. **Have its agent take them in now** starts a job of yours, worked by the character's own session, in which it does; above the list, **Have their agents take them in now** starts one job for each character a session of its own plays that holds any, and says which were started. While a take-in of that character is at work, what it was given is in its hands: the page does not count it as waiting, and a second take-in for that character is refused, naming the job at work; another job of its agent does not stand in its way. A backlog is never handed to one agent whole: past the size of one batch (**A batch of what a character takes in**, `cast.takeInTokens`, 30,000 tokens as shipped), its agent is given the batches by name, hands each to an instance of itself, and settles the character's mind and relationships once from what the instances report. As shipped, the keeper starts memory work the same way, and its reminders say how large what waits is.

You can strike an entry and take the strike back; write a perception for a turn the character was on stage in and has none of; set or pin its casting, its group and its parking; redraw its base, how it looks and how it speaks among it; bind a source; name the world's person it is; and keep a note. Each is your own change, and the page says what the cast did with it. A character can be read as it stood at a turn.

**Your character's understudy (`cast.understudy`).** One setting governs how far your own character is played when your message does not say what they do (carrying any earlier `cast.playerMind` setting: on becomes `spirit`, explicitly off becomes `off`):

- **`off`**: never played; no mind is kept for them, and play stops when a moment needs more of them.
- **`mind`**: a `character` session (running under `playing.user`) keeps their mind, memories and regards like any principal, and never speaks or acts for them.
- **`spirit`** (as shipped): that session also plays them in the spirit of what you wrote and true to who they are when a moment needs more of them, so play does not stop for small beats.
- **`free`**: it also plays them like any principal across spans you leave open.

An out-of-character line in your message bounds the understudy for that turn, and anything the understudy says or does for your character is marked on the reply's part and on the Turn page (**Played for your character**). On your first turn under `cast.understudy`, a notice tells you its current value. **Sessions** and **Live** name the session **Your character's understudy**.

**Objections (`cast.objections`).** When a person's session says that what was settled for them in a told beat is not what they would have done, **When a person says it is not what they would have done** (`cast.objections`) decides what happens: `kept` (as shipped: kept as theirs, shown on the Turn page and laid before the Co-writer, which may propose a revision), `ask` (asks you under the reply: **Keep it as theirs** or **Have that part written again**), or `revise` (the Co-writer has that part rewritten as a turn revision).

**The three Cast page presses.** At the top of the Cast page, three presses run upkeep on your word, each showing what it will call before you press and listing its jobs with the work owed:

- **Weigh what is carried**: starts one job per person (`for: weigh`) in which each session reviews its plans and wants, keeping each with its `because` reason or dropping it with a word of why.
- **Go over what is known**: starts one keeper job (`for: known`), one person at a time, comparing what each person is recorded as knowing against what they have since lived and ending or rewriting what no longer holds.
- **Prepare the understudy**: shown only when your character's understudy is not `off` and has lived nothing yet; starts a `for: prepare` job so the understudy takes in your persona and what your character has said and done in this chat without duplicating anything already held.

**What a character's session is handed and can read.** A character's own session does not carry its whole record on every call. Who the person is and how they speak lead each request; its own work so far follows; then, each time it is called on, what is new: the newest of what has reached the character since it last worked, whole, up to **Newest perceptions a character starts with** (`cast.newlyPerceivedTokens`, 6,000 tokens as shipped); who is with it now, as it sees them; what is on its mind (with each entry's `because` reason from `mind_set`); what comes to mind for who and what is here; how it feels about the people here; its game side; and when a scene opens with people it carries plans or regards toward, `cast:self(carried)` (reminded by the rule `carried`). The first time it is also given an **outline** of the rest of its record (`cast.outlineTokens`, 1,500 as shipped). A scene is named by its id under its day, never by the Author's scene title.

A character's session has two reading tools of its own, both enforced in code:

- **`look`** (with nothing, or `at`): reads the person's spot as that person may know it — only what is in the same spot or in plain view, filtered by visibility rules and grid line-of-sight (reading the table's trial when at a table, and showing only what is settled of a promised thing without revealing the Promise mark).
- **`self_read`**: opens a part of the character's own record, one entry, a day's or scene's perceptions, an imported file, or `lived` (what reached the person moment by moment, by `scene`, `day` or `turn`, even after it was taken in, so letting go of raw play never loses the way back).

The Author and heads read across cast records with `cast_query` (including `known_about`, which gathers what named people have said and learned of a matter — refused to a character's own session) and `cast:beat(<beat>)`, and record perceptions with `perceive` (including `perceive` with `table` to record an entire table's beats in one call while keeping asides and knots private, `played_to` for off-stage tables, and `landed` to deliver how a changed or dropped line landed to that window's members alone without handing over the telling). What a character's session is laid is declared in `guidance/.agents/character/context.yml` (and overridden per key in your own `files/.agents/character/context.yml`).

### Story

**Story** shows the story record as the Author keeps it: the **Timeline** (chapters, scenes and beats in the chat's order, each beat beside the message it stands for); **What the record covers** of the chat, with every stretch it does not cover or has beats for and no summary of; **The story so far, as the Author is given it** for what lies beyond the window; and the parts of the story model: **Premise**, **Threads**, **Arcs**, **You, as the Author reads you**, **Canon**, **Retcons**, **The Author's records**, the **Horizon** and the **Futures**. You can strike or correct any item, as your own change.

The story record stands in for the history the window leaves out: the Author keeps it ahead of the window, so that what leaves the prompt is still known. With **Hidden messages readable** (`history.hiddenReadable`) on, what you hid before the first message the prompt holds is history out of the prompt too, and the story so far stands in for it. The briefing's story so far fills at most a set number of tokens, the same on every model (**The story so far: tokens**, `story.soFar.tokens`, 16,000 as shipped): the newest stretches come whole, what is further back by its chapters' summaries, and what does not fit is counted in a line the Author opens with `story_query`. **Hold uncovered messages** (`history.hold.on`, off as shipped) keeps a message in the prompt until the record covers it. Above the record, the Story page has the chat's **Bootstrap** (see [Jobs and sessions](#jobs-and-sessions)).

**Hiding old messages in Lumiverse.** A long chat can have its older messages hidden in Lumiverse by RPE after each turn's reply has landed: **Hide old messages in Lumiverse** (`history.hide.by`) is off as shipped; set it to `messages` to keep the latest **Messages kept shown** (`history.hide.keep`, 200 as shipped) shown, or to `tokens` to keep the latest **Tokens kept shown** (`history.hide.keepTokens`, 100,000 as shipped), and every shown message before them is hidden, only those the story record covers while **Hide only what the story covers** (`history.hide.coveredOnly`) is on, as shipped. It never hides while a turn of the chat goes on, nor while an edit of yours waits to be told to the next turn. RPE asks Lumiverse a batch at a time (**Messages hidden a call**, `history.hide.batch`, 100) with a pause between calls (`history.hide.pauseMs`, a second), so your open pages keep up; where your messages carry many long swipes, a smaller batch is safer. A hidden message leaves Lumiverse's prompt, and also Lumiverse's own chat memory and anything else of yours that skips hidden messages; RPE's agents still read its text as any other message's, and the story so far stands in for it. With Lumiverse's chat memory set to vectorize, a first hide of a long chat may make Lumiverse cut the chat's shown messages into chunks and embed them again once for each call, through your embedding provider: that is an inference from Lumiverse's code, not something measured. RPE never hides the chat's history anchor or anything after it, reading the anchor again before each call, and never hides again a message you showed again yourself; but an anchor you set on a message RPE has already hidden protects nothing in Lumiverse, which passes over an anchor on a hidden message. Turning the setting off shows nothing again; **Unhide all** on the Story page shows every message RPE hid. RPE knows its own by its record alone, so a message you hid yourself after RPE had hidden it is shown again by **Unhide all** too. A hide that fails is shown in the chat's activity line, and the next turn tries again.

### Secrets

A secret is something kept from some characters, or known only to some. You mark it in a lore entry's own text:

```
{{// Secret: The lighthouse keeper is the smuggler.}}
{{// Secret (known to Ada Lorne): The key is under the third step.}}
{{// Secret (kept from you): Tobin has already sold the boat.}}
```

Lumiverse strips every mark from a prompt by itself. In a chat that plays a world, RPE puts each one back into the prompt, marked as a secret with who holds it, unless what the prompt is cut to leaves it out: **Narrator's knowledge** (`secrets.narrator.knowledge`: `scene`, everyone in the scene, or `pov`, your character only) and **Narrator's secrets** (`secrets.narrator.secrets`: `marked`, or `omit`, left out). Both settings bind whoever writes the telling — the narrator, the Author or a character — across every read of lore and secrets, not only the chat application's prompt. A secret your character has come to hold goes in as theirs. When RPE cannot read the chat's state, every secret stays out.

A character holds a secret once the story gives it to them (told, found out, shown) and an agent records it with `perceive`. **Track who knows what** (`secrets.tracked`) and **How sure a holding must be** (`secrets.threshold`) decide when a holding counts. Build has tools to mark secrets in your books and to move an older build's secrecy into marks (see [Secrecy in your World Info](#secrecy-in-your-world-info)).

### Who may write what

Each lane's writes go ahead, wait for your word, or are left out, by the **Write permission** settings: **the story lane** (`permissions.story`), **the engine lane** (`permissions.engine`), and **tools that reach outside RPE** (`permissions.external`: the web, a command, an MCP server). Each is `auto` (go ahead) as shipped; `confirm` makes each write wait for your word; `never` leaves it out.

A write that waits shows under its turn's reply with **Go ahead** and **No**, and on the turn's page under **The review card**: each change by lane, told in words (what changed, who made it and how sure it is, what it reported, what **Undo it** does and what it would leave as it is), with **The record as written** closed under it for whoever is finding a fault, and **Questions asked on it** with **Let it go ahead** and **Do not**.

## The GM page

**GM** shows the chat as the GM sees it, secrets included, and holds the controls that change it. It is in the bar beside Live, Turns, World and Play, for the chat that is open. A bar of sections runs along the top: **People**, **Money**, **Orgs**, **Story**, **Routines**, **Edits** and **Time**. Where you are, a section and the person, party or track open in it, is the page's address, so Back and a reload bring you to it again. A link in one section to a person, a party's money or an organization opens it in the section that keeps it.

Every change you make here is your own edit, from now on: it is recorded at once, a notice says what it did, and **Undo** takes it back. **Edits** lists what you changed that is still in force.

Where the chat holds more than one [reality](#realities), a **Reality** picker stands at the top, the scene's first: pick another to look at its people, money, organizations and tracks, with none of the controls that change them. Someone who has travelled is marked **Away in** and the reality they went to.

### GM → People

**People** lists everyone and everything in the chat's world, secrets and the removed included. **Show** picks **People**, **Things** or **Everyone and everything**; **Search by name** and **Kind** narrow the list. A row says what it is, its tier and where it is or who holds it, with badges for its state.

- **Spawn someone or something**, closed until you open it, makes a new one: its **Kind**, **Name**, **Tier** (how deeply the engine simulates it), **Where it starts** (type to narrow the places, then pick one) and whether it **Lives its own day** (agendas and plans of its own). **Spawn** adds it, and the list then shows it by name.
- **Claimed by the player** appears while something the player said they had, which was made real for their actions, is still in the world. Open one to remove it.
- **A form for each one.** Open a row for its **Fields** as its kind types them (a locked field is marked, and **Add to a value** adds to a number), the sheet the world designs for it, **Where it is** (at a place or inside something; **Move to a place**; where it has a balance, **Correct the balance**), **Relations** (add one or end one), **Simulation** (its tier, **Lives their own day**, and how closely each domain is worked out for it), **Life** (its life state, who knows it, and **Also tell**, who is told of a change besides everyone with them) and **Classes and tags**. **Remove from the world** takes it out and unlinks its relations; a removed one shows **Restore**. Each save is one edit, with its own Undo.

### GM → Money

**Whose money** lists everyone the economy keeps money for (people, businesses, trusts, households and groups), found by name, your character first. Open one for its money as the economy shows it at that party's own level, with the GM's controls: money in and out, an account's status, autopay, card states, standing payments, jobs, prices and every declared field, each its own edit with Undo. A way out of the money to an organization opens it in **GM → Orgs**. Where the world plays without the economy, or the engine keeps none of that party's money in this chat, the page says so.

### GM → Orgs

**Organizations** lists every organization of the world, found by name, with those winding up or dissolved marked. Open one for its page as [Orgs](#orgs) draws it, every member named, with the GM's controls on the tabs that have them: **Money**, **Payroll** (under People), **Ownership**, **Taxes**, **Decisions**, **Plan**, **Projects** and **Property**. Below it, **Who may do what here** lists each person who holds a power there and how many. Opened, each reads "May …, as" what the power rests on, with the chain it comes through, and **Open** takes you to the person in People. What a tab opens lands where this page keeps it: another organization here, a person, an account or a thing in People, a party's money in Money, a place or a quest on its own page.

### GM → Story

**Quests and tracks** lists every quest, secret, puzzle and agenda of the world, secrets included, found by name and, where there is more than one kind, by **Kind**. Each shows its stages from top to bottom, the one in force marked **In force**, and what is true behind each stage as **The truth**. **Move here** on another stage moves the track there, as one edit with Undo. A track standing at a stage the world no longer has says so, and offers the stages to move it to.

### GM → Routines

**Everyone's routine** lists the people of the world but your own character, found by name, those the chat has changed first, marked **Changed**, with who changed them (you, the story or a message of the player's) and the role set for this chat. Open someone for how their routine binds them in this chat, and why:

- **How they follow it in this chat**: **Their routine** (**Follows their routine**, **Follows it, no invitations** or **No routine**), **Their role** (**Informative**, **Enforced** or **Off**), **How the story bends it** (**Story first**, **Balanced** or **Routine first**) and **A time skip**, each beside what the world sets and a note on what it does. **Save** keeps them; **Back to the world's way** takes them off again.
- **Their day**: the blocks of a day, each with where it is and why it is there; **Day before** and **Day after** move through the days.
- **Their routine's blocks** and **Their schedules**: a block or a schedule can be switched off for them in this chat, or this chat's change to it dropped; a schedule can be given their own version for this chat, over the world's.
- **What the story established**, where they are or what they do that their routine yields to, **Changed by the story**, and their **Invitations**.

Each change is an edit for this chat alone; the world's own routines are written in [Routines in Build](#routines-in-build).

### GM → Edits

**Your edits in force** lists what you changed in this chat, newest first, each worded in full, with **Undo**, which takes one back and leaves what came after it as it is. An edit that is no longer on the latest reply reads **Not undoable now**. The list follows the chat as it changes, a turn's changes and another page's among them; **Refresh** reads it again all the same. **Writes held for a turn** lists changes made while a turn was under way, each with what it waits on: the engine to finish planning the turn, the reply to start, or the reply to be written. **Writes refused** lists changes held during a reply that did not apply when it finished, with the reason.

### GM → Time

**The clock** shows the chat's time, with its scale beside it where the scale is not 1, and **Paused** while it is. **Pause clock** and **Resume clock** are the same as the other places that hold them (see [Time, needs and routines](#time-needs-and-routines)); **Timelapse, on Play** opens Play, where the actions sheet holds the timelapse, and **World, for this chat** opens World, where realism, claims and the check rules are set. Each control below is one edit from now on: a press says what it did and offers **Undo** and **Dismiss**, and one that would change nothing says so. A number is typed and set with **Set**, with the range RPE keeps it in beside it as advice.

- **Pace**: **Time scale**, how fast the clock runs against what happens, 1 being the usual pace and 2 twice as fast.
- **Minutes a turn takes**, by kind of scene: a turn in that scene moves the clock this many minutes, times the scale. The scene the chat is in is marked.
- **What stops a time skip**: for each kind of thing that comes due during a skip, whether it **Stops it**, **Notes it** and the skip goes on, or **Ignores it**.
- **Speed through**: for each kind of long activity, **Offer a skip** or **Skip on its own**, and **Past how many minutes** it applies.
- **How a skip is told**: **Key moments**, **A day at a time** or **A week at a time**.
- **How much a skip works out**: the most one skip works out, in **People-days** of everyone's days and in **Changes** it records.

A chat that plays no world has no clock, and the section says so.

## Lore

RPE uses your lore; it does not replace it. Lore comes from two places: **your books** in Lumiverse (every book the chat reads, or the ones **Books the lore reads**, `lore.books`, names), and **the world's own lore**, the entries the world's document holds, which Build writes and **Save to lore…** adds to. An id says which an entry is (`e-112` a book entry, `w-31` a world entry). Lumiverse still puts your activated entries into the prompt as it always does.

**The lore map.** At the start of every turn, the Author's briefing maps the lore: each entry activated in the prompt, with what it is and what it defines; entries the story has since moved past, with the note; the world's own entries whose keys match the recent chat; and, up to 12 (**Lore map, bound entries**, `lore.index.bound`), entries bound to who and what is on the horizon that did not activate. Every line gives the entry's size in tokens. The agents read any entry in full, and search every book the chat reads and the world's lore, when they need more.

**The activated lore, turn against turn.** RPE compares what each turn's prompt holds of your lore with the turn before it. The lore map says of each entry in the prompt whether it is new this turn, changed, or as last turn, and what the Author did with it then; and it lists what last turn's prompt held that this one does not. The first call of a turn holds every entry in full, as Lumiverse sent it. Once the Author has written its intent it keeps the entries the reply needs and may let the others go: each stands as one line that says what it is and how large, and comes back whole the moment the Author asks. What it let go is not sent again with every later call of the turn. **The Author's choice of lore stands** (`lore.choiceStands`, off as shipped) carries that choice into the next turn: an entry the Author let go, whose text has not changed since, starts the turn as its line; a new or changed entry always starts whole. Each entry's text is kept once for the scene, in a file of the session's cache folder, and written again only when it changes. `ACTIVATED-LORE.md`, beside those files, lists every entry the scene's prompts have held: its size, how it activated, how it stands, what the Author did with it and the file of its text. A turn's own `active-wi-content.md` holds the lore map and one line for each entry that names that file; it no longer repeats every entry's text each turn. On the Turn page, **What the Author was given** shows the same of each entry of that turn.

**The index.** The **Lore** page shows your books and the world's lore as RPE understands them: the index, a page at a time and searchable, each entry with its book, its kind, a line saying what it is, what it defines and the records it is bound to. An entry no indexing run has read yet shows its title and keys. The lines come from an indexing job: **Index now** starts one, on the connection the indexer's definition names (its `model:` is `default`, your default connection, unless you name another); the Author starts one when its briefing says entries are not indexed; and an entry whose lines were written for an earlier revision is marked **out of date**, with **Index again**. A job does not read your whole library in one window: when it starts, the entries not yet indexed are cut into numbered batches of up to 20 entries (**Lore indexing, entries per call**, `lore.index.entriesPerCall`, and **Lore indexing, characters per call**), kept with the job, and the job's agent hands each batch to an instance of itself, so no batch's text rides on the next and no entry is indexed twice. You can set an entry's kind, its line and its related entries yourself; each is yours from then on, over any run's, with a way back to the run's.

**Where the story moved past an entry.** When a turn leaves an entry behind (the inn it describes has burned), the Author writes an **overlay**: a note tied to that turn, which the lore map gives from then on. The entry itself is not touched. The Lore page lists each overlay on the chat's path with its turn.

**Proposals.** RPE never writes your books by itself. When something the story made belongs in your books, an agent drafts the entry or the edit and offers it (the skill `lore-proposals`). **Proposals waiting on you** shows each one with the passage as it stands beside what would replace it: **Approve**, **Approve with my edits** (its book, title, keys and text are yours to change first) or **Reject**. **What RPE wrote to your lore** lists every write it made, newest first, each with **Put it back**, after a question that says what that does. A write checks that the entry is as it was read, and keeps a copy of what it was.

**This chat's projection book.** Off as shipped. Switched on (**Projection book**, `lore.projection`, for this chat), RPE keeps a book of the chat's own, attached to it, that carries what the story changed and made into Lumiverse's own activation: notes on your entries, the people it brought in, the canon it set down. It is rewritten after scenes and when the chat's path changes, and a branch gets its own. **Apply now** makes or rewrites it at once, or takes it away when it is off. Your own books are never touched.

## The prompt and its map

Lumiverse builds the prompt from your preset, the character, your persona, the lore and the history, as it does for any chat, and the Author reads all of it. The **prompt map** is what lets an agent name a part of it ("the persona", "the style rules", "that lore entry") and get exactly that text, or hand it to another agent.

- A **part** (a *slice*) is one named piece of the prompt, and its **marker** is its name, which stays the same from turn to turn. Each part has a **kind**: `instructions`, `style`, `character`, `persona`, `world`, `note`, `lore`, `history` or `other`. An agent's definition can ask for parts by kind (`prompt:kind(style)`), so it works on any preset.
- The map belongs to the **preset**: learned once, by the mapper (an agent the Author starts as a job when its briefing says the prompt has no map yet, or its shape changed), kept with the preset and used by every chat on it. `PRESET.md` tells the mapper how to cut it, and which parts suit which agent. A preset of more parts than it maps well alone it cuts into stretches and gives each to a piece of itself (`task`), under names it set first, then saves the map whole. Until a map is learned, the parts are named by Lumiverse's own blocks and by place.
- History is addressed by message and lore by entry, so neither needs learning.

**The Prompt page** shows how the chat's preset is cut: every part in order, with its marker, kind, line, how it behaves (fixed, changing with the scene, or every turn) and how it was found in the turn's prompt; its text; and the text no part claims. Your five edits, from each part's own controls: **Rename**, **Kind**, **Correct its line**, **Merge with another** and **Split**, each kept with **Keep this edit**. They are kept with the preset, for every chat on it, and survive a new mapping. **Map again** starts the mapper afresh, as a job you can watch on Live.

Turn by turn, the page lists what changed in the prompt's shape (a fixed part whose text changed, a part gone, text no part claims, parts out of order, another preset), and how much of the prompt's front stayed the same and which part broke it. The Author is told the same in its briefing. Nothing is held back for it: as shipped, `PRESET.md` tells the Author to carry on with the whole prompt.

The page also says when the preset still holds the previous build's engine blocks ("RPE does not edit presets: take these out of the preset in Lumiverse"), and when Lumiverse's own clipping cut the prompt inside RPE's window.

**What each agent is given** of the prompt is a line in its definition (`given:`). As shipped, the Author is given the whole prompt; the GM, the lore in it; a character, its style parts; the narrator, the prompt exactly as Lumiverse sent it. A turn's page shows **What the Author was given**, the prompt by part with its lore. A definition may also name **purposes** (`purposes:`, one list of names for each): a start that says what it is for (`for`, on `delegate`, `job_start` and the job you start by hand) is handed that purpose's list in place of the whole of `given:`, and may leave names out of it (`leave`). A start that names no purpose, or one the definition does not have, is handed `given:` as before. The turn's page says what each agent was given, and for which purpose.

## Files, agents, rules and skills

Everything that decides how RPE's agents behave is written in plain files: how a turn is run, who writes the reply, when a reminder is owed, what a tool is said to do. To change what the agents do, change a file; the next turn reads it. [How behaviour lives in files](behaviour.md) says what each file does, with four worked examples.

**The four levels.** The files are under `files/` in RPE's data folder, at four levels, from far to near:

| Level | Folder | What it is |
|---|---|---|
| Shipped | `files/defaults/` | Every file RPE ships. Read-only, and laid out again at every start. |
| Yours | `files/` | Your own files, for every chat. |
| A character's | `files/chats/<character>-<id>/` | Your files for every chat with one character or group, with its config file `RPE.yml`. |
| A chat's | `files/chats/<character>-<id>/<chat>-<id>/` | Your files for one chat, with its config file `RPE.yml`. |

A file at a nearer level replaces the file of the same name at a farther one (only `AGENTS.md` adds up, the character's and the chat's both). A shipped file can be switched off without replacing it. When an update changes a shipped file you replaced, your file is kept as you left it, RPE tells you, and you choose what becomes of it: see [After an update](#after-an-update).

**The kinds of file.** Instruction files (`TURN.md`, `WRITING.md`, `WORLD.md`, `SIMULATION.md`, `PRESET.md`, `ALL-AGENTS.md`, and an `AGENTS.md` of yours); **workflows** (`workflows/` in a character's and a chat's folder and among the shipped files, `.workflows/` among yours for every chat), each the instructions for one way of running a turn or one kind of turn ([Workflows](#workflows)); **agent definitions** (`.agents/`); **rules** (`.rules/`); **skills** (`.skills/`, each a folder with a `SKILL.md`); **tool descriptions** (`.tools/`, some with a guide beside them, [Tools and their guides](#tools-and-their-guides)); and **prompt parts** (`.prompts/`), which lay out what the agents are given and word what RPE answers you, the play views' refusals among them. A chat's own folder can hold a prompt part (`prompts/`) and a tool's description (`tools/`) for that chat alone. A tool manifest (a tool of yours, `.tools/<name>.json` or `mcp.json`) is read among yours for every chat and the shipped files only, never in a character's or a chat's folder.

### The Files page

**Files** shows the agents' files as a tree of the levels (shipped, yours, this character's and this chat's), a folder and a page at a time: a folder opens in place with its **▸**, and the trail above it (**This chat's top** and down) leads back. A search goes across every level by name and by text. Each row says in words what kind of file it is (a rule, a workflow, an agent's definition, a prompt part, a tool's description and the rest; point at it for a line on what that kind is for), and what RPE does with it: in force, switched off (and which lists name it), replaced by a nearer one, held out and why, an example, or read by no agent.

- **The editor.** A file opens in an editor, with line numbers, Markdown and YAML colours, find and replace, undo and **Wrap long lines** (your choice, kept in the browser). Each file you open is a **tab** that scrolls sideways in the drawer; a tab with text you have not saved carries a **●**, and closing it, or leaving the page, asks first. **Save it as** yours at a level (or press Ctrl-S, ⌘-S). A shipped file is edited as yours. A file you cannot change opens read only, with the reason.
- **A save that finds the file changed.** A save names the file as you read it. If it changed since (another page, another tab, an agent's suggestion you accepted), nothing is written: the file as it is now stands beside your text, and you **keep my text and save over it** or **take the file's text**. A file deleted since can be saved again as a new file.
- **The file's problems** that RPH finds stand on their lines in the editor. Beside the editor, **What it is for** says what this kind of file does, with what its own header says: its `description:`, and for a workflow when it fits (`when:`) or the situations it is handed whole in (`situations:`). **Where it is used** says whether it is in force and why, the agents whose stacks it is in, and whether the shipped default changed under it.
- **Compare.** **Compare with the shipped file** shows it side by side with yours (one above the other where the page is narrow); **What the updates changed** lists each change an update made to the shipped default, each comparable with yours. **Earlier versions** lists what each save of yours kept (the number kept is the setting `files.versionsKept`): compare one, or **Restore this version**, which saves it as a new save.
- **Delete it**, on a file of yours in place of a shipped one, puts the shipped one back; a deleted file's earlier versions are kept, listed under **Earlier versions, deleted files among them**, where one can be read and the file **brought back as it was**. **Switch off** and **Switch on** a file, for this chat or every chat.
- **New** makes a file of any kind at a level that holds it, blank or from the shipped file of its name, or a folder: **A workflow** at every level, **A prompt part** and **A tool's description** among yours for every chat and in this chat, and a tool manifest among yours alone. **Upload** reads a text file from your computer and saves it at a level in the folder shown (a file past what one request may carry, the setting `server.maxBodyBytes`, is refused and the page says so). **Actions** on a row renames, moves, copies, **Download**s or deletes a file or folder of yours; a folder that holds anything asks, saying what it holds, before it goes with all of it.
- **Pins of every level** lists each pin with whether it stands: its file gone, or its agent named by no definition, is said, never dropped.
- A **turn's folder** and a **session's files** open here from **Open it on the Files page** on the Turn page and **Its files** on the Sessions page, read only. A session's `rph.sqlite` is listed with its size and read on the Sessions page.
- An operating system's own files (`.DS_Store`, `Thumbs.db`, `desktop.ini`, and the `._` files macOS leaves beside others) are left out of every folder the page lists, and out of every count. A folder that holds only such files counts as empty, and a prune or a tidy that removes empty folders takes it with them.
- **Pin it for**, on a file open: tick every agent it is for and press **Pin it for …** once, in the config of **Yours, for every chat** or **This chat**. A pinned file is handed to that agent whole at the start of each of its runs; the file says which agents it is pinned for.
- A prompt part shows, as you type, what it renders to with the values of its last use in the chat.
- **The agents' suggestions.** The agents read your files and never write them. When an agent thinks one should change, it files a suggestion: what it would change and why. **Accept**, **Edit, then accept**, or **Dismiss**.
- **An agent's stack**: every part an agent is given, in order, each with its file. **Apply now** starts the open session's opening block afresh, so a change to an agent's tools or what it is given holds at once; otherwise it holds from the next session.

What the agents write in a chat's folder lasts for different times:

- **`persistent-workspace/`** holds the chat's notes (`story/`, `engine/`, `prose/` and `notes/`). Notes follow the turn: a swipe or a deleted turn takes back that turn's notes, and your own edits to notes are kept.
- **`workspace/`** (listed as the **lasting workspace**) holds the chat's lasting working files. **`shared/`** is for every agent of the chat, **`agents/<definition>/`** for one agent definition's own (only that definition's agents write in it), and **`cast/<character>/`** for one cast character's own, kept by the agent that plays that character. A character's folder is its own among the characters: a character's agent reaches its own folder and nothing else of the chat (not the notes, the shared folder, another character's folder or a turn's folder), so what one character keeps never reaches another character. The story's other agents (the Author, the GM, the writer and the rest) read and write a character's folder as they do the shared folder, so the Author or the bootstrap can leave a character something to find. Nothing here follows the turn: what is written stays through swipes, deleted turns and sessions, and every file there, a character's folder included, is yours to read and change on the Files page as any file of the chat's folder is.
- **The turn's folder** holds a turn's working files, and a job, which has no turn, keeps its working files in its session's `scratch/` folder, where the pieces of a job split among instances share their notes. They last no longer than their turn or session.

#### After an update

An update lays the shipped files again. It never changes a file of your own. So a copy you made of a shipped file (a definition you saved as yours, an instruction file, a rule) goes on standing in its place exactly as you left it, and what the update brought to the shipped file is not in it: a new key in a definition's header, new tools, a reworded step. Until you take it, your agents do not get it, in every chat that copy reaches.

RPE tells you. After an update that changed a shipped file under a copy of yours, a notice stands above every page: **An update changed 3 shipped files you keep your own copy of**, with **See them**. It stays until each file is settled. **Agents** marks each such definition **an update waits**, and the Files page has **Updates under your own files** at the foot of the browser, with the number waiting.

The list names every such file at every level, of every chat: where it is, when the update came and how many lines it added and took out, and how your copy stands. **What the update changed** opens the lines. For each file you choose one of three:

- **Apply the update to my file** brings the update's changes into your copy and keeps yours: a line you changed stays yours, a line the update changed becomes the update's, and a definition's header is joined key by key (a tool you added and a tool the update added are both there). The row says beforehand whether it **merges cleanly** or has **places to settle**, where you and the update changed the same lines. With places to settle, the file opens in the editor with the merged text, each such place between marked lines holding your lines and the update's, and your file as it is beside it: settle each place, take the marked lines out, and **Save it as settled**. Nothing is written until you save; **Leave my file as it is** drops the merge.
- **Take the shipped file** takes your copy away, so the shipped file is in force. For a copy you changed nothing in, this is the first choice offered: nothing in it is yours, and it only keeps the update out.
- **Keep mine as it is** changes nothing and stops the offer for this update. The file moves to **Settled**, where the other two choices stay open, and it waits again when a later update changes the shipped file.

**Apply to all that merge cleanly** does the first for every file with no place to settle, at one press; a copy you changed nothing in is taken away for the shipped file. A file of yours opened on the Files page says the same above its text, with the three choices. Whatever is written or taken away, the text your file held is kept as an earlier version: **Put my file back as it was** (or **Bring my copy back**) on the row undoes it, and after you leave the page the file's **Earlier versions** still has it (for a copy taken away, **Earlier versions, deleted files among them**).

How your copy stands is told from its text: RPE keeps the text a shipped file held before each update that changed it, and the one your copy is nearest to, line for line, is the one it was made from. A file of your own that is like none of them (fewer than half of its lines shared, the setting `files.updateAlike`) is offered no merge, only the shipped file or yours. Where an update took a shipped file away, there is nothing to merge: take yours away too, or keep it. The Assistant does the same on your word: tell it an update did not reach your agents.

**Your own copy of an agent's definition and install-time carry.** Each shipped agent is now a folder of six YAML files and plain markdown parts (`agent.yml`, `config.yml`, `context.yml`, `tools.yml`, `permissions.yml`, `skills.yml`, plus `identity.md`, `system-prompt.md` and scenario parts). When you change a key on the Agents or Settings page, RPE writes only that key into the agent's YAML file; YAML files and your additive `<name>.md` never wait on updates, while markdown parts you replaced wait under **Updates under your own files** like any replaced file.

On install, RPE automatically carries per-agent settings from `RPE-global.yml` and `RPE.yml` into each agent's folder YAML files (and profiles into `.profiles/<slug>/`). If any agent and scenario came out differently, a **carry report** names each row with **Open the Agents page**. A per-agent key still left in a config file is shown on the Settings page as "Set here, where it is no longer read." with **Carry it**.

A whole-file definition (`<name>.md` with a YAML header) you kept from an earlier build continues to run as it stood until you press:

- **Split into its own files** (on the Files or Agents page): carries only the keys that differ from the shipped base and are still in force into the folder's YAML files, keeps a changed body in `system-prompt.md` (with your old file saved as an earlier version), and leaves nothing stale.
- **Bring all up to date**: applies every clean file update and every clean whole-file split in one press, and lists the rest.
- **At the first message** in a chat where a definition it would run is still a whole file from before, a chip names those definitions and offers **Bring the files up to date** or **Play as they are**.

##### Shipped files that moved

An update can move a shipped file to a new name, rename a definition, skill, window, tool family, source kind or argument, or split a file's parts into others. RPE ships the table in `files/defaults/moves/rpe.yml` (`guidance/moves/rpe.yml`), and nothing of yours is moved, rewritten or taken away until you press.

- **Moved files**: `SWIPE.md` → `workflows/swipe.md`, `DELETE.md` → `workflows/delete.md`, `.rules/consent.md` (and character/assistant variants) → `.rules/improvising.md`, `.skills/campfire/SKILL.md` → `.skills/table/SKILL.md`.
- **Moved names (`names:`)**: `author-assistant` → `co-writer`, `gm-assistant` → `co-gm`, skill `campfire` → `table`, shared windows `campfire` / `campfire/*` / `offscreen/*` → `play/*` and `scene` → `sandbox`, tool-family moves into `turn-reads`, source kind `invented` → `improvised`, and `near` naming someone → `beside`. Existing user files, rules, settings, standing sessions and working folders under old names keep working automatically through this map until you carry them.
- **Split or retired files**: parts of `TURN.md` moved into the workflows (`line`, `scene`, `production`, `skip`, `ruling`, and the situation workflows); the older depths `direct`, `assisted`, `full` and skill `sandbox` were withdrawn for those workflows and `table` / `outline`; `rules/unsourced` gave way to `rules/improvising`; and `rules/window-open`, `window-heavy` and `window-working` gave way to `rules/window-size`.

On the Files page, **Updates under your own files** lists every copy of a moved file with **Carry it to the new name**, **Keep it where it is** and **Take it away**, and every config naming an old file with **Carry to the new names**. Whatever is carried or taken away keeps your original text as an earlier version. A split file (`TURN.md`, `direct`/`assisted`/`full`/`sandbox`, `unsourced`, `window-open`/`heavy`/`working`) is never auto-moved: make your own copy of the new file to carry custom changes over.

A change to a definition's files takes effect on the next piece or session, or at once with **Apply now** under **An agent's stack**.

### The Agents page

**Agents** is a table of every agent definition in force for the open chat (or as a new chat takes them with none open), grouped by tier (**Top**, **Heads**, **Staff**, **Cast**, **Outside the company**) and lane. Before the first turn after an update, the page also summarizes **What each agent will run on** (connection, model, effort and source for every agent in the company). Each row shows its **Handed** token count (its opening and tools, with tools counted against `tools.fixedTokens`), its connection, model and effort with where each comes from, its level, **off** where switched off, and whether it is a whole-file definition from an earlier build or has an update waiting. **Find an agent** narrows the table.

**Editing one key at a time.** Every change you make on the Agents page writes only the single key into the right YAML file of that agent's folder at the level chosen (`files/.agents/<name>/`, character, or chat), leaving the rest of the file untouched — it never saves a whole copy of a definition. Ticking multiple rows lets you set **Connection**, **Model** and **Effort** together (**Set for …** or **Back to what the profile and definition say**).

**Profiles**, under the table, are stored as folders under `files/.profiles/<slug>/` (with `profile.yml` holding the profile's display name, and `config.yml` files under `<name>/`, `_lane.<lane>/`, `_tier.<tier>/` and `_all/`). A profile sets `connection`, `model` and `effort` across many agents at once: each agent takes its own folder, then its lane's, its tier's, then `_all`. As shipped: `author` is `top` (lane `none`); the six heads are `co-writer` (`story`), `gm` (`gm`), `director` (`roleplay`), `narrator` (`reply`), `keeper` (`record`) and `clerk` (`gm`); staff are `co-gm` (`gm`), `editor` (`reply`), `historian` (`record`), `indexer`, `mapper` and `reader` (`none`); cast are `character` and `ensemble` (`cast`); outside the company are `assistant` (`none`) and Build's five (`build`). **In force for every chat** and **In force for this chat** choose the active `profile`; `session.<key>.profile` (`standing.<key>.profile`), `as.job.profile` (`agents.<definition>.jobs.profile`) and `for.table.weightyProfile` stand over it for those scenarios. **Save the table as a profile**, **Copy**, **Rename** and **Remove it** update profile folders cleanly across every level that names them.

**Opening an agent: the scenario-aware six-part inspector.** Selecting an agent opens its folder files (each with "from {level}") and inspects it **by scenario** (`as.<way>`, `for.<purpose>`, `playing.user`, `session.<key>`), organized into six parts matching the six YAML files:

- **What it is** (`agent.yml`): description, tier, lane, `standing`, `hearsAtWork`, enabled.
- **What it runs on** (`config.yml`): connection, model, effort (showing both set and sent effort where a model caps it), sampling, limits, deferred answers, profiles, and where each value comes from ("from {file}, {level}"). Beside any general key overridden by a narrower scenario, it notes "Does not reach: {scenarios}".
- **Tools** (`tools.yml`): each tool's state ("held", "within reach", "off"), token size, and families ("within reach", "out of reach"). Where a tool's entry and its right disagree, both lines show ("Held, and its right is closed" or "Its right is open, and it is off").
- **Skills** (`skills.yml`): how each skill stands before the agent for this scenario.
- **Rights** (`permissions.yml`): explicit rights by name (**Whom it may speak to**, **Whom it may start**, **Shared windows**, **Mending the reply**, **Releasing the reply**, **Reading another session's work**, **Pausing another session**, **Stopping another session**, **Tidying another session**, **Writing the world's record**, **Writing the story's record**, **Writing a person's record**, and **Drawing pictures** `draw`).
- **What is laid before it** (`context.yml`): instruction files read, opening views, given views ("on", "off", "at its first piece", "at hand", "at hand at its first piece"), prompt parts, and context `sizes` (`thinkingCrosses`, `tellTokens`, `tellAtSceneEnd`, `compactAtCloseTokens`, `compactAtWorkTokens`), plus **What it is handed** counted part by part in tokens.

The inspector also lists **Runs that fell to general keys** (any run with no matching scenario section), offers **Add your own words** (`<name>.md`, laid after ours while keeping our updates) before **Replace ours** (replacing a shipped markdown part, whose updates will then wait), lets you customize prompt parts or tool descriptions (**Write it as yours** / **Write its description as yours**), and offers **Split into its own files** on any whole-file definition from an earlier build.

**Skills**, a button at the top of the page, shows how each skill stands before each agent: **Off**, **Listed**, **In brief**, **Always** (whole) or **When a rule puts it** (loaded when asked for), with each cell's token cost and provenance. Changing a cell writes only that key into that agent's `skills.yml` at the chosen level. For any skill at a level, a one-press button — **Lay it before everyone who plays, leads, settles, tells or reads people** — writes `always` into `_tier.cast/skills.yml` and the `skills.yml` of `director`, `co-writer`, `narrator` and `editor`, and `listed` into `_all/skills.yml`, in one step.

The shipped agents and their efforts are in [How RPE works](#how-rpe-works) and [Models and connections](#models-and-connections). Which agent leads a chat's turns is **The Author** (`turn.lead`).

### The Rules page

A **rule** is a file with a header and a text. **Always on**, its text is part of the instructions of the agents its header names. **Triggered**, it costs nothing until its condition holds: a moment of the turn, a fact drawn from the records, a pattern in what the agent writes, a yes-or-no question a small model answers, or a count of turns; then its text is put in front of the agent.

**Rules** lists every rule of the chat's stack, in force or not and why, with the examples marked as examples. Each row says what the rule is for (its header's `title:` and `description:`) and where it is used, in words: whom it is for, what triggers it, the file it needs and the skills it puts before the agent. Tick several rules and press **Switch them off for this chat** or **Switch them on for this chat** (for every chat with no chat open) to switch them together; the page then says which were switched and any that still stand otherwise, and why. One opened can be edited and saved as yours at a level, reset, deleted, switched off or on for this chat or every chat, or, for an example, copied into force. Under **Whom it is for** it has a box for each agent definition in force and one for **Every agent**: **Save whom it is for, for this chat** (or **for every chat**) saves your own copy of the rule with only its `agents:` line changed, the rest of the file as it was. **Try it on a turn already played** runs it as its file stands against a past turn, writing nothing. **Facts a trigger can use** lists each fact with its value for the open chat (`todo.open > 0`). **What fired** is the log: which rule, in which run, on what, and what the agent did next.

**Hooks**, on the same page, are commands of yours that run at a moment of a turn: each with its moment, its command and its timeout, whether it runs and why not.

### Skills

A skill is a folder in `.skills/` with a `SKILL.md`: a name, a description and a body, and, where it has one, a brief (`brief:` in its header): a few lines of what the skill holds and when its whole text is wanted. An agent that holds `skill_load` is shown the list of skills in force, each by its name and description, and loads a skill's body when it needs it. A skill stands before each agent in one of the modes of the Skills grid ([The Agents page](#the-agents-page)): off, listed, in brief (its brief on every call, its whole text on load), always (its whole text on every call), or when a rule puts it; a workflow's phase can give one whole as the Author enters it. The shipped skills include `time`, `weather`, `places-and-maps`, `combat`, `economy`, `quests`, `casting`, `outline`, `table` (which replaced `campfire`), `offscreen`, `realities`, `scene-end`, `chapter-pass`, `bootstrap` and `lore-proposals`; `continuity`, `places-and-maps`, `player-agency`, `prose-craft`, `ruleset-and-sheets` and `scene-craft` have briefs. Write one of your own, or replace or switch off a shipped one, as any file.

### Workflows

A **workflow** is the instructions for one way of running a turn, or for one kind of turn, in a file of its own: `<name>.md` in the workflows folder of its level, `.workflows/` among yours for every chat, `workflows/` in a character's or a chat's folder, and `workflows/` among the shipped files. As with every file, the nearest one of a name is in force. `TURN.md` keeps what holds on every turn; the workflows hold the rest. Its header says how it reaches the Author:

- **`when:`**, one line on when it fits. Each workflow with one is listed in the Author's opening with that line and its phases; the Author chooses one for the turn, loads it with the tool `workflow`, and marks each phase as it enters it. The composer's **Depth** offers the same workflows, and the one you pick is the one the turn is played by. Shipped: `line`, `scene`, `production`, `skip` and `ruling` ([How a turn is played](#how-a-turn-is-played)). The three depths of an earlier update, `direct`, `assisted` and `full`, are withdrawn ([Shipped files that moved](#shipped-files-that-moved)).
- **`phases:`**, its phases in order, each a name and one line. A phase can name skills, which it gives the Author whole as it enters it: `plan` in `scene`, `production` and `skip` gives `outline`, and `play` in `production` and `skip` gives `table`.
- **`situations:`**, the situations in which it is handed to the Author's briefing whole, with no choosing. Shipped, one for each turn that is not an ordinary one: `swipe` (a swipe or a regenerate), `delete` (turns deleted), `edited` (a reply edited, saved otherwise or cut short), `earlier` (an earlier message edited, or later turns played again on another swipe), `unplayed` (a stretch played without RPE), `continue`, `impersonate`, `group` (a group's chat), `request` (something pressed on a panel for this turn), `prefill` (the request carries a prefilled start), `migrated` (a chat carried from the previous build), `no-premise` (the story record holds no premise yet), `base-older` (a principal's base is older than a source bound to it), `growth` (growth a character's own reflection proposed waits for a decision) and `revise` (a past turn written again: [Revising a past turn](#revising-a-past-turn)).
- **`modes:`**, in the workflow `swipe`: the ways a swipe can be played, which the composer's **Swipe** offers.

What the Author chose and each phase it entered are on Live and on the turn's page. On the Agents page the Author's **What it is handed** shows the list of workflows in its opening, and the workflows its briefing is handed, with the turns each is handed on. A workflow is written, copied, switched off (`workflows/<name>` in **Files switched off**, `stack.off`) and pinned as any file; **New** on the Files page offers **A workflow** at every level. A workflow of your own with a `when:` line is offered by **Depth** and listed for the Author in the chats it reaches; one with `situations:` is handed when they hold. When the list changes during a session, the next briefing says so. A rule's `needs:` can name a workflow. Files of your own can still be added to a situation's briefing with **Files added for a situation** (`stack.added`), which ships empty.

### Tools and their guides

Each agent's definition lists the tools it holds (`tools:`), and their descriptions go with every call it makes. The rest it reaches by search: `tool_search` finds a tool and `tool_use` calls it, unless its header puts that tool's family out of its reach (`out_of_reach:`). The Agents page shows, for each agent, its list with each tool's size, the families it reaches and those out of its reach. A list larger than **Size of an agent's tool list** (`tools.fixedTokens`, 10,000 tokens as shipped) is marked on the Agents page and still sent whole: the size is advice, never a cap, and the tools that write the reply, which every lead holds, are not counted against it.

A long description is cut to what a call needs and ends by naming its **guide**, a file beside it named `<tool>.guide.md` in `.tools/`: every word the description leaves out, with worked calls. An agent reads a guide whole with `tool_search` and its argument `guide`, before a call it has not made; a guide is never in an opening. The shipped tools with a guide are `world_apply`, `world_query`, `cast_query`, `cast_update`, `story_query`, `story_record`, `perceive`, `realities` (the guide `reality_open` and `travel` name too), `delegate`, `prompt`, `lore_read`, `file_write`, `task` and `window`. A guide is changed, replaced or written as any file; `tool_search` with a family's name gives that family's guide (`.tools/things.md` and the like).

### What runs a command or calls out

The agents have no shell of their own. What runs a command or calls out is only a hook, a command a rule runs, a command tool, an HTTP tool, an MCP server (`mcp__<server>__<tool>`), **code mode** (`code-mode`, sandboxed QuickJS scripts configured under `codemode.*`), or a connection's key at a new address. Each is listed as waiting until you switch it on from the server's own command line:

```sh
rpe allow <name>
rpe deny <name>
```

No page can switch one on: the Rules page and the Settings page under **Server and service** show each item, whether it waits, is on or is off, and what it runs or calls, with the command to run; the Files page shows what waits in the file you have open. A thing whose command or address changes waits again. Owner approvals for calls that wait on `confirm` are stored durably in the chat's database and survive restarts: you can answer them after a restart from any open page. See [What RPE never does by itself](security.md#what-rpe-never-does-by-itself).

**MCP server sign-in.** An external MCP server that requires OAuth 2.1 sign-in shows its sign-in state beside its entry under **Server and service** (and in the waiting list), along with each origin its sign-in calls — every origin must be allowed with `rpe allow` before anything is sent. Press **Sign in** to complete the browser callback flow through RPE's own callback route (or paste the final redirect URL directly, which works on any remote server), and **Sign out** to clear it. Tokens are kept only in RPE's secrets file and never appear on a page, in a log or in the file tree.

A rule whose command waits does not fire. Where it matched in a run, the run's trace (on Live, and on the turn's page) says so with the `rpe allow` command.

## Models and connections

RPE calls your model providers itself, on connections you add to it. Lumiverse's own connections are not used for this; Lumiverse reaches RPE through RPE's connection, "RPE", which offers the model `rpe`.

### The Connections page

**Connections** lists RPE's model connections, with **Add a connection**, and on each **Change**, **Remove**, **Make it the default** and **Test it**. Providers come dynamically from the harness's provider catalogue (every provider pi-ai offers, searchable, plus OpenAI-compatible and Anthropic-compatible servers) — RPE keeps no hard-coded provider list of its own. The form asks for exactly what the chosen provider needs: its **Name**, **Provider**, **How its calls are signed** (API key, provider sign-in, or none for a local server), any provider-specific settings beside the key, **Model**, **Thinking effort**, another **Address** where applicable, how many times a failed call **Tries again**, and optional overrides for **Context window**, **Longest reply** and **Price** (`input`, `output`, `cache read` and `cache write` per million tokens, showing where each figure comes from: built-in catalogue, earlier pi catalogue, server reported, or your override). A key is typed once and never shown again. Provider sign-ins complete as the provider requires — by pasted code, pasted redirect address, or a device code entered at the provider — with **Sign in to the provider** / **Sign in again** and **Sign out**. `rpe connection add` does the same from the server ([Model connections](install.md#model-connections)).

**Pictures.** At the foot of the Connections page, the **Pictures** section selects a drawing connection and model (from providers and models the catalogue marks as able to draw), paired with the `pictures.*` settings (`pictures.connection`, `pictures.model`, `pictures.aspectRatio`, `pictures.seen`, `pictures.waitSeconds`, and source sizing `pictures.fromMaxSide` / `pictures.fromMaxBytes`). Nothing draws until you pick a connection and model here and grant an agent the `draw` right in its `permissions.yml` (`"yes"` to draw and see, `"reply"` to send drawn pictures with the reply; closed as shipped). Pictures drawn for the reply show in the chat, and every picture of a turn shows on the Turn page.

**Check the tags.** A reply and the Author's intent record are marked with tags as shipped (**Reply form**, `reply.form`: `tags`). Some models do not keep to them; such a connection takes the `two-step` form. **Check the tags** plays a number of simple turns on a connection and gives it the tag form only if enough come back in their tags; **Use tags** and **Use two steps** set it yourself ([more](install.md#a-model-that-does-not-keep-to-the-replys-tags)).

**Web search.** Where an agent's `web_search` goes: the provider's **Address**, and a key where it wants one. With no address it is off. RPE asks the address for JSON (`?q=<words>&limit=<n>&format=json`) and reads a list of results, each with its address, its title and an excerpt. A SearXNG instance answers at `/search`, with the JSON format switched on in its own settings. **Test** makes one search and says whether the provider answered, and where it did not, why: the status it gave, a web page where results were asked for, no answer in time, or that it could not be reached. An agent whose search fails is told the same, and so is the log.

A connection moved to another server holds its key back until you allow its new address on the server (`rpe allow <connection>`; see [What runs a command or calls out](#what-runs-a-command-or-calls-out)).

### Which model an agent runs on

An agent's connection, model and effort are resolved from its folder's `config.yml` (and shared `_lane.<lane>`, `_tier.<tier>`, `_all` folders) and profiles (`.profiles/<slug>/`) in one order, the nearest scenario and level winning: an explicit connection, a scenario profile (`for.table.weightyProfile` on weighty tables, `as.job.profile` for jobs, `session.<key>.profile` / `standing.<key>.profile` for one standing session), your `config.yml` overrides, the profile in force, the connection's own effort, the shipped folder, then your default connection and the provider's default. The **Agents** page shows for each agent and scenario what it will really run with and the exact file and line each value comes from.

**Effort** is how hard a model thinks, from `off` to `max`; a level a model does not take is sent as the nearest it takes, higher or lower, and as `off` to a model that does not think. The Agents page shows the level set and, where it differs, the level sent and why. As shipped, `author` thinks at `max`; `co-writer`, `gm`, `co-gm`, `director` and `editor` at `high`; `narrator`, `keeper`, `clerk`, `character`, `ensemble`, `historian`, `mapper`, `reader`, `assistant` and most Build jobs at `medium`; `indexer` and `build-index-text` at `low`.

### Limits

**No limit cuts an agent's work short by default.** Calls, tool rounds, tokens and time have no default limit, for an agent, a turn or a job, and the next turn waits for the previous turn's run to end. Each is a setting you can set:

- for one agent (in its `config.yml` or on the Agents page: `limits.calls`, `.toolRounds`, `.tokensIn`, `.tokensOut`, `.seconds` and the rest);
- for a whole turn (**Limits on a turn's work**: `limits.turn.calls`, `limits.turn.tokensIn`, `limits.turn.seconds` and the rest);
- for a day, across turns and jobs (**Tokens in a day**, `limits.day.tokens`);
- for the wait on the turn before (**Wait for the previous run**, `limits.previousRunSeconds`).

Guards and concurrency settings on as shipped:

- **Same call in a row** (`limits.repeats`, 10): stops an agent that repeats the exact same tool call 10 times with nothing written between.
- **Depth and concurrency**: `limits.turn.depth` (3), `limits.turn.agentsAtOnce` (6), **Agents at once in a chat** (`limits.chat.agentsAtOnce`, 16 as shipped — counting every piece, helper and job tagged to the chat; an agent waiting on another holds no place), and **Jobs at once** (`jobs.atOnce`, 4 as shipped).
- **The door** (`results.doorTokens`, 6,000 tokens as shipped): any tool answer or attachment larger than the door arrives as a line and short outline with the whole kept in `cache/results/` for `file_read`, `question`, `into` or `whole: true`.
- **Deferred lower-price answers** (`calls.deferred`, off as shipped): when switched on globally, per connection (`connections.<connection>.deferred`) or per agent (`agents.<definition>.deferred` / `deferred:` in `config.yml`), background calls that nobody waits on right away — background jobs and post-reply owed work — ask the provider for a lower-price deferred/batch answer where the provider supports it. Turns, Assistant talks and waited-on calls are never deferred. `calls.deferredWaitSeconds` (1,800s as shipped) caps how long a deferred call waits before falling back to an immediate call, with `calls.deferredWindow` (`15m`, `1h`, `24h`) and `calls.deferredPollSeconds` tuning the request. Waits survive restarts and do not count against time limits.

An agent's sampling (temperature, top P and the rest) is the provider's own unless you set it per agent; the Author's samples as its own model does unless **The lead's sampling** (`reply.leadSampling`) says the preset's.

### What is spent

- The HUD's **This turn**: the newest turn's calls, seconds, tokens and lore lookups.
- **Live**: what each run has spent as it goes.
- **Turns**: each turn's calls, tokens, **cost in money** and weighted tokens, and the jobs and owed pieces it started; on its page **Tokens**, **Cost**, **Tokens by agent** and **Where the tokens went**.
- **Usage**: where the money and tokens went over the turns played last, or over the last days, for the chat open or for every chat: in all, by agent, by what the calls were for, by part of the request (with each part's share of cost and model answer share), by chat and by day, each set against the span before it.
- **Sessions** and **Jobs**: the calls a run made against the limit that applies to it, and each session's window size against its threshold.
- **Runtime**: where the time goes across the latest turns.

**Money and weighted tokens side by side.** Every call records both its token counts and its **cost in USD** — split into **Cached** and **Uncached**, and showing whether the figure was **billed** directly by the provider or **reckoned** from the model's catalogue or your connection price override. Calls from before cost tracking are marked **Pre-build**, models with no known price are marked **Unpriced** (never shown as free), and cut-short calls show "at least …". Beside money stands the **weighted** token figure (`usage.weights.cacheRead`, `cacheWrite`, `cacheWriteLong`, `output`, also settable per connection): worked out live as a page reads it, never money.

RPE keeps a row for each model call as it ends, for good unless **Rows of model calls kept** (`usage.rowsKeptDays`) says a number of days. What was played before it kept them can be read in from the turns' own traces with **Read them in** on the Usage page; a call read in from an older trace carries its totals alone, without its parts or cost.

## Jobs and sessions

### Jobs

A **job** is work that need not finish before your next message: summarizing a stretch of the past, mapping the prompt, indexing lore, what happened meanwhile in the wider world. The Author starts one when its turn can leave the work for later; you start one from a page (**Index now**, **Map again**, a bootstrap, Build's model jobs) or by hand. A job runs as an agent of its own, beside the chat, and what it records is placed before the next turn that begins after it ends. The next briefing tells the Author what a finished job changed.

**Jobs** lists every job of every chat, or of the open chat (**This chat's**, **Every chat's**), newest started first, filtered by **Where it stands**. Each shows its agent and what it was asked, who started it and when, what it spent, the limit it ended at, who ended it where someone did ("You cancelled it.", the agent that cancelled it with its run, or RPE and why: "RPE ended it: the turn that started it left the chat's path.", "RPE found it cut off by a restart. You can resume it."), and its report. One opened shows its work step by step, as Live draws a run, with its calls against its limit and each agent's window, and **What it wrote**; once its run ends, the page reads it again, so a job that has ended shows as ended. By where it stands: **Cancel**, **Start again**, **Pause** and **Resume**, **Hold** and **Let it go**, **Carry it on with more** at a limit, and **A word to its lead**, which it gets at its next call as yours. **Resume** also goes on with a job that failed or was cancelled, from its own session with what it had done and spent; **Resume on…** goes on on another connection, model or effort, and **From an earlier point…** goes back to one of its calls. A job that asks you a question waits for your answer there.

**What it changed.** Below its work, a job opened lists each change it recorded, in the order recorded: what it did, whether it was **applied** or **held**, its lane, who decided it, where it came from, what it reported, and **undone** where a change of yours undid it. **Undo this**, on a change that applied and was not undone, takes it back as your own: the changes that reverse it are recorded at the chat's head, citing it. **Undo all** takes back every change that was not undone yet, the newest first. A press says how many changes were recorded to reverse what it took, and what was left, in RPE's words. **What it was told** lists the gap checks, consents and rules that fired for it as it went.

- **Start a job** by hand: **The agent that does it**, **What it is started for** where its definition names purposes, **What it is to do**, **What it is given**, limits of its own, which hold only where tighter than the limits of every job. Under the agent stands **What it would be handed**: each name of its list, with its size here now. It starts at once, or waits for the jobs running to end. An opened job says what it was started for.
- **A job you start yourself has the Assistant's reach.** Started here, from a page's start, or by the Assistant for you (`owner_job_start`), a job reaches every tool the Assistant has in a thread, its documents among them; a job an agent starts, in a turn or in another job, does not. Run with the `assistant` agent, it does what you asked in its task as the Assistant would in a thread: what its tools change is listed under **What it changed**, each with its Undo and with **Undo all**; and before anything that destroys or stops (deleting a file or a world, pruning storage, closing a session, stopping a run or a job…), its call waits for your word: the job's page shows **It waits for your word** with the tool and what it was called with, **Go ahead** and **Don't** (with a reason the agent is told).
- **All jobs**: switch jobs off (no job starts, by an agent's call or from a page; those waiting keep waiting), or hold them (those running stop at their agent's next call, and none starts, until you let them go). Beside them, **Limits on jobs**, each with what it is held against: the jobs running now, the jobs started in the last 24 hours "of the … you allow", the tokens used in the last 24 hours.
- As shipped, four jobs run at once across your chats (**Jobs at once**, `jobs.atOnce`, counting post-reply owed work and off-stage tables as well); a job's run has no limit of calls, tokens or time unless you set one (`jobs.run.calls`, `jobs.run.seconds` and the rest); and a job's record is kept 90 days (`jobs.keepDays`). Background jobs can also use lower-price deferred provider calls (`calls.deferred`).

### Bootstrap: a chat with a past

A chat that comes to RPE with a long past, new to RPE or carried from the previous build, has no story record for it yet. Your past is in Lumiverse, and the agents can read it at any time; the briefing says which range is neither in the prompt nor covered by the record. **Bootstrap** is a job the Author leads, with the skill `bootstrap`, to go over the chat's past and fill in its records, nearest stretch first. Nothing starts one but you.

The **Story** page (and **Jobs**, for any chat) shows how far the record stands, as six facts with their counts: **The lore index**, **The history the window leaves out**, **The cast**, **The story model**, **The horizon**, and **Each principal's base and memories**. Whether that is enough is the job's to judge. Under **Start a bootstrap job**, set its own token limit if you want one, then press a start: each button starts a job at once. **Start: outline**, **Start: key moments** and **Start: all** (the words the skill offers) say how much of the past the characters relive, each shown with the skill's own line for it; **Start: as the skill decides** gives no word. At that limit (**Bootstrap asks before**, `bootstrap.askAtTokens`, 200,000 tokens) the job is held and asks you: **Go on**, with how many more tokens before it asks again, or **End with what it has**. The **Migration** page offers a start for every chat the migration carried.

### Sessions

**Sessions** shows every standing session of the chat — **The Author**, **The Co-writer**, **The GM**, **The director**, **The keeper**, **The Clerk**, **The narrator**, each principal character, each group's ensemble, and **Your character's understudy** — named by whom it plays or by its lane, with a link to that person's Cast sheet where it plays one. Each standing session shows what it is doing (**Doing: …** or **At rest**), how many tokens it holds against the size it is told at (`sizes.tellTokens`), its **Largest** items (`piece:<turn>`, `scene:<scene>`, `thinking:<piece>`), and when it **Last put itself in order**.

On any standing session:

- **Speak to it**: send words directly to that session.
- **Ask it to put itself in order**: asks the session (`for: tidy`) to tidy its own window and drop old work with notes.
- **Let go…**: lists every named thing the session holds with its token size so you can fold specific pieces down to lines.
- **Hand off…**: clears everything after its opening into named retrievable pieces and leaves it a note of what it should know.
- **Pause**, **Resume** and **Stop**.

**Housekeeping now** (for the whole chat) shows how many sessions hold how many tokens between them and offers two ways to clear accumulated context:

- **By hand** (zero model calls): folds every earlier piece of each session's work down to a line that names it (and after an update, every piece played before the update, the open scene's among them). Nothing is lost — each piece comes back whole by name, standing windows stay, and a character can still read `lived` via `self_read`.
- **By each session**: asks each session (`for: tidy`) to put itself in order — characters first, then heads, the Author last — showing the estimated calls and tokens beforehand.

Below the standing sessions sit any scene sessions (used by a lead kept as a whole file from an earlier build, where **Context carried in a session** `sessions.carry` still applies: **Continuing**, **Records** or **Nothing**, with **Compact now**, **Undo the summary**, **Close this scene** and **Reopen it**) and sub-agent, job and talk sessions beneath the turn that started them.

**Compaction and the safety net.** When a standing session passes `sizes.tellTokens` (60,000 as shipped for the Author and heads; unset for cast so an open scene stays whole), the rule `window-size` reminds it once in a turn with its largest things. Above `sizes.compactAtCloseTokens` (80,000) at a turn's close or `sizes.compactAtWorkTokens` (200,000) mid-work — or when a request nears its model's window less `compaction.reserveTokens` — RPE first rescues by folding oversized tool answers to lines, then warns the session (`save-before-compaction`) before summarizing the oldest pieces while keeping every summarized piece retrievable by name.

### The company's sessions

The **Author** (`author`) and all six lane heads — **Co-writer** (`co-writer`), **GM** (`gm`), **director** (`director`), **keeper** (`keeper`), **Clerk** (`clerk`) and **narrator** (`narrator`) — are standing sessions of the chat. Each lasts as long as the chat and goes on from its own earlier work, told at each piece only what changed in its own area since its last (`briefing.sessionSinceTokens`, 6,000 tokens as shipped; the narrator receives only its instructions, style and each part's `reply:part(<part>)` beats rather than the whole prompt every time).

**Their standing windows.** The company keeps ongoing state in eight standing windows across turns, which other lanes read directly rather than interrupting one another:

| Window | Whose | What it holds |
|---|---|---|
| `author/notebook` | the Author | what it steers toward, watches for, and (in its part `course`) where the story is going |
| `author/scene` | the Author | the current scene's live shape and notes |
| `plot` | the Co-writer | arcs, threads, promises, pacing and tone |
| `gm/table` | the GM | what is coming due, standing rulings, and open realities |
| `director/tables` | the director | active tables off stage and how far each person's time has been played |
| `record/continuity` | the keeper | what the story has established, what is open, and the names in use |
| `record/cast` | the keeper | ongoing cast upkeep notes and states |
| `clerk/desk` | the Clerk | outstanding Promises, account checks, and places to build further |

A turn's own shared windows live with the turn: `outline` (named by `turn.outlineWindow`, parts `b01`, `b02`… and `end`), `reply`, `play/<name>` for played tables (with `play/<name>/<name>` for knots and asides), `sandbox` (named by `turn.hoursWindow`, holding the GM's rulings `r01`… and each beat's hour) and `told` (named by `turn.toldWindow`, holding settled told beats). A window is read on **Live** under **Shared windows** as it changes.

**Where you see them.** **Live** shows each at work in its lane, its pieces and what was said to it; **Sessions** lists each by name with **Housekeeping now**; **Storage** shows what the chat's `rph.sqlite` database keeps ([The Storage page](#the-storage-page)). Any standing session can be given a profile of its own (`standing.<key>.profile` / `session.<key>.profile`).

**What follows a swipe, a delete or a branch** is as for a character's session (below): what a session lived in a turn goes with that turn, and comes back with it (with `play_carry` preserving pre-reply play on an `another-telling` swipe).

**A definition kept whole from an earlier build.** A single-file definition without `standing: true` keeps no standing session until you split it ([After an update](#after-an-update)).

### Characters' own sessions

Each principal character the company calls on is played by a standing session of its own in the chat (`character:<id>`), and your own character (when `cast.understudy` is not `off`) is played by **Your character's understudy** (`character` run under `playing.user`). Each lasts as long as the chat and goes on from its own work, handed only what is new since its last piece (perceptions, who is present, mind, what comes to mind, regards, game side, known lore, and `cast:self(carried)` at scene open) as declared in `guidance/.agents/character/context.yml`. Style parts stand at hand as lines to open once before first words (`style-at-hand`).

- **A swipe** takes back what the swiped reply's turn gave it (unless `play_carry` keeps its pre-reply table play on an `another-telling` swipe), and showing that attempt again brings back what it lived there. A delete is the same, and flipping an earlier reply replays later turns cleanly.
- **A branch** of a chat starts with a copy of the source chat's `rph.sqlite` database at the branch point, so each character's session begins where it stood there.
- **A restart** loses nothing: words said to a session, parked pieces and waiting approvals stay in the chat's `rph.sqlite` database and continue from where they stood.
- **A job** of a character's own agent (**Have its agent take them in now**, **Put in order**, **Weigh what is carried**, **Prepare the understudy**) runs as a piece of that character's session so what it learned stays with it.

It works one piece at a time (or hears urgent / waited-on words mid-work while `hearsAtWork` is on). The company talks to it with `delegate`, `agent_message`, `say` and `listen`, and shares table windows (`play/<name>`). **Live** shows each session with its pieces and lets you pause, resume, stop or speak to it ([Live](#live)).

**An ensemble** plays the supporting characters of one group (`ensemble:<group>`) and lasts with the chat, keeping each member's knowledge and notes apart. When a member is promoted to principal and leaves its group, the ensemble hands the new session what it lived as them. A parked character's session rests until unparked.

A standing session lives in the chat's `rph.sqlite` database and lasts as long as its chat: **Sessions** lists it by name and **Storage** shows what the chat keeps ([The Storage page](#the-storage-page)). When Lumiverse deletes a chat, its database and windows stay until you press **Prune what is left of it**.

## Authoring

You build worlds on the **Build** page, in the drawer and in the web app. What a world is, and how a chat comes to play one, is in [world.md](world.md). For the formulas you write in requirements, checks and rules see [EXPRESSIONS.md](EXPRESSIONS.md); for every kind, field, effect, function and lint code the packs offer, the [reference](REFERENCE.md); for small worlds to copy from, [RECIPES.md](RECIPES.md).

### Your worlds

Build opens on your worlds: each with its name and how many revisions it has, and a **This chat** badge on the world the open chat plays. Its **More for** *name* button (⋯) holds **Export** and **Delete**. Delete asks first, and names the chats that play the world: their stories stay as played.

**New world** asks what to **Start from**: **Blank**, or one of the starter worlds (**Fantasy town**, **Mystery manor**, **Modern slice-of-life**), each with a line on what it is. Give it a name and press **Create world**. **Import a file** brings in an `lre-world-v1` file, as Export writes it. Worlds you had in the previous build are carried into Build by the migration ([migration.md](migration.md)).

An open world shows its parts (**World**, **Calendar**, **Realism defaults**, **Tiers**, **Time limits**, **Ruleset**, **Lore lookup table**, **Routines and the story**, **Needs**), then its collections in groups: **People & things** (People, Organizations, Things, Money, Kinds, Classifications, Relations), **Places** (Places, Maps, Routes, Grids), **Daily life** (Routines, Schedules), **Rules** (Actions, Checks, Rules), **Story** (Tracks, Lore), **Engine** (Data tables, Packs) and **Advanced** (All entities). Then its **Tools**, its **Revisions** and its **Chats**. When the open chat plays no world, **Attach to this chat** gives it this one, after a question.

**Time limits** is how far one look-ahead through time may go (**People-days**, **Changes**): where an agent asks what a stretch of time will bring, and Check world's day, stop. A part whose world file still holds fields RPE does not use names them once at its foot, in a closed line, **Kept in the file, not used by this build**, and saving the part leaves them as they are: under Time limits, the previous build's minutes a turn takes by kind of scene, what stops a time skip, Speed through and the montage; under World, a re-run's rolls and the people and places a reply may make; under Routines and the story, the levels of the previous build's closeness ladder above Background, how a model planned a time skip, and what the narrator read of routines; under Ruleset, inferred checks (how a typed attempt was read as a check). A person's or a place's page names the lore pinned to it the same way. The previous build's **Minds** (its ladder, focus weights and what each person knew from the start), **Pinned lore**, **Sections** and **Step templates** are not offered at all: the file keeps them, and nothing in RPE reads them.

Each item opens on a page of its own. **New** asks for a name and makes the id from it. **Save to draft** and **Revert** sit at the bottom; the **Item actions** button (⋯) holds **Delete**, which asks first.

### The draft, Problems and Commit

You edit a world as a **draft**. The bar at the top says **Uncommitted** while the draft has changes, or **All committed**, with its error and warning counts. Press **Uncommitted** to see your draft set against the world's last revision, part by part: how many things were added, changed and removed. **Draft actions** (⋯) holds **Discard changes**.

**Problems** checks the whole draft and lists what is wrong in plain words, each marked **Error**, **Warning** or **Info**, with where it is by name and **Open** to go there. RPE checks a world as you edit, too, and each page shows its own problems.

**Commit** makes the draft a new revision, with a **Note** of one line on what changed, kept with the revision (`worlds.noteChars`, 200 characters). Errors keep a draft from being committed. A chat plays the revision it is at until you move it on (below).

### Revisions

**Revisions**, on a world's page, lists its revisions newest first: when, how it came (**Committed in Build**, **Committed by an outside agent**, **Imported from a file**), its note, how many things it changed, and the chats that play it. Open one to see what changed, set against **The revision before it**, the **Latest**, or **An earlier revision**. **Put this revision in the draft** brings an earlier revision back, to commit again.

### Upgrade

A world's **Chats** lists each chat that plays it, with the revision it plays. A chat marked **Behind** plays an older revision than the world's latest: press it to see what **Upgrade to revision** … brings, person by person and thing by thing, as **New**, **Changed** or **Gone**.

- Each change shows the chat's value and the revision's. One **Unchanged in play** is set to **Take**; one **Changed in play** (by a turn or your own edit) is set to **Keep**. Flip any of them. Someone the revision no longer has stays in the chat unless you pick **Remove**. **Take all unchanged** puts the untouched ones back to Take.
- A change that names someone or something out of your character's sight shows as it is, marked **Out of the player's sight**.
- **Upgrade with these picks** moves the chat; its next turn plays the new revision, and a turn running now keeps the one it started with. Rules, schedules and tables come with the revision. **Undo the move** takes it back whole.

### Routines in Build

**Build → Routines** lists the world's routines by whom they are for: **Someone's own**, **A group's**, **A kind's**, **By selector** and **Everyone's**. Where several set the same block for someone, the most specific wins. A routine can say **No routine** for whom it covers, or turn off a broader routine's block (**Turned off here**).

**Routines and the story**, a part of the world, sets **Everyone's routine** (**Informative**, **Enforced**, the default, or **Off**), how everyone spends a stretch of time that is run through, whether a Timelapse follows your routine by default, **Story and lore awareness** (how firmly an enforced routine holds against what the story and its lore establish), whom **Routine blocks may invite**, **How social people are**, and **How plans bend routine** (which plans may move work or school). Whatever it says, the story comes first for anyone in a scene with your character.

Each **block** says what it reads as, what they are doing, when (**At a set time**, **Within a window**, or **Optional**), how long, where, with whom, on which days, and what it rests on: **Written here**, **From lore** (an entry and its words) or **From a sheet** (a field). **Schedules** are commitments with set hours (shifts, school, opening hours, weather, prices), drawn as slots on a bar across the day. In play, routines and schedules are defaults the agents read, never a script ([Routines and schedules](#routines-and-schedules)). **Propose routines from lore** (below) drafts them from what the world already says.

### Checks, pools, progression and sheets

**Build → Ruleset** holds the world's rules of play: **Start from a profile…** (ready-made rulesets, Modern, Classic, Fifth and Custom, applied to the draft after a preview of what they add and what they would replace), **How checks are decided**, **Level floors**, **Progression**, the **Sheet Designer** (what **Play → Me** shows of your character) and **Combat**. A **check** is dice and outcome bands, with a difficulty, advantage and an opposed roll if you want them; a **pool** is a number field kept between 0 and a maximum (hit points); a **progression** raises a level from XP. The formulas are in [EXPRESSIONS.md](EXPRESSIONS.md).

In play the GM rules by them: it reads a sheet before it rules, says what each outcome will do, rolls once with `roll`, and applies the outcome (the skill `ruleset-and-sheets`). When the dice are rolled at all is [How checks are decided](#how-checks-are-decided). As shipped the GM starts with the ruleset by its index (`ruleset:index`: each part with how many entries it holds and its size) and reads a part, or one entry of it, with the tool `ruleset_read`; a definition of your own that lists `ruleset` is still handed all of it. Of the scene it starts with the messages the Author's own prompt holds (`chat:history[scene-window]`) and a digest of what lies before them (`story:scene-digest`: the scene before by its recorded summary, and this scene's earlier beats); `chat:history[scene]` still names every message of the scene. Started for the map or for a moment's perceptions (`for: map`, `for: perceptions`), it is handed what that work needs alone; the Agents page shows each list with its size.

Under the tabletop rules, a feat, a race, a condition, a size, a weapon or a piece of armour is a row of its table in **Data tables**, and what it does to the numbers is its **modifiers**. A row's modifiers open as a form, a card for each: **What it changes**, offered from what this world's totals and the rules' procedures ask for (any other word is taken, and changes nothing until a total names it), its **Value** (a number, or a formula with `self`), its **Bonus type**, offered from the types the world's rules name, **When it counts** (a formula), and a **Note**. **Add a modifier** adds one; the bin takes one away. What cannot work is said under its field. A table's other cells are typed as they always are, and Build still makes no new table and adds no column.

### Combat and encounters

Only a world whose ruleset has **Combat** has fights: initiative, the action economy, the hit-point pool, when someone is down, the sides and when a fight is over. Combat actions are actions with a cost; an attack's check reads the target's defence.

In play the GM runs a fight with the skill `combat`: who is in it, where each stands on the map, what each has to hand, then a round at a time. Your character acts from your message; each principal's own agent chooses what they do; the GM chooses for everyone else, and records each round with `fight_round`, which moves the clock by the rounds it records. A fight ends when a side is down, has fled or has yielded, or when the story interrupts.

On the Play page, the **Encounter** on Now opens **The fight**: the same card in full, with each combat action you can take now against each target, with its odds. Pressing one waits for your next message, as **End turn** does. **This round** lists each act; one taken by the tabletop rules says the roll, the total and where each number came from, the defence it met and the harm it did.

### Lore in Build

**Build → Lore** holds the world's own lore: entries with a title, text, aliases, topics, keywords and links to people and places, each with where it came from and whether it is secret. The **Lore lookup table** leads terms and topics to entries. **Lore books** names the World Info books the world reads (**Add a book**). **World Info entries** opens an entry of one of your books: **Make this entry secret**, **Add a secret line**, **Change names** for whom a line is **Known to** and kept from. These write into the entry's own text in your book, at once. How the agents use lore is [Lore](#lore).

#### Secrecy in your World Info

A secret in your World Info is a line in the entry's own text: `{{// Secret: …}}` (kept from everyone), `{{// Secret (known to Marcus): …}}` or `{{// Secret (kept from Jordan Ellis): …}}`. Lumiverse leaves such a line out of every prompt by itself. The previous build kept a secret instead with fields of its own on the entry, switched off in its book. **Secrecy in your World Info**, a tool in the Lore list, moves a book to secret lines, one book at a time and only when you press:

1. **Look at what moves**: what would **Become secret marks**, what is **Marked already**, and what **Can't become a mark**, with why. Looking writes nothing.
2. **Apply to this book**: RPE keeps a copy of every entry it changes, then writes the marks.
3. **Check, then confirm**: play a turn or two, then **It reads right: take the old fields off**.

**Restore secrecy as it was…** puts the book back as it stood before its move, after a question that names what you changed or deleted since.

### Build's model jobs

The **Tools** of a world include five jobs that call a model: **Import from lore** (entities, places and facts from your books), **Index this text** (lore entries from text you paste), **Build / Refine with AI** (describe a change), **Describe a map** (a place's inside in your words, drawn as a map) and **Propose routines from lore** (routines and schedules, each citing the entry or sheet field it rests on). Each runs as an agent that proposes and holds no tool that writes ([how they are worded](behaviour.md#agent-definitions)). You review the proposals, tick the ones you want, and **Apply** … **to the draft**. Nothing reaches a chat until you commit, and a chat already playing the world until you upgrade it. A job keeps its last run, with **Run again with new input** and **Dismiss**. Their limits are on the **Settings** page under **Build** (`build.jobs.atOnce`, `build.import.maxBooks` and the rest).

A long input, or a request for many things at once, is worked in parts. Import from lore, Index this text, Refine with AI and Propose routines first set the names of everything the work will name (the world's own for what it already has), then give the batches, or for Refine the groups of things asked for, to pieces of the job's agent, each with a window of its own, which propose under those names and return what has none; the job's agent then names those, proposes them and checks the whole. A short input it does alone. Describe a map keeps the map one agent's drawing, and has a piece check it against your description before it is proposed. Where a piece proposes an id another agent of the same job proposed, the later stands, as one agent's later proposal does, and the piece is told whose it stood over.

### Playtest and Check world

Two more tools play the world's latest revision with the engine alone, on RPE's worker threads, without touching any chat and without a model:

- **Playtest** runs typed turns you give it (up to 50, `build.playtest.maxTurns`) and shows the **Transcript** and the **Issues found**.
- **Check world** simulates days (3 unless you say, at most 14: `build.check.days`, `build.check.maxDays`) and reports **Day by day** what happened, with what was dropped, what failed and what leaked, and each day's slowest processes.

Neither is a turn of RPE: no agent plays in them.

## Settings, storage and the runtime

### The Settings page

**Settings** holds every setting RPE and its harness read, found by what it does: in sections of plain words, chosen from a row of them (a column beside the settings on a wide page), with **Find a setting** over every name and what it does, and **Changed** to show only the ones you changed. Each setting shows what it does, the control that fits it, its unit, the advice its value passes, what was shipped with the way back to it, and where it is set. A switch or a choice is written at once; a typed value waits for **Save** (or Enter). RPE takes or refuses a value in its own words.

With a chat open, **Where a change goes** chooses **For every chat**, **For this character's chats** or **For this chat only**. General settings live in `files/RPE-global.yml`, a character's `RPE.yml` and a chat's `RPE.yml` (the nearer file wins, key by key). Per-agent settings (`agents.<definition>.*`) write directly into that agent's folder YAML files (`config.yml`, `context.yml`, `skills.yml`) at the chosen level, and profiles live in `.profiles/<slug>/`; any per-agent key still left in an older config file is marked "Set here, where it is no longer read." with **Carry it**. The settings set for one connection, one agent, one tool's door (`results.door.<tool>`), one profile or one session at a time appear as tables: press a cell to change it. **Server and service** lists what the server's command line sets (`rpe up`, `rpe lumiverse`) and [anything that runs a command or calls out](#what-runs-a-command-or-calls-out), including MCP server sign-in and code mode: no page can allow those. Every setting, its default and what it does is in [settings.md](settings.md).

**On this device** holds what this browser keeps for itself, not in RPE's settings and not on your other devices: **Show ids**, which shows each id beside its name in Build (people, places, things, kinds, tables and the rest), for when a rule, a formula or a line of lore names one by its id. Play shows names only.

### The Storage page

**Storage** shows what RPE keeps and how much, on disk and in its databases. Every chat now keeps all of its sessions, standing sessions, jobs, talks, approvals and durable waits in one per-chat SQLite database — `chats/<character>-<id>/<chat>-<id>/rph.sqlite` beside its `sessions/` folder (a job or talk of no chat keeps one of its own). When RPE first opens a chat from an earlier build, it carries each earlier per-session database into the chat's `rph.sqlite` automatically (reading through a copy, leaving every earlier file untouched; any database upgraded from an older Pi schema also keeps a one-time `rph.schema-2.sqlite` copy beside it).

- **What RPE keeps**: each kind, with how many, how big, the oldest, how long it is kept, and **Prune by its setting** where applicable (including **Chats' databases**, **Earlier per-session databases**, closed sessions, standing sessions, shared windows, jobs' sessions, empty folders and carried migration data). **Tidy now** prunes every kind by its setting in one plan. Below, when you last pruned, and when **Tidy by itself** last ran.
- **Chat by chat**: each chat's folder by area, its `rph.sqlite` database with **Compact database** (frees unused room in the chat's SQLite file when no work is under way in that chat), its **Earlier per-session databases** (each showing whether it was **carried** or **not carried yet** and why, with **Prune carried earlier databases** to remove only those already carried while keeping any uncarried store untouched), its standing sessions and shared windows, its database rows and its notes. A chat Lumiverse deleted says so, with **Prune what is left of it**.
- **Its standing sessions and windows**, on a chat's line: each standing session (whose record, waiting words and windows live in the chat's `rph.sqlite`), then each shared window of its scenes and its own, with **Remove this window**. A standing session lives as long as its chat and goes only with **Prune what is left of it** once Lumiverse has deleted the chat.
- **The notes agents lean on**, each opening on the Files page;
- **Backups and copies of the database**, with **Make a backup now** (which safely copies every chat's `rph.sqlite` and earlier stores through the harness's live connections, between commits, just like `rpe backup`).

Nothing is pruned by a press alone: **Prune by its setting**, **Tidy now**, **Prune carried earlier databases**, **Prune old turn folders**, **Prune closed sessions' files**, **Remove this window**, and **Prune what is left of it** first preview exactly what goes and what stays, and act only on **Yes, prune exactly that**. Pruning a closed session forgets it cleanly out of the chat's database (sparing any chat with work under way, and preserving anything a branch depends on) before removing its folder. **Tidy by itself** (`storage.tidy.auto`, off as shipped; `storage.tidy.everyHours`, 24) runs Tidy now's plan after a turn's reply lands.

### The Runtime page

**Runtime** shows how RPE runs, and which build:

- **How RPE runs**: as a service or started by hand, since when, the addresses it listens on, and the build; **Memory it holds** (now, the most since it started, and the worker threads running) and, under a service, **Against its service's limit**. **Restart** waits for the turns and jobs running, and says so; once RPE answers again, the page says **RPE is back** on its build, with how long the restart took. What only the server's command line can do is listed with the line to run there (`rpe up --memory`, `rpe up --systemd`). A worker thread with nothing to do ends after a while (`workers.idleSeconds`) and lets its memory go.
- **Builds**: the build RPE runs, the app file on disk and what the extension says it is; the newest update stage by stage; and **Update now**, which takes a new build that has passed its checks, or says there is none, or why the last one was refused. How an update arrives is in [install.md](install.md#updating). In the web app, what this browser signs in with: its session and when it ends, and the web key.
- **RPE's log**: its newest lines first, a page at a time, narrowed by level, area, chat, turn and job. The Jobs and Turns pages link to the lines of one job or one turn. Its first line says why this run started: its first start here, the restart you asked for, an update from an earlier build, a stop, or that the last run failed or ended without saying why (killed, out of memory, or the machine stopped). A refused sign-in, with the address it came from, and a connection's test that failed are logged too.
- **Where the time goes**: for **This chat** or **Every chat**, each part of a turn over the latest turns, with its middle time, the slowest and the latest. It reports; it decides nothing.

### The Migration page

**Migration** moves you from the previous build: **A rehearsal** that reads its data and writes nothing, **The last real run** with its report, **The backup**, what is **Waiting on you**, **The switch** and **Going back**. Its steps are in [migration.md](migration.md).

Where a real run could not carry a chat that holds records of the previous build (that build's own reader or fold failed on it, RPE's store refused what it gave, or the check could not be made), RPE keeps the cause in the chat's own record of why, in its data folder and readable by your account alone, until a run carries the chat. The page says so at its top while the record is kept: each such chat by its name, its character's and its id, in one sentence made from its record (the stage, the message it stood at, the error's own words and the record's file), what of it RPE holds and what it does not, and the lines to run once the cause is mended, one of them carrying that chat alone (`rpe migrate` with `--chat <chat id>`); **The record of why** under the chat opens the record. Once a run carries the chat, the page says when. `rpe migrate` and `rpe up` say the same ahead of their report and again last, and end with exit code 1; they also say how many of the previous build's files they could not read, and where each is kept with its error ([A chat it could not carry](migration.md#2-the-real-run)).

## What is not in this build

One thing comes with a later build:

- **The `lumirpengine` command line and MCP server**, through which your own agent (Claude Code, Codex, Cursor…) or your shell manages your worlds. Until then a command that reads or changes worlds and chats says that it returns with a later build, and you edit worlds in **Build**. [MCP.md](MCP.md), [RECIPES.md](RECIPES.md) and [AGENT-GUIDE.md](AGENT-GUIDE.md) describe it and the world format it works on.

## When something is wrong

[troubleshooting.md](troubleshooting.md) goes through what can go wrong and what to do: [chats on RPE's connection that are not played](troubleshooting.md#chats-on-rpes-connection-are-not-being-played), [a reply that fails before RPE plays it](troubleshooting.md#a-reply-fails-before-rpe-plays-it), [a turn that waits](troubleshooting.md#a-turn-waits-before-it-starts) or [ends without a reply](troubleshooting.md#a-turn-ends-without-a-reply), [a panel on the Play page that refuses](troubleshooting.md#a-panel-on-the-play-page-refuses), [a view that will not load](troubleshooting.md#a-view-will-not-load), and [what to look at after an update](troubleshooting.md#after-an-update).

To see what happened in a turn, open it on [the Turns page](#the-turns-page); to watch one as it runs, **Live**. RPE's own log, narrowed to a chat, a turn or a job, is on [the Runtime page](#the-runtime-page).
