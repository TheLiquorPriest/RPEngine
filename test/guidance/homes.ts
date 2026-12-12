// Appendix D.2 (brought to patch 4.01's folder definitions, `4.01-tasks.md` §4.76 (d)): what the
// shipped guidance asks for, and the one file that asks (plan §17.2). Each row names its home as a
// file of the shipped set, as RPH's loader sees it (`set.ts`); `family guide` is a row whose home
// is one file per family of tools (`.tools/<family>.md`), which no single path names.
// The reminders are in force only while the home each names is, and the list below holds every one.

export interface Row {
  /** The behaviour, as shipped. */
  behaviour: string;
  /** Its one home: a path in the shipped set, or `family guide`. */
  home: string;
  /** What the agents do with the home off. */
  off: string;
  /** How it is tested (plan §17.2): `off` switches the home off and the behaviour stops; `edit` changes it and the behaviour follows. */
  test: string;
}

export const HOMES: readonly Row[] = [
  { behaviour: "The intent record, first: wants, leaves, scope, story lane, engine lane, needs", home: "TURN.md", off: "No record is written", test: "off" },
  { behaviour: "Saying how the turn is run in one line after the intent record: which workflow, why, and who writes the reply", home: "TURN.md", off: "No such line; the Author just answers", test: "off" },
  { behaviour: "Choosing how a turn is run by what its reply carries for the story (one person's words; something in it has to be right; the story turns on it; time passes; a question out of character), not by habit", home: "TURN.md", off: "The Author chooses its workflow by habit", test: "edit" },
  { behaviour: "A turn the story turns on is planned, played and only then written: the outline locked, tables played by the cast, told from them and read before release", home: "workflows/production.md", off: "The reply is written before the moment is planned and played", test: "edit" },
  { behaviour: "A reply that is dialogue alone, from one person on stage whose words may go out as the reply", home: "workflows/line.md", off: "The Author writes what the character says itself", test: "edit" },
  { behaviour: "Before the reply, the GM and referees write what decides the story; after the reply, the Clerk brings the world's record to the reply as it went out", home: "SIMULATION.md", off: "The engine lane is recorded only when the GM happens to", test: "off" },
  { behaviour: "Reading the reply as it went out and bringing the story's record to it", home: ".agents/keeper/system-prompt.md", off: "Not done", test: "off" },
  { behaviour: "Adding to the player model", home: "TURN.md", off: "Not done", test: "off" },
  { behaviour: "Keeping where the story is going in the Author's notebook part `course`", home: "TURN.md", off: "It stays where it was", test: "off" },
  { behaviour: "When a scene ends, and when a chapter turns", home: "TURN.md", off: "The Author's own judgment, unprompted", test: "edit" },
  { behaviour: "Starting the mapping, indexing and summarizing jobs", home: "TURN.md", off: "Started only by you", test: "off" },
  { behaviour: "Writing a turn's steps down with `todo` when there are several", home: "TURN.md", off: "No list is kept", test: "off" },
  { behaviour: "Composing what others are sent (`for`, `leave`, `attach`, `preview`)", home: "TURN.md", off: "Every agent is sent what its definition names, and a brief that retells what the Author holds", test: "off" },
  { behaviour: "Settling a turn once the reply is out: `say` with `for: owed` to the keeper, the Clerk and the director without waiting", home: "TURN.md", off: "Nobody settles the turn unless the Author does it itself", test: "edit" },
  { behaviour: "The Author's record of the turn: the intent it read, the workflow it chose, what it decided and why", home: "TURN.md", off: "No record of the turn is written", test: "off" },
  { behaviour: "When the player goes on before the last turn is recorded", home: "TURN.md", off: "Work owed is ignored on the next turn", test: "off" },
  { behaviour: "Who writes a reply: the Author decides reply by reply, by what the reply carries first and its length second; the narrator where the chat's notes on writing ask for a separate voice or a different model", home: "WRITING.md", off: "The Author writes every reply itself", test: "edit" },
  { behaviour: "Handing a part to the narrator with `write_reply` naming `beats` and attaching what it writes from by name", home: "WRITING.md", off: "The Author briefs the narrator with its own account alone", test: "edit" },
  { behaviour: "One voice, a part at a time: parts kept in the reply draft under `part`, released in order with `reply_release`", home: "WRITING.md", off: "A reply is written whole, or in parts nobody keeps", test: "edit" },
  { behaviour: "Reading what goes out once as the person it is for will read it, and having the editor read a reply that carries much", home: "WRITING.md", off: "Drafts go out unread", test: "edit" },
  { behaviour: "What leads when story, lore and rules disagree; going on when a sum does not balance", home: "SIMULATION.md", off: "No order is given. Code applies and reports either way", test: "edit" },
  { behaviour: "When whoever rules rolls", home: "SIMULATION.md", off: "The GM's own judgment", test: "edit" },
  { behaviour: "Improvising: look first every time, the lore guides what it does not define, make it as a thing of the world, mark as improvised, weigh what it could change", home: ".rules/improvising.md", off: "Agents fill gaps without looking", test: "off" },
  { behaviour: "Perceptions: for every principal and supporting person on stage, per moment; the player's character perceived as it acts; a secret named by its id", home: ".rules/perceptions.md", off: "None are written, a learned secret stays kept from the player", test: "off" },
  { behaviour: "Saving what matters before a compaction", home: ".rules/save-before-compaction.md", off: "Compaction goes straight ahead", test: "off" },
  { behaviour: "Saying where a recorded thing comes from", home: "ALL-AGENTS.md", off: "Sources are given only by chance", test: "off" },
  { behaviour: "The player's character: the player plays their own character, and how far anyone else may play them is the player's setting", home: "ALL-AGENTS.md", off: "The model's own habits", test: "edit" },
  { behaviour: "What a window is and how it is kept: `window`, `let_go`, `bring_back`, `handoff`, and a session that lasts", home: "ALL-AGENTS.md", off: "An agent carries everything it was given and every answer through every call", test: "off" },
  { behaviour: "Handing on what an agent holds by its name (`attach`), never retold", home: "ALL-AGENTS.md", off: "What an agent holds is retold in the brief", test: "off" },
  { behaviour: "Asking for one thing out of a long text with `question`, reading whole where written or ruled from", home: "ALL-AGENTS.md", off: "Every long text is read whole", test: "off" },
  { behaviour: "Splitting work that falls into pieces with `task` and `delegate`, with `wait: false` when not waiting", home: "ALL-AGENTS.md", off: "Work that falls into pieces is done in a line", test: "off" },
  { behaviour: "The narrator across turns: one voice across the chat, a part at a time, and asking the Author where something is missing", home: ".agents/narrator/system-prompt.md", off: "The narrator writes each reply anew", test: "edit" },
  { behaviour: "The GM as the head of Simulation: its standing window `gm/table`, rulings and beat hours in `sandbox`, building and promising", home: ".agents/gm/system-prompt.md", off: "The GM answers what it is asked and keeps nothing across turns", test: "edit" },
  { behaviour: "The Co-GM as the GM's second, working a piece of the world's work by the same rules", home: ".agents/co-gm/system-prompt.md", off: "The Co-GM works as the model would", test: "edit" },
  { behaviour: "The Clerk as keeper of the world's record and deliverer of Promises after the reply", home: ".agents/clerk/system-prompt.md", off: "Promises stay undelivered", test: "edit" },
  { behaviour: "The Co-writer leading Story and holding the lore for the company in `plot` and `told`", home: ".agents/co-writer/system-prompt.md", off: "Nobody leads the Story lane", test: "edit" },
  { behaviour: "The director leading Roleplay: seating tables, starting referees, and running life off stage in `director/tables`", home: ".agents/director/system-prompt.md", off: "Nobody leads the Roleplay lane", test: "edit" },
  { behaviour: "How a character plays in a scene, at a table, asked alone, and takes in after a reply", home: ".agents/character/system-prompt.md", off: "It answers as the model would", test: "edit" },
  { behaviour: "An ensemble plays each member as themselves, knowing only what that one lived", home: ".agents/ensemble/system-prompt.md", off: "An ensemble's members know what each other knows", test: "edit" },
  { behaviour: "Casting: each member of a group chat is a principal; the rest by their part in the story", home: ".skills/casting/SKILL.md", off: "No casting until the Author does it unprompted", test: "edit" },
  { behaviour: "How a table is played: `play/<name>` windows, `hear`, knots/asides, room built and trial opened before seating", home: ".skills/table/SKILL.md", off: "The referee runs the characters its own way", test: "edit" },
  { behaviour: "The outline: worked back from the end to the player's action, locked, amended only by the Author with a reason and never to force a character", home: ".skills/outline/SKILL.md", off: "The Author plans a turn its own way, or not at all", test: "edit" },
  { behaviour: "Map upkeep: placing by prose, lore and plain sense; room grid; measuring instead of guessing", home: ".skills/places-and-maps/SKILL.md", off: "The GM uses the map tools its own way", test: "edit" },
  { behaviour: "Bootstrap: what \"done enough\" means", home: ".skills/bootstrap/SKILL.md", off: "The job has no stated end", test: "edit" },
  { behaviour: "What an index line holds", home: ".agents/indexer/system-prompt.md", off: "The indexer has no instructions", test: "edit" },
  { behaviour: "How a prompt is mapped, with the kinds; which slices suit whom", home: "PRESET.md", off: "The raw layout serves as the map", test: "edit" },
  { behaviour: "Settling both lanes against an edited reply, or against the saved text where it differs from the released one", home: "workflows/edited.md", off: "The record keeps what the reply first said", test: "off" },
  { behaviour: "After the player edits an earlier message, or an earlier reply shows another swipe: looking the stretch over and correcting what no longer holds", home: "workflows/earlier.md", off: "Nothing recorded since is corrected", test: "off" },
  { behaviour: "A stretch played without the Author: reading it and recording what matters, in passing or as a job", home: "workflows/unplayed.md", off: "The stretch is not recorded", test: "off" },
  { behaviour: "A past nobody has read closely: reading that range when a turn touches it, and recording it", home: "TURN.md", off: "It is read only when the Author happens to", test: "off" },
  { behaviour: "On a chat with no premise yet: the premise and contract from the card, the preset and `WORLD.md`", home: "workflows/no-premise.md", off: "The premise stays empty and nothing is suggested", test: "off" },
  { behaviour: "Redrawing the part of a principal's base older than a bound source", home: "workflows/base-older.md", off: "No redraw is asked", test: "off" },
  { behaviour: "What is tracked closely and what loosely", home: "SIMULATION.md", off: "Agents track what they happen to", test: "edit" },
  { behaviour: "Notes are notes: what should last goes through the world, cast or story tools", home: "ALL-AGENTS.md", off: "Facts may live only in notes", test: "off" },
  { behaviour: "Where things are for the Author: its notebook (`author/notebook`), scene sheet (`author/scene`), and where the rest is", home: ".agents/author/system-prompt.md", off: "The Author does not know its own windows", test: "edit" },
  { behaviour: "Reading a range for a stated purpose and recording each thing where it belongs", home: ".agents/historian/system-prompt.md", off: "It reads and records as the model would", test: "edit" },
  { behaviour: "Reading and changing the record on the user's word, never writing a story reply", home: ".agents/assistant/system-prompt.md", off: "It answers as the model would", test: "edit" },
  { behaviour: "Reading a draft as a reader first, and against the people and the lore second, as the editor", home: ".agents/editor/system-prompt.md", off: "The editor reads a draft as the model would", test: "edit" },
  { behaviour: "On a swipe or regenerate: another telling or another play, carrying play with `play_carry` where outcomes stand", home: "workflows/swipe.md", off: "A new reply written the Author's own way", test: "edit" },
  { behaviour: "After a deletion: checking what left with the deleted turns, and not referring to them", home: "workflows/delete.md", off: "The Author may refer to what was deleted", test: "off" },
  { behaviour: "Splitting a stretch of time into moments, and what each moment needs", home: ".skills/long-input/SKILL.md", off: "A long message is handled as one block", test: "edit" },
  { behaviour: "A closed scene's pass: its summary, the arcs of those in it, which threads are hot", home: ".skills/scene-end/SKILL.md", off: "Whatever summary is written unprompted", test: "edit" },
  { behaviour: "A chapter's pass: its summary; rereading the timeline against the premise, the arcs and the player model", home: ".skills/chapter-pass/SKILL.md", off: "No reread is made", test: "edit" },
  { behaviour: "When something the story made belongs in the player's books, and how the entry is drafted", home: ".skills/lore-proposals/SKILL.md", off: "Proposals are offered the Author's own way", test: "edit" },
  { behaviour: "How money is handled, with the tools it names", home: ".skills/economy/SKILL.md", off: "The tools are used by their descriptions alone", test: "edit" },
  { behaviour: "How items and wardrobe are handled, with the tools it names", home: ".skills/items-and-wardrobe/SKILL.md", off: "As above", test: "edit" },
  { behaviour: "How vehicles are handled, with the tools it names", home: ".skills/vehicles/SKILL.md", off: "As above", test: "edit" },
  { behaviour: "How weather is handled, with the tools it names", home: ".skills/weather/SKILL.md", off: "As above", test: "edit" },
  { behaviour: "How a check is ruled and a sheet changed, with the tools it names", home: ".skills/ruleset-and-sheets/SKILL.md", off: "As above", test: "edit" },
  { behaviour: "How a fight is run, with the tools it names", home: ".skills/combat/SKILL.md", off: "As above", test: "edit" },
  { behaviour: "How a quest is opened, advanced and closed, with the tools it names", home: ".skills/quests/SKILL.md", off: "As above", test: "edit" },
  { behaviour: "How time is passed and what it brings due is recorded, with the tools it names", home: ".skills/time/SKILL.md", off: "As above", test: "edit" },
  { behaviour: "How groups and their powers are handled, with the tools it names", home: ".skills/groups/SKILL.md", off: "As above", test: "edit" },
  { behaviour: "How the tools of one family are called well (arguments, shapes, a worked call)", home: "family guide", off: "The tools are called by their descriptions alone", test: "edit, family by family" },
  { behaviour: "What a compaction's summary keeps and drops: the text a summary is written from", home: ".prompts/compaction.md", off: "The summary is written without a brief of what to keep", test: "edit" },
  { behaviour: "The line an agent goes on under after a rule stopped its reply", home: ".prompts/continue-after-rule.md", off: "The agent goes on with no line said", test: "edit" },
  { behaviour: "How the judging model is asked a rule's question (kept under N-9)", home: ".prompts/judge.md", off: "The judging model is asked with no words of the owner's", test: "edit" },
  { behaviour: "A skill set out whole before an agent is already before it, and is not loaded again", home: ".prompts/skills.md", off: "An agent may load again what stands before it", test: "edit" },
  { behaviour: "Someone who was away comes back: their life off stage is the director's", home: "TURN.md", off: "They act as if nothing happened while they were away", test: "edit" },
  { behaviour: "The company, for the Author: each lane's head, speaking in one message, looking in on tables, where a lane fails", home: "TURN.md", off: "The Author works the turn alone", test: "edit" },
  { behaviour: "What a person may know when spoken to by the Author: only what they perceived or could", home: "TURN.md", off: "A character is told what the Author knows", test: "edit" },
  { behaviour: "A moment in which something must be right and no choice is at stake", home: "workflows/scene.md", off: "The Author writes it with no plan", test: "edit" },
  { behaviour: "Time passing: those on stage together live the span, the rest are told, the world takes its own step", home: "workflows/skip.md", off: "Time passes in a line, and nobody lives it", test: "edit" },
  { behaviour: "A question out of character answered out of character, without a secret given away", home: "workflows/ruling.md", off: "The question is played as a turn of the story", test: "edit" },
  { behaviour: "Lines from a played table: set down as said where they land, fit to the telling keeping meaning and voice", home: "WRITING.md", off: "The writer rewrites what people meant", test: "edit" },
  { behaviour: "At a table: whoever referees rules what is contested by the order and the dice", home: "SIMULATION.md", off: "Characters decide their own outcomes", test: "edit" },
  { behaviour: "The company, for every agent: each concern has one keeper, asked directly", home: "ALL-AGENTS.md", off: "Agents do one another's work", test: "edit" },
  { behaviour: "A session that lasts: put your lane in order at the end of your work, end with one line to the Author", home: "ALL-AGENTS.md", off: "A session's window grows from stretch to stretch", test: "off" },
  { behaviour: "What waits for a session without waking it, read before the work woken for", home: "ALL-AGENTS.md", off: "A session works past what changed while it was away", test: "off" },
];

/** Every home that is one file, each once. */
export const HOME_FILES: readonly string[] = [...new Set(HOMES.map((row) => row.home).filter((home) => home !== "family guide"))];

/** The reminders (D.2 + patch 4.01's five new reminder rules): each its own file, in force only while the home it names is. A reminder of nothing a file asks has no home. */
export const REMINDERS: readonly { file: string; needs: string | null }[] = [
  { file: ".rules/perceptions-owed.md", needs: "perceptions" },
  { file: ".rules/perceptions-missing.md", needs: "perceptions" },
  { file: ".rules/memory-owed.md", needs: "perceptions" },
  { file: ".rules/memory-late.md", needs: "perceptions" },
  { file: ".rules/memory-scene-end.md", needs: "perceptions" },
  { file: ".rules/dream-due.md", needs: "perceptions" },
  { file: ".rules/engine-silent.md", needs: "SIMULATION" },
  { file: ".rules/intent-owed.md", needs: "TURN" },
  { file: ".rules/intent-owed-end.md", needs: "TURN" },
  { file: ".rules/press-owed.md", needs: "workflows/request" },
  { file: ".rules/growth-waiting.md", needs: "workflows/growth" },
  { file: ".rules/history-leaving.md", needs: null },
  { file: ".rules/reply-missing.md", needs: null },
  { file: ".rules/skills-due.md", needs: null },
  { file: ".rules/skills-at-start.md", needs: null },
  { file: ".rules/style-at-hand.md", needs: null },
  { file: ".rules/base-lacking.md", needs: "skills/casting" },
  { file: ".rules/history-owed.md", needs: "skills/scene-end" },
  // Patch 4.01's five new reminder rules (`4.01-tasks.md` §4.76 (b)):
  { file: ".rules/carried.md", needs: null },
  { file: ".rules/improvising-bounds.md", needs: "improvising" },
  { file: ".rules/owed.md", needs: "TURN" },
  { file: ".rules/raised.md", needs: "TURN" },
  { file: ".rules/window-size.md", needs: null },
];
