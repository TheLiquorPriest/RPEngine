# Changelog

What each published build of RPE added, changed and mended, newest first, in the terms of someone who plays with it. A build's number is `A.B.C.D.aa`: series, release, build and patch. Each entry names the build of the harness (RPH) it carries, and what to know before you press Update.

## 3.2.2.4.00 "Drogo" (alpha), 6 Dec 2026

Carries RPH 1.2.2.4.03, a patch of "Michel Delving".

**Added**

- **A turn is played by a company.** The Author leads. The GM (the world), the director (the story's shape), the keeper (the record) and the narrator (the telling) each keep a session of the chat that goes on from its own work across turns. Assistants and an editor are started for one piece of work.
- **Five ways to run a turn**, which the composer's **Depth** offers: `line` (one character you trust answers in its own words), `scene` (something in the reply must be right, and nobody who matters makes a choice), `production` (the story turns: an outline, the characters playing what is theirs to decide, the narrator's telling, an editor's read), `skip` (time passes) and `ruling` (a question out of character).
- **The Cast page is a character's sheet**: who they are, how they look, how they speak, what they want, whom they know, what they remember, their casting, the notes kept on them, and the session that plays them, with its state, its own profile, your trust for `line`, and how their life off stage is kept.
- **Groups.** Supporting characters are played together by their group's session. One who comes to matter moves up to a session of their own, and a principal the story has left can be parked.
- **Off-screen life.** People out of the scene spend the same time: played with their own sessions, told in a few lines, left to the world's own step, or not kept. The settings under `offscreen` say which, and each character's sheet can say otherwise.
- **Realities linked.** A reality can be linked to another world or revision. The HUD and the Map name the reality you are in, and the World and GM pages mark a person who is away.
- **Revising a past turn** through the Assistant: the Author writes that turn again with your change, and its reply is added as a new swipe. Nothing is edited or deleted, and flipping the swipe back undoes it. The setting `turn.revise.reply` says where the text goes.
- **A character's mind is what is on it now.** Each thing on a character's mind has an id, and the character changes it or takes it off when it is no longer so; what happened to it is kept as a memory and nowhere else. It is shown the newest of its mind whole and a line for each of the rest (the setting `cast.mindTokens`), and reads the rest back when it needs it.
- **Put in order**, on the Cast page and through the Assistant: one job in which the agent that plays a character brings its whole record in order. It takes in what the character has perceived and not taken in, files what an earlier build left with it and marks each file filed, and goes through everything on its mind, keeping what is live, keeping what happened as memories and taking the rest off. One character, or every character with something waiting; the members of a group together, by their group's session. The Cast page says what waits for each. It runs as a job on your account, and only on your press.
- **One record for each character.** What a character knows is one list, the same for the Author, for the character itself and on the Cast page. What an earlier build recorded that it knows is in that list, marked carried until its record is put in order, when each such statement becomes an entry of its own and the plans that build still held open are closed. A character's history in the story is written when a scene closes, for each principal it changed something for, and the keeper is reminded of it in the turn that closes the scene. A character on stage whose base lacks a part (how they look, a few lines of their own) is named to the keeper, which draws it; so is a supporting character that belongs to no group, which the keeper gives one. A memory can say when it happened, so one filed from the past stands in the past.
- **Things at hand.** A definition can give its agent a thing as one line (what it is, its size, how to bring it whole) in place of laying it whole: `at-hand:` before its name in `given:`. The shipped character and ensemble are given your preset's style parts so, and read the parts on speech before their first words.
- **A Test press for the web search provider** on the Connections page, which says whether it answers and, where it does not, why.
- `cast_query` reads what was written in one turn (`turn`), for one character or for the whole cast in one call.
- The Assistant can free RPE's memory and start a chat's lore indexing, on your word.

**Changed**

- The depths `direct`, `assisted` and `full` are withdrawn; the five workflows stand in their place. A copy of your own of one of them stays yours, and the Files page lists it under **Updates under your own files**.
- The reminders of the record (perceptions, memory work, dreams, messages about to leave the prompt) go to the keeper, and the engine's to the GM.
- A take-in is refused only while a job is already taking in for that character or putting its record in order. On the Cast page the take-in press is for principals; a member of a group is taken in by its group's session, never by a session of its own. In a turn the keeper is told which session plays each character that has something to take in, and a supporting character's memory work goes to its group's session when the scene closes.
- GM → Edits follows changes without Refresh, and the drawer's row of pages wraps.
- **A character is handed only what changed.** Each time a character is called on within its session it is handed what has reached it since, which stays with it from then on, and who is with it, what is on its mind, how it feels about them and what it has only where one of them changed; a thing that changed takes the place of the one before it. The GM, the director and the keeper are handed what is new since they last worked in the same way. Before, all of it was laid again at every call, and a session filled in a turn.
- Your preset's style parts no longer stand whole in a character's or an ensemble's opening on every call; a job in which a character takes in, settles its mind or dreams is not sent them at all.
- The Author holds `file_read` among its own tools. The mark on an agent's tool list (`tools.fixedTokens`) is 10,000 tokens as shipped, where it was 9,500; a value you set yourself stands.
- A reader's request is no longer written to the provider's cache, which nothing read.
- The Live page's caption for the Author, its assistants and the readers is "The Author and its staff".
- Play → Story no longer has the tab **What you know**: it showed the record of the build before this series, which nothing has written since.
- Every shipped text an agent reads says "the user" and "they" of you.

**Mended**

- Build's job view said Running after its job had ended.
- A stretch of a session's work that failed now says why on the Live page and on the sheet.
- **A character named by its name is one session.** Saying a name to a character's session, or naming it a member of a window, reached a second session keyed by the name, with none of its memory. A name now reaches the session of the character it names, and a name of nobody is answered with the nearest names.
- **Web search against a SearXNG provider** failed on every call: RPE now asks it for JSON and reads its results' excerpts, and a search that fails tells the agent and the log why.
- **Searching by meaning** failed on a chat that held one text longer than the embedding model takes: such a text is embedded from its start (the setting `embedding.inputTokens`), and where the model still refuses it, it is cut again and sent again.
- The narrator's second part of a reply found the provider's cache lapsed and sent its whole prompt again; the narrator is kept warm between parts. Its records name its tier and lane.
- A job's report was its answer to a reminder that reached it as it ended; an agent now ends again on its report.
- **A session grew by one more copy of anything its agent brought back into its window**, at every later call. It is there once.
- Taking in for a member of a group, from the Cast page or through the Assistant, started a session of that member's own beside its group's.
- An agent that spoke into a shared window with nobody else in it, and waited for an answer, waited until you spoke there or stopped the turn. It is told at once that its words woke nobody.
- The reminder of a write that names no source reached every agent of a turn for one agent's write, and each then worked again for nothing. An agent is told of its own writes alone.

**To know before you update**

- Two migrations (the cast's records and the turns'), with the database copied first. No chat is folded again.
- Copies of your own of shipped definitions keep the wording they were made from: the company reaches a chat only once the Files page's update of each copy is taken.
- **A chat played on earlier builds has records to put in order, and they stay as they are until you press Put in order.** Each character still carries the mind files and notes of the build before this series, never filed, and everything its agent ever set down as on its mind. From this build a character keeps its mind true as it plays; the Cast page says what waits for each and has the press. Until you press it, nothing of theirs is changed. A record is put in order by the session that plays the character: a principal's own, or a supporting character's group's. A supporting character in no group has no press until you give it a group or make it a principal.
- **Supporting characters of a chat played on earlier builds belong to no group yet**, and a supporting character is now played by its group's session. As each comes on stage the keeper is reminded to give it a group; you can give it one yourself on the Cast page, or make it a principal. From then its group's session plays it, takes in what it perceived and can put its record in order. The session an earlier build kept for such a character stays where it is, and is no longer the one the company is told plays it.
- **A session that began on an earlier build keeps what that build laid in it**, each view again at every call, until it is compacted or opened afresh. From this build on nothing is laid twice.
- **The Assistant no longer edits a character's mind through the GM page's tools** (`gm_mind_edit` is gone, from the command line and the MCP server too). That tool wrote a record of the build before this series, which no character has read since. On the Cast page, or by asking the Assistant, a thing on a character's mind, a memory, a knowledge entry or a feeling for someone is struck, and brought back the same way. The words of a thing on a mind or of a memory are the character's own, and nothing else rewrites them.
- **A SearXNG provider** answers at `/search`, with the JSON format switched on in its own settings. The Connections page's Test says whether yours does.

## 3.2.2.3.02 (patch, alpha), 3 Dec 2026

**Mended**

- RPE's pages in Lumiverse's drawer, and the way to update RPE on the **Runtime** page, work while RPE on the server still runs an older build than the extension. Runtime names both builds at its top; a page that needs the newer build says so in its place, and the other pages keep working.

## 3.2.2.3.01 (patch, alpha), 3 Dec 2026

**Mended**

- Someone who travels back to a reality comes back as the same person, never as a second one.

## 3.2.2.3.00 "Camellia" (alpha), 3 Dec 2026

Carries RPH 1.2.2.3.00 "Bucklebury".

**Added**

- **Each character has a session of its own.** A character the Author calls goes on from its own work, remembers the last time, and is given what is new. Its work follows the chat's path: a swipe or a delete takes back what it lived in that attempt. A restart loses nothing of it.
- **Agents speak to each other** and share named windows; the reply's draft is one of them.
- **Realities.** A chat can hold more than one reality, each with the world's whole state and its own clock. People travel between them, and the World, GM and Map pages look into any of them.
- Passing time can run the world's full step: routines, the world's processes, rules and tracks.
- **The Live page by session and lane**, with Pause, Let go, Stop and "Say to it" for a session.
- The Storage and Sessions pages list a chat's standing sessions and shared windows.
- The setting `limits.chat.agentsAtOnce`: how many agents work at once across a chat.

**Changed**

- The Author holds `agent_message` from its first call.
- The mark on an agent's own tools is 9,500 tokens, and the reply's tools do not count against it.

**Mended**

- A depth's workflow is loaded before it is followed, and each of its phases is marked.
- A turn's working files are named by their whole path.
- An open job's page reads the job again when its run ends.
- Files the operating system drops into folders are left out of every listing.

**To know before you update**

- Two migrations (the store's and the files'), with the database copied first; every chat's files are measured again once. No chat is folded again.

## 3.2.2.2.00 "Balbo" (alpha), 3 Dec 2026

Carries RPH 1.2.2.2.00 "Tuckborough".

**Added**

- **How a turn is run is a workflow**, a file of its own that you can read and change. The composer's **Depth** names one, and a turn that is not an ordinary one (a swipe, an edit, a deletion) has its own.
- **The Agents page by tier and lane**: what each agent is handed, a definition's whole form, one chat's own parts, and a grid of skills. A profile's rows pick agents by tier and lane.
- **The Rules and Files pages** say what each thing is for and where it is used, and a rule can name several agents.
- **Skills in brief.** A skill can stand before an agent as a short brief and be loaded whole when the work needs it.
- **Shipped files that moved are carried.** A copy of your own of a file an update moved is offered carried to its new name, at your press.

**Changed**

- Tool descriptions are short, and each tool's guide is read when it is needed.
- A long answer comes back as a receipt and a file.
- Work that can be done apart is given to parts, the mapper's and Build's jobs among it.
- A definition's header is written whole when you save it.

**Mended**

- What build 3.2.2.1.00's play found on the Agents, Turn and Play views.

## 3.2.2.1.00 "Adalgrim" (alpha), 3 Dec 2026

Carries RPH 1.2.2.1.00 "Bywater".

**Added**

- **Going on with a stopped turn.** A turn that a failure, a stop or a restart cut short is kept, and can be gone on with from where it stopped.
- **Profiles**: a named set of connection, model and effort that agents run on, with a Profiles page and a bulk edit of agents.
- **The Update checks first.** The Runtime page says how much room an update needs and how much the disk has; the new build is tried on a copy of your data before RPE restarts onto it; and the Files page lists your own files that stand behind a shipped file an update changed.

**Changed**

- The spoiler gates are gone from the pages.
- A lead is told when its guidance changed since its session opened.

**Mended**

- The heaviest folds no longer run on RPE's own thread.
- The Turn page's list of a turn's files failed while the turn was writing.
- Messages hidden inside the open scene were handed to agents.
- A Timelapse press carries its own stops and routine, and finds a stop anywhere in what falls due.
- A chat's prune of closed sessions keeps as many as the setting says, and says so.
- A character's agent can read its own answers that were cut short.
- A job whose agent's start is larger than its model has room for says so.
- The chat's reply box on a phone, and a crash of the browser tab.

**To know before you update**

- One migration (the files'), with the database copied first.
